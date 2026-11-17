"""Regression tests for dimension screening and fallback routing capacity.

Run from ai-routing-service: py -3.12 -m unittest test_capacity_constraints -v

Uses the real Pydantic models and services with the standard-library test runner.
The routing cases force the local heuristic, so OR-Tools and external services
are not exercised. Dimension screening checks rotations and aggregate volume;
it does not prove a complete 3D loading arrangement. These tests do not establish
that routing rejects every dimension warning, nor constitute E2E or benchmarks.
"""

import unittest
from collections import Counter
from itertools import permutations
from unittest.mock import patch

from pydantic import ValidationError

from app.models.vrp_schemas import (
    LocationPoint,
    OptimizeVrpRequest,
    OptimizeVrpResponse,
    OrderDispatchInput,
    VehicleDispatchInput,
)
from app.services.bin_packing_service import BinPackingService
from app.services.vrp_service import VrpService


def make_order(
    order_id: str = "order-1",
    *,
    weight_kg: float = 10.0,
    dimensions_cm: tuple[float, float, float] = (50.0, 50.0, 50.0),
) -> OrderDispatchInput:
    length, width, height = dimensions_cm
    return OrderDispatchInput(
        orderId=order_id,
        weightKg=weight_kg,
        volumeCbm=length * width * height / 1_000_000,
        lengthCm=length,
        widthCm=width,
        heightCm=height,
        pickup=LocationPoint(lat=10.80, lng=106.60, address="Pickup"),
        delivery=LocationPoint(lat=10.81, lng=106.61, address="Delivery"),
    )


def make_vehicle(
    vehicle_id: str = "vehicle-1",
    *,
    max_weight_kg: float = 100.0,
    box_dimensions_m: tuple[float, float, float] = (2.0, 1.0, 1.0),
    current_weight_kg: float = 0.0,
    current_volume_cbm: float = 0.0,
) -> VehicleDispatchInput:
    length, width, height = box_dimensions_m
    return VehicleDispatchInput(
        vehicleId=vehicle_id,
        driverId=f"driver-{vehicle_id}",
        maxWeightKg=max_weight_kg,
        maxVolumeCbm=length * width * height,
        boxLengthM=length,
        boxWidthM=width,
        boxHeightM=height,
        currentWeightKg=current_weight_kg,
        currentVolumeCbm=current_volume_cbm,
        currentLocation=LocationPoint(lat=10.79, lng=106.59),
    )


class DimensionScreeningTests(unittest.TestCase):
    def setUp(self) -> None:
        self.service = BinPackingService()

    def test_centimetre_dimensions_produce_cubic_metre_utilization(self) -> None:
        result = self.service.evaluate_packing([make_order()], make_vehicle())

        self.assertTrue(result["is_feasible"])
        self.assertEqual(result["bin_dimensions_m"], (2.0, 1.0, 1.0))
        self.assertEqual(result["bin_volume_m3"], 2.0)
        self.assertEqual(result["total_item_volume_m3"], 0.125)
        self.assertEqual(result["fill_rate_percent"], 6.25)
        self.assertEqual(result["packed_orders"], ["order-1"])
        self.assertEqual(result["failed_orders"], [])
        self.assertEqual(result["warnings"], [])

    def test_rotating_a_package_allows_each_orientation_to_fit(self) -> None:
        vehicle = make_vehicle(box_dimensions_m=(2.0, 1.0, 0.5))

        for dimensions in permutations((150.0, 80.0, 50.0)):
            with self.subTest(dimensions_cm=dimensions):
                order = make_order(dimensions_cm=dimensions)
                result = self.service.evaluate_packing([order], vehicle)

                self.assertTrue(result["is_feasible"])
                self.assertEqual(result["packed_orders"], [order.orderId])
                self.assertEqual(result["failed_orders"], [])
                self.assertEqual(result["warnings"], [])
                self.assertEqual(result["fill_rate_percent"], 60.0)

    def test_a_package_can_exactly_fill_the_box(self) -> None:
        order = make_order(dimensions_cm=(200.0, 100.0, 100.0))
        result = self.service.evaluate_packing([order], make_vehicle())

        self.assertTrue(result["is_feasible"])
        self.assertEqual(result["total_item_volume_m3"], 2.0)
        self.assertEqual(result["fill_rate_percent"], 100.0)
        self.assertEqual(result["packed_orders"], [order.orderId])
        self.assertEqual(result["warnings"], [])

    def test_small_volume_does_not_hide_an_oversized_dimension(self) -> None:
        # Both the longest side and the second-longest side must fit after rotation.
        for dimensions in ((201.0, 1.0, 1.0), (150.0, 101.0, 10.0)):
            with self.subTest(dimensions_cm=dimensions):
                order = make_order("oversized", dimensions_cm=dimensions)
                vehicle = make_vehicle()
                result = self.service.evaluate_packing([order], vehicle)

                self.assertLess(order.volumeCbm, vehicle.maxVolumeCbm)
                self.assertFalse(result["is_feasible"])
                self.assertEqual(result["packed_orders"], [])
                self.assertEqual(result["failed_orders"], [order.orderId])
                self.assertTrue(any(order.orderId in warning for warning in result["warnings"]))

    def test_individually_fitting_packages_can_exceed_total_volume(self) -> None:
        orders = [
            make_order(f"cube-{index}", dimensions_cm=(100.0, 100.0, 100.0))
            for index in range(3)
        ]
        result = self.service.evaluate_packing(orders, make_vehicle())

        self.assertFalse(result["is_feasible"])
        self.assertEqual(result["total_item_volume_m3"], 3.0)
        self.assertEqual(result["fill_rate_percent"], 150.0)
        self.assertEqual(result["failed_orders"], [])
        self.assertCountEqual(result["packed_orders"], [order.orderId for order in orders])
        self.assertTrue(any("Total volume" in warning for warning in result["warnings"]))

    def test_empty_load_has_zero_utilization_and_no_warnings(self) -> None:
        result = self.service.evaluate_packing([], make_vehicle())

        self.assertTrue(result["is_feasible"])
        self.assertEqual(result["total_item_volume_m3"], 0.0)
        self.assertEqual(result["fill_rate_percent"], 0.0)
        self.assertEqual(result["packed_orders"], [])
        self.assertEqual(result["failed_orders"], [])
        self.assertEqual(result["warnings"], [])

    def test_a_fitting_package_does_not_mask_another_package_failure(self) -> None:
        orders = [
            make_order("fits"),
            make_order("too-long", dimensions_cm=(250.0, 10.0, 10.0)),
        ]
        result = self.service.evaluate_packing(orders, make_vehicle())

        self.assertFalse(result["is_feasible"])
        self.assertEqual(result["packed_orders"], ["fits"])
        self.assertEqual(result["failed_orders"], ["too-long"])
        self.assertTrue(any("too-long" in warning for warning in result["warnings"]))


class FallbackRoutingCapacityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        solver_patch = patch("app.services.vrp_service.ORTOOLS_AVAILABLE", False)
        solver_patch.start()
        self.addCleanup(solver_patch.stop)
        self.service = VrpService()

    async def optimize(
        self,
        orders: list[OrderDispatchInput],
        vehicles: list[VehicleDispatchInput],
    ) -> OptimizeVrpResponse:
        return await self.service.optimize_routes(
            OptimizeVrpRequest(orders=orders, vehicles=vehicles)
        )

    async def test_empty_order_list_produces_no_manifest(self) -> None:
        result = await self.optimize([], [make_vehicle()])

        self.assertTrue(result.success)
        self.assertEqual(result.totalManifests, 0)
        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, [])

    async def test_package_longer_than_box_stays_unassigned(self) -> None:
        # Tổng trọng lượng/thể tích còn dư, nhưng cạnh 2,5 m dài hơn thùng 2 m.
        too_long = make_order("too-long", dimensions_cm=(250.0, 20.0, 20.0))
        fits = make_order("fits")
        result = await self.optimize([too_long, fits], [make_vehicle()])

        self.assertEqual(result.unassignedOrders, ["too-long"])
        self.assertEqual(result.manifests[0].orderIds, ["fits"])

    async def test_no_vehicles_leaves_every_order_unassigned(self) -> None:
        orders = [make_order("first"), make_order("second")]
        result = await self.optimize(orders, [])

        self.assertTrue(result.success)
        self.assertEqual(result.totalManifests, 0)
        self.assertEqual(result.manifests, [])
        self.assertCountEqual(result.unassignedOrders, ["first", "second"])

    async def test_loaded_cargo_and_new_order_can_exactly_reach_both_limits(self) -> None:
        vehicle = make_vehicle(current_weight_kg=60.0, current_volume_cbm=1.5)
        order = make_order("fits", weight_kg=40.0, dimensions_cm=(100.0, 100.0, 50.0))
        extra = make_order("no-space-left", weight_kg=1.0)
        result = await self.optimize([order, extra], [vehicle])

        self.assertEqual(result.totalManifests, 1)
        self.assertEqual(len(result.manifests), 1)
        manifest = result.manifests[0]
        self.assertEqual(manifest.orderIds, ["fits"])
        self.assertEqual(manifest.totalWeightKg, 100.0)
        self.assertEqual(manifest.totalVolumeCbm, 2.0)
        self.assertEqual(manifest.weightUtilizationPercent, 100.0)
        self.assertEqual(manifest.volumeUtilizationPercent, 100.0)
        self.assertEqual(result.unassignedOrders, ["no-space-left"])

    async def test_loaded_weight_prevents_overload_when_volume_is_available(self) -> None:
        vehicle = make_vehicle(current_weight_kg=95.0, current_volume_cbm=0.125)
        result = await self.optimize([make_order(weight_kg=10.0)], [vehicle])

        self.assertEqual(result.totalManifests, 0)
        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, ["order-1"])

    async def test_loaded_volume_prevents_overfill_when_weight_is_available(self) -> None:
        vehicle = make_vehicle(current_weight_kg=10.0, current_volume_cbm=1.9)
        result = await self.optimize([make_order(weight_kg=1.0)], [vehicle])

        self.assertEqual(result.totalManifests, 0)
        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, ["order-1"])

    async def test_bulky_light_cargo_is_limited_by_volume(self) -> None:
        bulky = make_order("bulky", weight_kg=1.0, dimensions_cm=(200.0, 100.0, 100.0))
        compact = make_order("compact", weight_kg=90.0)
        result = await self.optimize([bulky, compact], [make_vehicle()])

        self.assertEqual(len(result.manifests), 1)
        manifest = result.manifests[0]
        self.assertEqual(manifest.orderIds, ["bulky"])
        self.assertEqual(manifest.totalWeightKg, 1.0)
        self.assertEqual(manifest.totalVolumeCbm, 2.0)
        self.assertEqual(result.unassignedOrders, ["compact"])

    async def test_compact_heavy_cargo_is_limited_by_weight(self) -> None:
        heavy = make_order("heavy", weight_kg=100.0)
        light = make_order("light", weight_kg=1.0)
        result = await self.optimize([heavy, light], [make_vehicle()])

        self.assertEqual(len(result.manifests), 1)
        manifest = result.manifests[0]
        self.assertEqual(manifest.orderIds, ["heavy"])
        self.assertEqual(manifest.totalWeightKg, 100.0)
        self.assertEqual(manifest.totalVolumeCbm, 0.125)
        self.assertEqual(result.unassignedOrders, ["light"])

    async def test_order_that_exceeds_every_vehicle_stays_unassigned(self) -> None:
        vehicles = [make_vehicle("small"), make_vehicle("large", max_weight_kg=200.0)]
        result = await self.optimize([make_order("too-heavy", weight_kg=201.0)], vehicles)

        self.assertEqual(result.totalManifests, 0)
        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, ["too-heavy"])

    async def test_multiple_vehicles_preserve_every_order_without_duplicate_assignments(self) -> None:
        orders = [make_order(f"order-{index}", weight_kg=60.0) for index in range(5)]
        vehicles = [make_vehicle("first"), make_vehicle("second")]
        result = await self.optimize(orders, vehicles)

        self.assertTrue(result.success)
        self.assertEqual(result.totalManifests, 2)
        self.assertEqual(len(result.manifests), 2)
        assigned = [order_id for manifest in result.manifests for order_id in manifest.orderIds]
        self.assertEqual(len(assigned), 2)
        self.assertEqual(len(set(assigned)), 2)
        self.assertEqual(len(result.unassignedOrders), 3)
        self.assertEqual(
            Counter(assigned + result.unassignedOrders),
            Counter(order.orderId for order in orders),
        )
        self.assertCountEqual(
            [manifest.vehicleId for manifest in result.manifests],
            [vehicle.vehicleId for vehicle in vehicles],
        )
        for manifest in result.manifests:
            with self.subTest(vehicle_id=manifest.vehicleId):
                self.assertEqual(manifest.totalWeightKg, 60.0)
                self.assertEqual(manifest.totalVolumeCbm, 0.125)
                self.assertEqual(len(manifest.stops), 2)
                self.assertEqual([stop.type for stop in manifest.stops], ["PICKUP", "DELIVERY"])
                self.assertEqual([stop.sequence for stop in manifest.stops], [1, 2])
                self.assertTrue(all(stop.orderId == manifest.orderIds[0] for stop in manifest.stops))


