"""Ràng buộc xếp thùng hàng đặc thù (PLAN_XeChuyenDung_HangDacThu.md, Phase 5 — nhóm F, I, J).

    python -m pytest -q test_packing_handling.py
"""
import unittest
from unittest.mock import AsyncMock, patch

from app.models.vrp_schemas import (
    InsertOrdersRequest,
    LocationPoint,
    ManifestStopInput,
    OrderDispatchInput,
    UnitSpecInput,
    VehicleDispatchInput,
)
from app.services.bin_packing_service import BinPackingService
from app.services.route_insertion import RouteInsertionService

HERE = LocationPoint(lat=10.78, lng=106.70)


def order(order_id, dims, fragile=False, upright=False):
    length, width, height = dims
    return OrderDispatchInput(
        orderId=order_id, weightKg=10, volumeCbm=length * width * height / 1_000_000,
        lengthCm=length, widthCm=width, heightCm=height, fragile=fragile, keepUpright=upright,
        pickup=HERE, delivery=LocationPoint(lat=10.80, lng=106.72),
    )


def vehicle(box_m, stops=None):
    length, width, height = box_m
    return VehicleDispatchInput(
        vehicleId="v", driverId="d", maxWeightKg=1000, maxVolumeCbm=length * width * height,
        boxLengthM=length, boxWidthM=width, boxHeightM=height, currentLocation=HERE, pendingStops=stops or [],
    )


class Stackability(unittest.TestCase):
    """Nhóm F: không được đặt kiện khác lên trên kiện dễ vỡ."""

    # Thùng chỉ rộng bằng đúng một kiện: kiện thứ hai buộc phải chồng lên kiện thứ nhất.
    BOX = (0.5, 0.5, 1.0)

    def test_two_ordinary_boxes_stack(self):
        packer = BinPackingService()
        self.assertEqual(packer.unpackable_orders([order("a", (50, 50, 50)), order("b", (50, 50, 50))], vehicle(self.BOX)), [])

    def test_nothing_may_rest_on_a_fragile_box(self):
        # Hai kiện dễ vỡ: kiện nào nằm dưới cũng không được đỡ kiện kia -> một kiện không vào được.
        packer = BinPackingService()
        unfit = packer.unpackable_orders(
            [order("f1", (50, 50, 50), fragile=True), order("f2", (50, 50, 50), fragile=True)], vehicle(self.BOX)
        )
        self.assertEqual(len(unfit), 1)

    def test_a_loaded_fragile_box_is_not_lifted_onto_a_new_one(self):
        # Kiện dễ vỡ đã nằm sàn xe (fixed_prefix): kiện mới không được nhét xuống dưới nó.
        packer = BinPackingService()
        items = [order("loaded", (50, 50, 50), fragile=True), order("new", (50, 50, 50))]
        self.assertEqual(packer.unpackable_orders(items, vehicle(self.BOX), fixed_prefix=1), ["new"])
        self.assertEqual(packer.unpackable_orders(items, vehicle(self.BOX)), [])

    def test_a_fragile_box_may_go_on_top(self):
        _, unplaced = BinPackingService.pack_items(
            [(0.5, 0.5, 0.5), (0.5, 0.5, 0.5)], self.BOX, stackable=[True, False]
        )
        self.assertEqual(unplaced, [])

    def test_fragile_listed_first_still_ends_up_on_top(self):
        # Lỗi tìm ra ở case-12 (F3): kiện dễ vỡ đứng trước trong danh sách bị đặt xuống sàn.
        packer = BinPackingService()
        self.assertEqual(
            packer.unpackable_orders([order("fragile", (50, 50, 50), fragile=True), order("normal", (50, 50, 50))], vehicle(self.BOX)),
            [],
        )

    def test_two_fragile_boxes_side_by_side_still_fit(self):
        packer = BinPackingService()
        wide = (1.0, 0.5, 0.6)
        self.assertEqual(
            packer.unpackable_orders([order("f1", (50, 50, 50), fragile=True), order("f2", (50, 50, 50), fragile=True)], vehicle(wide)),
            [],
        )


