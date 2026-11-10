"""Giới hạn xe đưa vào OR-Tools + mỗi lúc một bài toán (kiểm thử tải 11/11/2026: OOM 512 MB)."""
import asyncio
import random

import pytest

from app.models.vrp_schemas import OptimizeVrpRequest
from app.services import vrp_service as vrp_module
from app.services.vrp_service import VrpService


def _request(n_orders, n_idle, n_enroute=0, seed=1):
    rnd = random.Random(seed)

    def pt():
        return {"lat": 10.70 + rnd.random() * 0.15, "lng": 106.60 + rnd.random() * 0.15}

    orders = [{"orderId": f"o{i}", "weightKg": 5, "volumeCbm": 0.02, "pickup": pt(), "delivery": pt()}
              for i in range(n_orders)]
    vehicles = [{"vehicleId": f"idle{j}", "driverId": f"d{j}", "currentLocation": pt()} for j in range(n_idle)]
    for j in range(n_enroute):
        p = pt()
        vehicles.append({"vehicleId": f"busy{j}", "driverId": f"b{j}", "currentLocation": pt(),
                         "pendingStops": [{"sequence": 1, "orderId": f"old{j}", "type": "DELIVERY",
                                           "lat": p["lat"], "lng": p["lng"], "weightKg": 5}]})
    return OptimizeVrpRequest(orders=orders, vehicles=vehicles)


def test_few_vehicles_are_kept_as_is():
    req = _request(5, 10)
    assert VrpService()._candidate_vehicles(req.orders, req.vehicles) == req.vehicles


def test_caps_idle_vehicles_keeps_en_route_and_nearest(monkeypatch):
    monkeypatch.setattr(vrp_module, "MAX_IDLE_VEHICLES", 12)
    monkeypatch.setattr(vrp_module, "NEAREST_IDLE_PER_ORDER", 3)
    req = _request(6, 100, n_enroute=4)
    svc = VrpService()
    kept = svc._candidate_vehicles(req.orders, req.vehicles)
    ids = [v.vehicleId for v in kept]

    assert sum(1 for i in ids if i.startswith("busy")) == 4
    assert sum(1 for i in ids if i.startswith("idle")) <= 12
    # Mỗi đơn đều giữ được xe rảnh gần nhất của mình.
    idle = [v for v in req.vehicles if not v.pendingStops]
    for order in req.orders:
        nearest = min(idle, key=lambda v: svc.haversine_distance(
            v.currentLocation.lat, v.currentLocation.lng, order.pickup.lat, order.pickup.lng))
        assert nearest.vehicleId in ids
    # Giữ nguyên thứ tự đầu vào.
    order_in_input = [v.vehicleId for v in req.vehicles]
    assert ids == sorted(ids, key=order_in_input.index)


def test_vehicle_without_location_is_last_choice(monkeypatch):
    monkeypatch.setattr(vrp_module, "MAX_IDLE_VEHICLES", 2)
    monkeypatch.setattr(vrp_module, "NEAREST_IDLE_PER_ORDER", 2)
    req = _request(1, 5)
    req.vehicles[0].currentLocation = None
    kept = VrpService()._candidate_vehicles(req.orders, req.vehicles)
    assert req.vehicles[0].vehicleId not in [v.vehicleId for v in kept]


@pytest.mark.skipif(not vrp_module.ORTOOLS_AVAILABLE, reason="OR-Tools not installed")
def test_concurrent_solves_run_one_at_a_time(monkeypatch):
    svc = VrpService()
    active = {"now": 0, "max": 0}
    original = VrpService._solve_with_ortools

    async def tracked(self, *args, **kwargs):
        active["now"] += 1
        active["max"] = max(active["max"], active["now"])
        try:
            return await original(self, *args, **kwargs)
        finally:
            active["now"] -= 1

    monkeypatch.setattr(VrpService, "_solve_with_ortools", tracked)
    monkeypatch.setattr(vrp_module, "_SOLVER_SLOT", None)

    async def run():
        return await asyncio.gather(*[svc.optimize_routes(_request(3, 4, seed=s)) for s in range(3)])

    results = asyncio.run(run())
    assert all(r.success for r in results)
    assert active["max"] == 1