class RoutingInputValidationTests(unittest.TestCase):
    def test_negative_order_weight_is_rejected(self) -> None:
        with self.assertRaises(ValidationError) as error:
            make_order(weight_kg=-1.0)

        self.assertIn(("weightKg",), [item["loc"] for item in error.exception.errors()])

    def test_negative_order_volume_is_rejected(self) -> None:
        payload = make_order().model_dump()
        payload["volumeCbm"] = -0.1

        with self.assertRaises(ValidationError) as error:
            OrderDispatchInput(**payload)

        self.assertIn(("volumeCbm",), [item["loc"] for item in error.exception.errors()])

    def test_nonpositive_vehicle_capacities_are_rejected(self) -> None:
        for field in ("maxWeightKg", "maxVolumeCbm"):
            for value in (0.0, -1.0):
                with self.subTest(field=field, value=value):
                    payload = make_vehicle().model_dump()
                    payload[field] = value

                    with self.assertRaises(ValidationError) as error:
                        VehicleDispatchInput(**payload)

                    self.assertIn((field,), [item["loc"] for item in error.exception.errors()])

    def test_negative_current_load_is_rejected(self) -> None:
        for field in ("currentWeightKg", "currentVolumeCbm"):
            with self.subTest(field=field):
                payload = make_vehicle().model_dump()
                payload[field] = -0.1

                with self.assertRaises(ValidationError) as error:
                    VehicleDispatchInput(**payload)

                self.assertIn((field,), [item["loc"] for item in error.exception.errors()])


if __name__ == "__main__":
    unittest.main()
