"""A manifest is one trip: its total pickup weight must not exceed the vehicle capacity.

Regression: the VRP only bounded the load on board at any moment, so a 1000 kg van
was handed 6 x 600 kg (3600 kg) by serving the units back to back.
Run: python -m unittest test_vrp_total_capacity -v   (needs ortools)
"""
import unittest
from unittest.mock import patch

from app.models.vrp_schemas import (
    LocationPoint,
    OptimizeVrpRequest,
    OrderDispatchInput,
    VehicleDispatchInput,
)
from app.services.osrm_service import OsrmService
from app.services.vrp_service import ORTOOLS_AVAILABLE, VrpOptimizationService

PICKUP = LocationPoint(lat=10.7798, lng=106.6990, address="pickup")
DELIVERY = LocationPoint(lat=10.7716, lng=106.6985, address="delivery")  # ~1 km away: serving units back to back looks cheap


def unit(index: int, weight: float, dims=(100, 80, 60)) -> OrderDispatchInput:
    length, width, height = dims
    return OrderDispatchInput(
        orderId=f"u{index}",
        shipmentUnitId=f"u{index}",
        orderCode="T",
        weightKg=weight,
        volumeCbm=round(length * width * height / 1_000_000, 4),
        lengthCm=length,
        widthCm=width,
        heightCm=height,
        pickup=PICKUP,
        delivery=DELIVERY,
    )


def vehicle(vehicle_id: str, max_weight: float, lat: float, lng: float) -> VehicleDispatchInput:
    big = max_weight > 1000
    return VehicleDispatchInput(
        vehicleId=vehicle_id,
        driverId=f"d-{vehicle_id}",
        plateNumber=vehicle_id,
        maxWeightKg=max_weight,
        maxVolumeCbm=24.2 if big else 7.68,
        boxLengthM=5.0 if big else 3.0,
        boxWidthM=2.2 if big else 1.6,
        boxHeightM=2.2 if big else 1.6,
        currentLocation=LocationPoint(lat=lat, lng=lng, address="v"),
        currentWeightKg=0,
        currentVolumeCbm=0,
        pendingStops=[],
    )


@unittest.skipUnless(ORTOOLS_AVAILABLE, "ortools is not installed")
class VrpTotalCapacityTests(unittest.IsolatedAsyncioTestCase):
    async def solve(self, orders, vehicles):
        with patch.object(OsrmService, "get_distance_matrix", side_effect=RuntimeError("osrm down")):
            return await VrpOptimizationService().optimize_routes(OptimizeVrpRequest(orders=orders, vehicles=vehicles))

    async def test_heavy_order_is_split_across_vehicles_not_stacked_on_one(self):
        orders = [unit(i, 600) for i in range(6)]  # 3600 kg in total
        vehicles = [
            vehicle("van-1", 1000, 10.7716, 106.6985),
            vehicle("van-2", 1000, 10.8221, 106.6593),
            vehicle("truck-1", 3000, 10.7255, 106.7388),
        ]
        result = await self.solve(orders, vehicles)

        limits = {v.vehicleId: v.maxWeightKg for v in vehicles}
        for manifest in result.manifests:
            self.assertLessEqual(manifest.totalWeightKg, limits[manifest.vehicleId] + 1e-6, manifest.vehicleId)
        self.assertGreaterEqual(len(result.manifests), 2, "3600 kg cannot fit one vehicle")
        assigned = sum(m.totalWeightKg for m in result.manifests)
        self.assertAlmostEqual(assigned + 600 * len(result.unassignedOrders), 3600, delta=1)

    async def test_item_longer_than_a_van_box_goes_to_a_truck(self):
        # van box 300 x 160 x 160 cm, truck box 500 x 220 x 220 cm
        orders = [unit(0, 50, dims=(400, 100, 100))]
        vehicles = [vehicle("van-1", 1000, 10.7716, 106.6985), vehicle("truck-1", 3000, 10.7255, 106.7388)]
        result = await self.solve(orders, vehicles)

        self.assertEqual([m.vehicleId for m in result.manifests], ["truck-1"])
        self.assertEqual(result.unassignedOrders, [])

    async def test_item_longer_than_every_vehicle_is_left_unassigned(self):
        orders = [unit(0, 50, dims=(600, 100, 100))]
        vehicles = [vehicle("van-1", 1000, 10.7716, 106.6985), vehicle("truck-1", 3000, 10.7255, 106.7388)]
        result = await self.solve(orders, vehicles)

        self.assertEqual(result.manifests, [])
        self.assertEqual(result.unassignedOrders, ["u0"])

    async def test_total_volume_of_a_manifest_never_exceeds_the_box(self):
        # each unit 200 x 140 x 140 cm = 3.92 m3 fits a van (7.68 m3) alone, two do not.
        orders = [unit(i, 100, dims=(200, 140, 140)) for i in range(4)]
        vehicles = [vehicle("van-1", 1000, 10.7716, 106.6985), vehicle("van-2", 1000, 10.8221, 106.6593)]
        result = await self.solve(orders, vehicles)

        for manifest in result.manifests:
            self.assertLessEqual(manifest.totalVolumeCbm, 7.68 + 1e-6, manifest.vehicleId)
        self.assertEqual(sorted(m.totalVolumeCbm for m in result.manifests), [3.92, 3.92])
        self.assertEqual(len(result.unassignedOrders), 2)

    async def test_items_that_fit_by_volume_but_not_geometrically_are_spread_over_vans(self):
        # 4 x 120 cm cubes = 6.9 m3 fits the van's 7.68 m3, yet only 2 cubes fit its 160 x 160 cross-section.
        orders = [unit(i, 100, dims=(120, 120, 120)) for i in range(4)]
        vehicles = [vehicle("van-1", 1000, 10.7716, 106.6985), vehicle("van-2", 1000, 10.8221, 106.6593)]
        result = await self.solve(orders, vehicles)

        self.assertEqual(result.unassignedOrders, [])
        self.assertEqual(sorted(len(m.orderIds) for m in result.manifests), [2, 2])

    async def test_a_single_van_keeps_only_the_cubes_that_really_fit(self):
        orders = [unit(i, 100, dims=(120, 120, 120)) for i in range(4)]
        result = await self.solve(orders, [vehicle("van-1", 1000, 10.7716, 106.6985)])

        self.assertEqual(len(result.manifests), 1)
        self.assertEqual(len(result.manifests[0].orderIds), 2)
        self.assertEqual(len(result.unassignedOrders), 2)

    async def test_order_that_fits_one_vehicle_stays_on_one_vehicle(self):
        orders = [unit(i, 100) for i in range(4)]  # 400 kg
        vehicles = [vehicle("van-1", 1000, 10.7716, 106.6985), vehicle("truck-1", 3000, 10.7255, 106.7388)]
        result = await self.solve(orders, vehicles)
        self.assertEqual(len(result.manifests), 1)
        self.assertEqual(result.unassignedOrders, [])


if __name__ == "__main__":
    unittest.main()
