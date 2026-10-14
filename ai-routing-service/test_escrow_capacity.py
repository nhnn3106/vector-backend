"""The driver's available balance caps the declared value they are offered.

Run inside the service image (OR-Tools is a runtime dependency):

    python -m unittest test_escrow_capacity -v

A driver holds the declared value of every order on a new route (or add-on)
in escrow when accepting it. Offering more than their balance only produces a
409 on accept and burns one of the order's limited offer attempts, so the VRP
and the insertion router must never plan it.
"""

import unittest
from unittest.mock import AsyncMock, patch

from app.models.vrp_schemas import (
    InsertOrdersRequest,
    LocationPoint,
    OptimizeVrpRequest,
    OrderDispatchInput,
    ServiceMinutes,
    VehicleDispatchInput,
)
from app.services.route_insertion import RouteInsertionService
from app.services.vrp_service import VrpService
from test_ortools_routing import deterministic_distance_matrix


def order(order_id: str, declared_value: float, offset: float = 0.0) -> OrderDispatchInput:
    return OrderDispatchInput(
        orderId=order_id,
        weightKg=5.0,
        volumeCbm=0.01,
        declaredValue=declared_value,
        pickup=LocationPoint(lat=10.70 + offset, lng=106.60 + offset),
        delivery=LocationPoint(lat=10.71 + offset, lng=106.61 + offset),
    )


def vehicle(vehicle_id: str, escrow_capacity, offset: float = 0.0) -> VehicleDispatchInput:
    return VehicleDispatchInput(
        vehicleId=vehicle_id,
        driverId=f"driver-{vehicle_id}",
        maxWeightKg=500.0,
        maxVolumeCbm=5.0,
        currentLocation=LocationPoint(lat=10.69 + offset, lng=106.59 + offset),
        escrowCapacity=escrow_capacity,
    )


def assigned(result) -> dict:
    return {m.vehicleId: set(m.orderIds) for m in result.manifests}


class VrpEscrowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        patcher = patch(
            "app.services.vrp_service.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=deterministic_distance_matrix),
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.service = VrpService()

    async def test_an_order_goes_to_the_driver_who_can_hold_its_value(self) -> None:
        # The poorer driver is closer, but cannot hold 2,000,000 đ.
        result = await self.service.optimize_routes(OptimizeVrpRequest(
            orders=[order("expensive", 2_000_000)],
            vehicles=[vehicle("near-poor", 500_000), vehicle("far-rich", 3_000_000, offset=0.05)],
        ))
        self.assertEqual(assigned(result), {"far-rich": {"expensive"}})

    async def test_nobody_affords_it_so_it_stays_unassigned(self) -> None:
        result = await self.service.optimize_routes(OptimizeVrpRequest(
            orders=[order("expensive", 2_000_000)],
            vehicles=[vehicle("a", 500_000), vehicle("b", -20_000)],
        ))
        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, ["expensive"])

    async def test_the_route_total_must_fit_not_just_each_order(self) -> None:
        # Each 600,000 đ order fits alone; both together exceed 1,000,000 đ.
        result = await self.service.optimize_routes(OptimizeVrpRequest(
            orders=[order("a", 600_000), order("b", 600_000, offset=0.001)],
            vehicles=[vehicle("only", 1_000_000)],
        ))
        self.assertEqual(sum(len(ids) for ids in assigned(result).values()), 1)
        self.assertEqual(len(result.unassignedOrders), 1)

    async def test_zero_value_orders_and_unknown_balances_are_unconstrained(self) -> None:
        result = await self.service.optimize_routes(OptimizeVrpRequest(
            orders=[order("free", 0), order("valuable", 5_000_000, offset=0.001)],
            vehicles=[vehicle("unknown-balance", None)],
        ))
        self.assertEqual(assigned(result), {"unknown-balance": {"free", "valuable"}})

    def test_the_fallback_heuristic_respects_the_balance_too(self) -> None:
        result = self.service._solve_with_heuristic(
            [order("a", 600_000), order("b", 600_000, offset=0.001)],
            [vehicle("only", 1_000_000)],
        )
        self.assertEqual(sum(len(m.orderIds) for m in result.manifests), 1)
        self.assertEqual(len(result.unassignedOrders), 1)


class InsertionEscrowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        patcher = patch(
            "app.services.route_insertion.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=deterministic_distance_matrix),
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    async def insert(self, orders, escrow_capacity):
        return await RouteInsertionService().insert_orders(InsertOrdersRequest(
            vehicle=vehicle("busy", escrow_capacity),
            orders=orders,
            maxDelayMin=1_000.0,
            serviceMinutes=ServiceMinutes(PICKUP=0.0, DELIVERY=0.0),
            timeBudgetMs=0,
        ))

    async def test_an_add_on_the_driver_cannot_hold_is_rejected_as_escrow(self) -> None:
        response = await self.insert([order("expensive", 2_000_000)], 500_000)
        self.assertEqual(response.acceptedOrderIds, [])
        self.assertEqual([(r.orderId, r.reason) for r in response.rejectedOrders], [("expensive", "ESCROW")])

    async def test_the_summed_add_ons_must_fit_the_balance(self) -> None:
        response = await self.insert([order("a", 600_000), order("b", 600_000, offset=0.001)], 1_000_000)
        self.assertEqual(len(response.acceptedOrderIds), 1)
        self.assertEqual([r.reason for r in response.rejectedOrders], ["ESCROW"])

    async def test_without_a_known_balance_everything_is_inserted(self) -> None:
        response = await self.insert([order("a", 600_000), order("b", 600_000, offset=0.001)], None)
        self.assertEqual(sorted(response.acceptedOrderIds), ["a", "b"])


if __name__ == "__main__":
    unittest.main()
