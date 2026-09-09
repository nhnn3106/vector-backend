"""Integration tests for the real Google OR-Tools VRP-PDP branch.

Run inside the service image, where OR-Tools is a required runtime dependency:

    python -m unittest test_ortools_routing -v

Only the OSRM distance matrix is replaced with deterministic data. These tests
do not mock ``pywrapcp``, ``RoutingModel`` or ``VrpService._solve_with_ortools``.
The separate ``test_capacity_constraints`` suite covers the fallback heuristic
and the lightweight dimension-screening helper; it is not a geometric 3D
packing proof.
"""

import unittest
from collections import Counter
from unittest.mock import AsyncMock, patch

import ortools
import app.services.vrp_service as vrp_module
from app.models.vrp_schemas import (
    LocationPoint,
    OptimizeVrpRequest,
    OrderDispatchInput,
    VehicleDispatchInput,
)
from app.services.vrp_service import VrpService


def make_order(
    order_id: str,
    *,
    weight_kg: float = 10.0,
    volume_cbm: float = 0.1,
    dimensions_cm: tuple[float, float, float] | None = None,
    coordinate_offset: float = 0.0,
) -> OrderDispatchInput:
    length, width, height = dimensions_cm or (None, None, None)
    return OrderDispatchInput(
        orderId=order_id,
        orderCode=f"CODE-{order_id}",
        weightKg=weight_kg,
        volumeCbm=volume_cbm,
        lengthCm=length,
        widthCm=width,
        heightCm=height,
        pickup=LocationPoint(
            lat=10.70 + coordinate_offset,
            lng=106.60 + coordinate_offset,
            address=f"Pickup {order_id}",
        ),
        delivery=LocationPoint(
            lat=10.71 + coordinate_offset,
            lng=106.61 + coordinate_offset,
            address=f"Delivery {order_id}",
        ),
    )


def make_vehicle(
    vehicle_id: str,
    *,
    max_weight_kg: float = 100.0,
    max_volume_cbm: float = 1.0,
    box_dimensions_m: tuple[float, float, float] | None = None,
    current_weight_kg: float = 0.0,
    current_volume_cbm: float = 0.0,
) -> VehicleDispatchInput:
    length, width, height = box_dimensions_m or (None, None, None)
    return VehicleDispatchInput(
        vehicleId=vehicle_id,
        driverId=f"driver-{vehicle_id}",
        maxWeightKg=max_weight_kg,
        maxVolumeCbm=max_volume_cbm,
        boxLengthM=length,
        boxWidthM=width,
        boxHeightM=height,
        currentWeightKg=current_weight_kg,
        currentVolumeCbm=current_volume_cbm,
        currentLocation=LocationPoint(lat=10.69, lng=106.59),
    )


async def deterministic_distance_matrix(coordinates):
    size = len(coordinates)
    distances = [
        [0.0 if row == column else 1.0 + abs(row - column) / 100.0 for column in range(size)]
        for row in range(size)
    ]
    durations = [
        [0.0 if row == column else 2.0 + abs(row - column) / 100.0 for column in range(size)]
        for row in range(size)
    ]
    return {"distances_km": distances, "durations_min": durations}


class OrToolsRoutingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.service = VrpService()
        osrm_patch = patch(
            "app.services.vrp_service.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=deterministic_distance_matrix),
        )
        osrm_patch.start()
        self.addCleanup(osrm_patch.stop)

    def test_ortools_dependency_and_routing_model_are_real(self) -> None:
        self.assertTrue(ortools.__version__)
        self.assertTrue(vrp_module.ORTOOLS_AVAILABLE)
        self.assertEqual(
            vrp_module.pywrapcp.RoutingModel.__module__,
            "ortools.constraint_solver.pywrapcp",
        )

    async def optimize_with_real_ortools(self, orders, vehicles):
        self.assertTrue(
            vrp_module.ORTOOLS_AVAILABLE,
            "This suite must run in an environment that imports Google OR-Tools.",
        )
        self.assertEqual(
            vrp_module.pywrapcp.RoutingModel.__module__,
            "ortools.constraint_solver.pywrapcp",
        )

        with patch.object(
            self.service,
            "_solve_with_heuristic",
            side_effect=AssertionError("Fallback heuristic must not run in the OR-Tools suite"),
        ) as fallback_solver:
            with patch.object(
                self.service,
                "_solve_with_ortools",
                wraps=self.service._solve_with_ortools,
            ) as ortools_solver:
                result = await self.service.optimize_routes(
                    OptimizeVrpRequest(orders=orders, vehicles=vehicles)
                )

        ortools_solver.assert_awaited_once()
        fallback_solver.assert_not_called()
        return result

    def assert_route_invariants(self, result, orders, vehicles) -> None:
        order_by_id = {order.orderId: order for order in orders}
        vehicle_by_id = {vehicle.vehicleId: vehicle for vehicle in vehicles}
        assigned_ids = []
        order_vehicle = {}

        for manifest in result.manifests:
            vehicle = vehicle_by_id[manifest.vehicleId]
            weight = vehicle.currentWeightKg
            volume = vehicle.currentVolumeCbm
            stop_types_by_order = {}

            self.assertEqual(len(manifest.orderIds), len(set(manifest.orderIds)))
            for stop in manifest.stops:
                if stop.orderId not in order_by_id:
                    continue
                order = order_by_id[stop.orderId]
                stop_types_by_order.setdefault(stop.orderId, []).append(stop.type)

                previous_vehicle = order_vehicle.setdefault(stop.orderId, manifest.vehicleId)
                self.assertEqual(previous_vehicle, manifest.vehicleId)

                if stop.type == "PICKUP":
                    weight += order.weightKg
                    volume += self.service.get_order_volume(order)
                else:
                    weight -= order.weightKg
                    volume -= self.service.get_order_volume(order)

                self.assertGreaterEqual(weight, -1e-9, f"negative weight after {stop}")
                self.assertGreaterEqual(volume, -1e-9, f"negative volume after {stop}")
                self.assertLessEqual(weight, vehicle.maxWeightKg + 1e-9)
                self.assertLessEqual(
                    volume,
                    self.service.get_vehicle_max_volume(vehicle) + 1e-9,
                )

            self.assertEqual(set(manifest.orderIds), set(stop_types_by_order))
            for order_id in manifest.orderIds:
                self.assertEqual(
                    stop_types_by_order[order_id],
                    ["PICKUP", "DELIVERY"],
                    f"pickup and delivery order is invalid for {order_id}",
                )
            assigned_ids.extend(manifest.orderIds)

        self.assertEqual(len(assigned_ids), len(set(assigned_ids)))
        self.assertEqual(
            Counter(assigned_ids + result.unassignedOrders),
            Counter(order_by_id.keys()),
        )

    async def test_real_solver_preserves_pairing_precedence_capacity_and_uniqueness(self) -> None:
        orders = [
            make_order("unit-a", weight_kg=60.0, volume_cbm=0.6, coordinate_offset=0.01),
            make_order("unit-b", weight_kg=60.0, volume_cbm=0.6, coordinate_offset=0.02),
            make_order("unit-c", weight_kg=40.0, volume_cbm=0.4, coordinate_offset=0.03),
        ]
        vehicles = [make_vehicle("vehicle-1"), make_vehicle("vehicle-2")]

        result = await self.optimize_with_real_ortools(orders, vehicles)

        self.assertTrue(result.success)
        self.assertEqual(result.unassignedOrders, [])
        # One vehicle may legally serve multiple units sequentially when it
        # unloads before the next pickup; the invariant is peak load, not the
        # sum of every unit ever visited by the manifest.
        self.assertGreaterEqual(result.totalManifests, 1)
        self.assertLessEqual(result.totalManifests, len(vehicles))
        self.assert_route_invariants(result, orders, vehicles)

    async def test_orders_over_weight_or_volume_are_unassigned(self) -> None:
        orders = [
            make_order("too-heavy", weight_kg=51.0, volume_cbm=0.01),
            make_order("too-large", weight_kg=1.0, volume_cbm=0.06, coordinate_offset=0.01),
        ]
        vehicles = [make_vehicle("small", max_weight_kg=50.0, max_volume_cbm=0.05)]

        result = await self.optimize_with_real_ortools(orders, vehicles)

        self.assertEqual(result.manifests, [])
        self.assertCountEqual(result.unassignedOrders, ["too-heavy", "too-large"])
        self.assert_route_invariants(result, orders, vehicles)

    async def test_existing_load_reduces_available_capacity(self) -> None:
        orders = [make_order("does-not-fit", weight_kg=11.0, volume_cbm=0.11)]
        vehicles = [
            make_vehicle(
                "nearly-full",
                max_weight_kg=100.0,
                max_volume_cbm=1.0,
                current_weight_kg=90.0,
                current_volume_cbm=0.9,
            )
        ]

        result = await self.optimize_with_real_ortools(orders, vehicles)

        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, ["does-not-fit"])
        self.assert_route_invariants(result, orders, vehicles)

    async def test_dimension_incompatible_order_is_unassigned(self) -> None:
        order = make_order(
            "too-long",
            weight_kg=1.0,
            volume_cbm=0.025,
            dimensions_cm=(250.0, 10.0, 10.0),
        )
        vehicle = make_vehicle(
            "short-box",
            max_weight_kg=100.0,
            max_volume_cbm=2.0,
            box_dimensions_m=(2.0, 1.0, 1.0),
        )

        result = await self.optimize_with_real_ortools([order], [vehicle])

        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, ["too-long"])
        self.assert_route_invariants(result, [order], [vehicle])

    async def test_empty_orders_or_vehicles_return_stable_empty_results(self) -> None:
        cases = [([], [make_vehicle("vehicle")]), ([make_order("unit")], [])]

        for orders, vehicles in cases:
            with self.subTest(orders=len(orders), vehicles=len(vehicles)):
                with patch.object(self.service, "_solve_with_ortools") as ortools_solver:
                    with patch.object(self.service, "_solve_with_heuristic") as fallback_solver:
                        result = await self.service.optimize_routes(
                            OptimizeVrpRequest(orders=orders, vehicles=vehicles)
                        )

                ortools_solver.assert_not_called()
                fallback_solver.assert_not_called()
                self.assertTrue(result.success)
                self.assertEqual(result.totalManifests, 0)
                self.assertEqual(result.manifests, [])
                self.assertEqual(result.unassignedOrders, [order.orderId for order in orders])


if __name__ == "__main__":
    unittest.main()
