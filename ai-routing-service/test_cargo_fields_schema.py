"""Phase 0 (PLAN_XeChuyenDung_HangDacThu.md): cargo/refrigeration fields reach the
routing contract with safe defaults, and do not change any routing decision yet."""
import pytest
from pydantic import ValidationError

from app.models.vrp_schemas import LocationPoint, OrderDispatchInput, VehicleDispatchInput


def _order(**extra):
    return OrderDispatchInput(
        orderId="o1",
        pickup=LocationPoint(lat=10.8, lng=106.7),
        delivery=LocationPoint(lat=10.81, lng=106.71),
        **extra,
    )


def test_order_defaults_to_ordinary_cargo():
    order = _order()
    assert order.fragile is False
    assert order.keepUpright is False
    assert order.temperatureRequirement == "AMBIENT"


def test_order_accepts_cargo_flags():
    order = _order(fragile=True, keepUpright=True, temperatureRequirement="FROZEN")
    assert (order.fragile, order.keepUpright, order.temperatureRequirement) == (True, True, "FROZEN")


def test_order_rejects_unknown_temperature():
    with pytest.raises(ValidationError):
        _order(temperatureRequirement="-18")


def test_vehicle_defaults_to_no_refrigeration():
    vehicle = VehicleDispatchInput(vehicleId="v1", driverId="d1")
    assert vehicle.refrigeration == "NONE"
    assert VehicleDispatchInput(vehicleId="v1", driverId="d1", refrigeration="CHILLED").refrigeration == "CHILLED"
