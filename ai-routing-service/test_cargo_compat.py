"""Lớp Compatibility xe lạnh (PLAN_XeChuyenDung_HangDacThu.md, Phase 4 — nhóm test A, B, G, H, K).

    python -m pytest -q test_cargo_compat.py
"""
import unittest
from unittest.mock import AsyncMock, patch

from app.models.vrp_schemas import (
    InsertOrdersRequest,
    LocationPoint,
    ManifestStopInput,
    OptimizeVrpRequest,
    OrderDispatchInput,
    VehicleDispatchInput,
)
from app.services import vrp_service as vrp_module
from app.services.cargo_compat import compatible, incompatibility, temperature_groups
from app.services.route_insertion import RouteInsertionService
from app.services.vrp_service import VrpService

HCM = LocationPoint(lat=10.78, lng=106.70)


def order(order_id, temp="AMBIENT", fragile=False, lat_offset=0.0):
    return OrderDispatchInput(
        orderId=order_id, weightKg=10, volumeCbm=0.01, lengthCm=20, widthCm=20, heightCm=20,
        pickup=LocationPoint(lat=10.78 + lat_offset, lng=106.70),
        delivery=LocationPoint(lat=10.80 + lat_offset, lng=106.72),
        temperatureRequirement=temp, fragile=fragile,
    )


def vehicle(vehicle_id, refrigeration="NONE", mode=None, stops=None):
    return VehicleDispatchInput(
        vehicleId=vehicle_id, driverId=f"drv-{vehicle_id}", maxWeightKg=1000, maxVolumeCbm=10,
        boxLengthM=3, boxWidthM=1.6, boxHeightM=1.6, currentLocation=HCM,
        refrigeration=refrigeration, currentTemperatureMode=mode, pendingStops=stops or [],
    )


class CompatibilityRules(unittest.TestCase):
    def test_matrix(self):
        # Nhóm A/B: hàng thường đi mọi xe; hàng đông chỉ đi xe đông lạnh; xe đông lạnh chở được hàng mát.
        self.assertTrue(compatible(order("a"), vehicle("v", "NONE")))
        self.assertTrue(compatible(order("a"), vehicle("v", "FROZEN")))
        self.assertFalse(compatible(order("f", "FROZEN"), vehicle("v", "NONE")))
        self.assertFalse(compatible(order("f", "FROZEN"), vehicle("v", "CHILLED")))
        self.assertTrue(compatible(order("f", "FROZEN"), vehicle("v", "FROZEN")))
        self.assertTrue(compatible(order("c", "CHILLED"), vehicle("v", "FROZEN")))
        self.assertFalse(compatible(order("c", "CHILLED"), vehicle("v", "NONE")))

    def test_running_trip_only_takes_its_own_temperature(self):
        reefer_on_frozen_trip = vehicle("v", "FROZEN", mode="FROZEN")
        self.assertEqual(incompatibility(order("a"), reefer_on_frozen_trip), "TRIP_TEMPERATURE")
        self.assertIsNone(incompatibility(order("f", "FROZEN"), reefer_on_frozen_trip))

    def test_groups_cold_first(self):
        groups = temperature_groups([order("a"), order("f", "FROZEN"), order("c", "CHILLED")])
        self.assertEqual([g[0].temperatureRequirement for g in groups], ["FROZEN", "CHILLED", "AMBIENT"])


class VrpCompatibility(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        patcher = patch(
            "app.services.vrp_service.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=RuntimeError("no osrm in tests")),
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.service = VrpService()

    async def solve(self, orders, vehicles, ortools=True):
        with patch.object(vrp_module, "ORTOOLS_AVAILABLE", ortools and vrp_module.ORTOOLS_AVAILABLE):
            return await self.service.optimize_routes(OptimizeVrpRequest(orders=orders, vehicles=vehicles))

    def assert_single_temperature_trips(self, result, orders):
        temp = {o.orderId: o.temperatureRequirement for o in orders}
        for manifest in result.manifests:
            self.assertEqual(len({temp[i] for i in manifest.orderIds}), 1, f"mixed trip {manifest.orderIds}")

    async def test_group_g_frozen_unit_left_out_of_a_normal_truck(self):
        # Nhóm G: A, B thường + C đông + D dễ vỡ, chỉ có xe thường -> A, B, D đi; C không xe.
        orders = [order("A"), order("B"), order("C", "FROZEN"), order("D", fragile=True)]
        for ortools in (True, False):
            with self.subTest(ortools=ortools):
                result = await self.solve(orders, [vehicle("truck")], ortools)
                assigned = {i for m in result.manifests for i in m.orderIds}
                self.assertEqual(assigned, {"A", "B", "D"})
                self.assertIn("C", result.unassignedOrders)

    async def test_group_h_mixed_lot_never_shares_a_trip(self):
        # Nhóm H + K: lô trộn, có xe đông lạnh và xe thường -> hàng đông lên xe lạnh, không chuyến nào trộn mức.
        orders = [order("F1", "FROZEN"), order("A1"), order("A2", lat_offset=0.01)]
        vehicles = [vehicle("truck"), vehicle("reefer", "FROZEN")]
        for ortools in (True, False):
            with self.subTest(ortools=ortools):
                result = await self.solve(orders, vehicles, ortools)
                self.assert_single_temperature_trips(result, orders)
                by_vehicle = {m.vehicleId: set(m.orderIds) for m in result.manifests}
                self.assertEqual(by_vehicle.get("reefer"), {"F1"})
                self.assertEqual(by_vehicle.get("truck"), {"A1", "A2"})
                self.assertEqual(result.unassignedOrders, [])

    async def test_reefer_taken_by_frozen_is_not_reused_for_ordinary_cargo(self):
        # Chỉ một xe đông lạnh: nhận lượt hàng đông; hàng thường cùng lô phải chờ xe khác.
        orders = [order("F1", "FROZEN"), order("A1")]
        result = await self.solve(orders, [vehicle("reefer", "FROZEN")])
        self.assertEqual([set(m.orderIds) for m in result.manifests], [{"F1"}])
        self.assertIn("A1", result.unassignedOrders)


class InsertionCompatibility(unittest.IsolatedAsyncioTestCase):
    async def test_insert_rejects_incompatible_orders(self):
        stop = ManifestStopInput(sequence=1, orderId="old", type="DELIVERY", lat=10.79, lng=106.71,
                                 weightKg=10, volumeCbm=0.01, stopId="s1")
        service = RouteInsertionService()
        cases = [
            (order("F", "FROZEN"), vehicle("truck", "NONE", mode="AMBIENT", stops=[stop]), "REFRIGERATION"),
            (order("A"), vehicle("reefer", "FROZEN", mode="FROZEN", stops=[stop]), "TRIP_TEMPERATURE"),
        ]
        for new_order, busy_vehicle, detail in cases:
            with self.subTest(detail=detail):
                response = await service.insert_orders(InsertOrdersRequest(vehicle=busy_vehicle, orders=[new_order]))
                self.assertEqual(response.acceptedOrderIds, [])
                self.assertEqual([(r.reason, r.detail) for r in response.rejectedOrders], [("INCOMPATIBLE", detail)])


if __name__ == "__main__":
    unittest.main()
