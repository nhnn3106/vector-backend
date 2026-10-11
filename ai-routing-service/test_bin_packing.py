"""3D packing with rotation: what really fits in a cargo box.

Run: python -m unittest test_bin_packing -v
"""
import unittest

from app.models.vrp_schemas import LocationPoint, OrderDispatchInput, VehicleDispatchInput
from app.services.bin_packing_service import BinPackingService

L = LocationPoint(lat=10.78, lng=106.7, address="x")
VAN = (3.0, 1.6, 1.6)  # 300 x 160 x 160 cm


def item(i, length, width, height):
    return OrderDispatchInput(
        orderId=f"i{i}", shipmentUnitId=f"i{i}", weightKg=10, volumeCbm=length * width * height / 1e6,
        lengthCm=length, widthCm=width, heightCm=height, pickup=L, delivery=L,
    )


def van(max_weight=1000):
    return VehicleDispatchInput(
        vehicleId="van", driverId="d", maxWeightKg=max_weight, maxVolumeCbm=7.68,
        boxLengthM=3.0, boxWidthM=1.6, boxHeightM=1.6, currentLocation=L,
    )


def dims(*sides_cm):
    return tuple(s / 100.0 for s in sides_cm)


class PackItemsTests(unittest.TestCase):
    def fits(self, items_cm, bin_m=VAN):
        _, unplaced = BinPackingService.pack_items([dims(*i) for i in items_cm], bin_m)
        return unplaced

    def test_one_item_is_turned_to_fit(self):
        self.assertEqual(self.fits([(160, 300, 100)]), [])
        self.assertEqual(self.fits([(100, 160, 300)]), [])

    def test_item_longer_than_the_box_never_fits(self):
        self.assertEqual(self.fits([(320, 100, 100)]), [0])
        self.assertEqual(self.fits([(165, 165, 50)]), [0])

    def test_four_120cm_cubes_do_not_fit_a_van_only_two_do(self):
        # 4 x 1.728 m3 = 6.9 m3 <= 7.68 m3, but the 160 x 160 cross-section holds one cube.
        unplaced = self.fits([(120, 120, 120)] * 4)
        self.assertEqual(len(unplaced), 2)

    def test_many_small_boxes_that_really_fit(self):
        # 3 x 3 x 3 = 27 cubes of 50 cm need 150 x 150 x 150 cm
        self.assertEqual(self.fits([(50, 50, 50)] * 27), [])

    def test_boxes_may_be_stacked(self):
        # two 300 x 160 x 80 slabs one on top of the other fill the whole van
        self.assertEqual(self.fits([(300, 160, 80), (300, 160, 80)]), [])

    def test_no_item_overlaps_another_and_all_stay_inside(self):
        items = [(100, 80, 60), (120, 90, 50), (60, 60, 60), (150, 100, 40), (90, 90, 90), (200, 40, 40)]
        placements, unplaced = BinPackingService.pack_items([dims(*i) for i in items], VAN)
        placed = [p for p in placements if p]
        self.assertEqual(unplaced, [])
        for p in placed:
            self.assertLessEqual(p[0] + p[3], VAN[0] + 1e-6)
            self.assertLessEqual(p[1] + p[4], VAN[1] + 1e-6)
            self.assertLessEqual(p[2] + p[5], VAN[2] + 1e-6)
        for i, a in enumerate(placed):
            for b in placed[i + 1:]:
                self.assertFalse(BinPackingService._overlaps(a, b))


class EvaluatePackingTests(unittest.TestCase):
    def test_volume_that_fits_but_arrangement_that_does_not_is_rejected(self):
        result = BinPackingService().evaluate_packing([item(i, 120, 120, 120) for i in range(4)], van())
        self.assertFalse(result["is_feasible"])
        self.assertEqual(len(result["failed_orders"]), 2)
        self.assertTrue(any("cannot be arranged together" in w for w in result["warnings"]))

    def test_a_single_rotated_item_is_feasible(self):
        self.assertTrue(BinPackingService().evaluate_packing([item(0, 160, 300, 100)], van())["is_feasible"])

    def test_missing_dimensions_fall_back_to_a_cube_of_the_declared_volume(self):
        no_dims = OrderDispatchInput(orderId="n", shipmentUnitId="n", weightKg=10, volumeCbm=8.0, pickup=L, delivery=L)
        self.assertEqual(BinPackingService._get_item_dimensions(no_dims), (2.0, 2.0, 2.0))
        self.assertFalse(BinPackingService().evaluate_packing([no_dims], van())["is_feasible"])  # 2 m cube > 1.6 m box


class CheckPackingEndpointTests(unittest.TestCase):
    """POST /routing/check-packing — what manual dispatch asks before offering a vehicle."""

    def setUp(self):
        from fastapi.testclient import TestClient
        from main import app
        self.client = TestClient(app)

    def post(self, items):
        return self.client.post("/api/v1/routing/check-packing", json={
            "vehicle": van().model_dump(),
            "orders": [i.model_dump() for i in items],
        })

    def test_parcels_that_cannot_be_arranged_together_are_named(self):
        response = self.post([item(i, 120, 120, 120) for i in range(4)])
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["is_feasible"])
        self.assertEqual(len(body["failed_orders"]), 2)

    def test_parcels_that_fit_together_are_feasible(self):
        response = self.post([item(0, 300, 160, 80), item(1, 300, 160, 80)])
        self.assertTrue(response.json()["is_feasible"])


if __name__ == "__main__":
    unittest.main()