class Orientation(unittest.TestCase):
    """Nhóm I: kiện giữ thẳng đứng cao 1,9m không vào thùng cao 1,8m dù nằm ngang thì vừa."""

    BOX = (4.0, 1.8, 1.8)

    def test_lying_down_fits_when_allowed(self):
        result = BinPackingService().evaluate_packing([order("tall", (60, 60, 190))], vehicle(self.BOX))
        self.assertTrue(result["is_feasible"])

    def test_upright_item_taller_than_the_box_is_rejected(self):
        result = BinPackingService().evaluate_packing([order("tall", (60, 60, 190), upright=True)], vehicle(self.BOX))
        self.assertFalse(result["is_feasible"])

    def test_upright_item_keeps_its_height_vertical_when_packed(self):
        placements, unplaced = BinPackingService.pack_items([(0.3, 0.4, 1.2)], (2.0, 1.5, 1.5), upright=[True])
        self.assertEqual(unplaced, [])
        self.assertAlmostEqual(placements[0][5], 1.2)  # dz = chiều cao khai báo

    def test_upright_items_cannot_lie_down_to_squeeze_in(self):
        # Hai kiện 1,0 × 0,5 × 0,9 (đứng): thùng cao 0,95 chỉ xếp được khi để đứng; thùng
        # cao 0,6 thì nằm ngang mới vừa — với cờ đứng phải bị loại.
        packer = BinPackingService()
        items = [order("u1", (100, 50, 90), upright=True), order("u2", (100, 50, 90), upright=True)]
        self.assertEqual(packer.unpackable_orders(items, vehicle((2.0, 0.5, 0.95))), [])
        self.assertEqual(len(packer.unpackable_orders(items, vehicle((2.0, 1.0, 0.6)))), 2)


def fake_matrix(nodes):
    size = len(nodes)
    return [[0.0 if i == j else 2.0 for j in range(size)] for i in range(size)]


class AddonPacksTheLoadOnBoard(unittest.IsolatedAsyncioTestCase):
    """Nhóm J: ghép đơn vào xe đang chạy phải xếp CÙNG hàng đang chở."""

    def setUp(self):
        patcher = patch(
            "app.services.route_insertion.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=RuntimeError("no osrm in tests")),
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def busy_vehicle(self, fragile_on_board):
        units = [UnitSpecInput(unitId="old-1", weightKg=10, lengthCm=50, widthCm=50, heightCm=50, fragile=fragile_on_board)]
        stop = ManifestStopInput(sequence=1, orderId="old", type="DELIVERY", lat=10.79, lng=106.71,
                                 weightKg=10, volumeCbm=0.125, stopId="s1", shipmentUnitIds=["old-1"], units=units)
        # Thùng chỉ chứa được hai kiện khi chồng lên nhau.
        return vehicle((0.5, 0.5, 1.0), stops=[stop])

    async def test_new_box_may_ride_on_an_ordinary_box(self):
        response = await RouteInsertionService().insert_orders(
            InsertOrdersRequest(vehicle=self.busy_vehicle(False), orders=[order("new", (50, 50, 50))], maxDelayMin=60)
        )
        self.assertNotIn(("CAPACITY", "PACKING"), [(r.reason, r.detail) for r in response.rejectedOrders])

    async def test_new_box_may_not_ride_on_a_fragile_box_on_board(self):
        response = await RouteInsertionService().insert_orders(
            InsertOrdersRequest(vehicle=self.busy_vehicle(True), orders=[order("new", (50, 50, 50))], maxDelayMin=60)
        )
        self.assertEqual(response.acceptedOrderIds, [])
        self.assertEqual([(r.reason, r.detail) for r in response.rejectedOrders], [("CAPACITY", "PACKING")])

    async def test_without_unit_sizes_the_old_check_still_applies(self):
        stop = ManifestStopInput(sequence=1, orderId="old", type="DELIVERY", lat=10.79, lng=106.71,
                                 weightKg=10, volumeCbm=0.125, stopId="s1")
        response = await RouteInsertionService().insert_orders(
            InsertOrdersRequest(vehicle=vehicle((0.5, 0.5, 1.0), stops=[stop]), orders=[order("new", (50, 50, 50))], maxDelayMin=60)
        )
        self.assertNotIn(("CAPACITY", "PACKING"), [(r.reason, r.detail) for r in response.rejectedOrders])


if __name__ == "__main__":
    unittest.main()
