"""Lớp Compatibility: kiện nào được lên xe nào (PLAN_XeChuyenDung_HangDacThu.md, Phase 4).

Đứng TRƯỚC solver: các cặp (kiện, xe) không tương thích bị cấm ngay từ đầu, nên
phần tối ưu chi phí (OR-Tools / heuristic / chèn tuyến) không cần biết gì về xe lạnh.

- Xe chở được kiện khi mức lạnh của xe >= mức nhiệt kiện cần:
  NONE chở AMBIENT; CHILLED (bảo ôn) chở AMBIENT/CHILLED; FROZEN chở tất cả.
- Xe lạnh chỉ có một vùng nhiệt: một chuyến chỉ một mức nhiệt. Xe đang chạy
  (có pendingStops) chỉ nhận thêm kiện cùng mức với chuyến của nó.
"""
from typing import Dict, List

from app.models.vrp_schemas import OrderDispatchInput, VehicleDispatchInput

_RANK: Dict[str, int] = {"AMBIENT": 0, "NONE": 0, "CHILLED": 1, "FROZEN": 2}

#: Thứ tự giải khi một lô có nhiều mức nhiệt: lạnh trước để giữ xe lạnh (hiếm) cho hàng lạnh.
TEMPERATURE_ORDER = ("FROZEN", "CHILLED", "AMBIENT")


def vehicle_carries(vehicle: VehicleDispatchInput, order: OrderDispatchInput) -> bool:
    return _RANK.get(vehicle.refrigeration, 0) >= _RANK.get(order.temperatureRequirement, 0)


def vehicle_trip_mode(vehicle: VehicleDispatchInput):
    """Mức nhiệt chuyến đang chạy của xe; None với xe rảnh (chưa có điểm dừng nào)."""
    if vehicle.currentTemperatureMode:
        return vehicle.currentTemperatureMode
    return "AMBIENT" if vehicle.pendingStops else None


def incompatibility(order: OrderDispatchInput, vehicle: VehicleDispatchInput):
    """Lý do kiện không lên được xe, hoặc None nếu được."""
    if not vehicle_carries(vehicle, order):
        return "REFRIGERATION"
    mode = vehicle_trip_mode(vehicle)
    if mode is not None and mode != order.temperatureRequirement:
        return "TRIP_TEMPERATURE"
    return None


def compatible(order: OrderDispatchInput, vehicle: VehicleDispatchInput) -> bool:
    return incompatibility(order, vehicle) is None


def temperature_groups(orders: List[OrderDispatchInput]) -> List[List[OrderDispatchInput]]:
    """Các nhóm kiện cùng mức nhiệt, theo TEMPERATURE_ORDER, bỏ nhóm rỗng."""
    groups = [[o for o in orders if o.temperatureRequirement == t] for t in TEMPERATURE_ORDER]
    return [group for group in groups if group]
