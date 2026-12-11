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


def _fresh_queue(monkeypatch, waiting=2, wait_sec=20):
    monkeypatch.setattr(vrp_module, "_SOLVER_SLOT", None)
    monkeypatch.setattr(vrp_module, "_waiting_solves", 0)
    monkeypatch.setattr(vrp_module, "MAX_WAITING_SOLVES", waiting)
    monkeypatch.setattr(vrp_module, "MAX_WAIT_SECONDS", wait_sec)


def test_full_queue_rejects_immediately(monkeypatch):
    _fresh_queue(monkeypatch, waiting=1)

    async def run():
        slot = vrp_module._solver_slot()
        await slot.acquire()                      # một bài đang giải
        waiter = asyncio.create_task(_enter_and_leave())
        await asyncio.sleep(0)                    # một bài đang chờ -> hàng đầy
        with pytest.raises(vrp_module.VrpBusyError):
            async with vrp_module._admitted_solver_slot():
                pass
        slot.release()
        await waiter
        assert vrp_module._waiting_solves == 0
        assert not slot.locked()

    async def _enter_and_leave():
        async with vrp_module._admitted_solver_slot():
            pass

    asyncio.run(run())


def test_waiting_too_long_rejects(monkeypatch):
    _fresh_queue(monkeypatch, waiting=5, wait_sec=1)

    async def run():
        slot = vrp_module._solver_slot()
        await slot.acquire()
        with pytest.raises(vrp_module.VrpBusyError):
            async with vrp_module._admitted_solver_slot():
                pass
        assert vrp_module._waiting_solves == 0
        slot.release()

    asyncio.run(run())


def test_busy_returns_503(monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    from app.api import routes

    async def busy(_request):
        raise vrp_module.VrpBusyError("VRP solver busy")

    monkeypatch.setattr(routes.vrp_service, "optimize_routes", busy)
    res = TestClient(app).post("/api/v1/routing/optimize-vrp", json=_request(1, 1).model_dump(mode="json"))
    assert res.status_code == 503
    assert res.headers.get("retry-after") == "20"
    assert "busy" in res.json()["detail"]


def test_single_order_waits_only_when_queue_empty_batches_still_fit(monkeypatch):
    _fresh_queue(monkeypatch, waiting=2)

    async def hold(order_count):
        async with vrp_module._admitted_solver_slot(order_count):
            pass

    async def run():
        slot = vrp_module._solver_slot()
        await slot.acquire()                       # đang giải
        single = asyncio.create_task(hold(1))      # 1 đơn vào chờ (hàng trống)
        await asyncio.sleep(0)
        with pytest.raises(vrp_module.VrpBusyError):
            async with vrp_module._admitted_solver_slot(1):   # 1 đơn nữa: từ chối
                pass
        batch = asyncio.create_task(hold(40))      # lượt gom nhiều đơn vẫn vào được
        await asyncio.sleep(0)
        assert vrp_module._waiting_solves == 2
        slot.release()
        await asyncio.gather(single, batch)
        assert vrp_module._waiting_solves == 0

    asyncio.run(run())


def test_solve_time_scales_with_stops(monkeypatch):
    monkeypatch.setattr(vrp_module, "SOLVE_MS_PER_STOP", 100)
    monkeypatch.setattr(vrp_module, "SOLVE_MIN_MS", 300)
    monkeypatch.setattr(vrp_module, "SOLVE_MAX_MS", 3000)
    assert vrp_module._solve_time_limit_ms(2) == 300       # 1 đơn: không đốt 3 s
    assert vrp_module._solve_time_limit_ms(10) == 1000
    assert vrp_module._solve_time_limit_ms(80) == 3000     # bài lớn giữ trần cũ


def test_solve_time_is_capped_while_other_solves_wait(monkeypatch):
    monkeypatch.setattr(vrp_module, "SOLVE_MS_PER_STOP", 100)
    monkeypatch.setattr(vrp_module, "SOLVE_MIN_MS", 300)
    monkeypatch.setattr(vrp_module, "SOLVE_MAX_MS", 3000)
    monkeypatch.setattr(vrp_module, "SOLVE_BUSY_MAX_MS", 1000)
    monkeypatch.setattr(vrp_module, "_waiting_solves", 1)
    assert vrp_module._solve_time_limit_ms(80) == 1000     # có bài chờ: rút trần
    assert vrp_module._solve_time_limit_ms(5) == 500       # bài nhỏ không đổi
    assert vrp_module._solve_time_limit_ms(2) == 300
    monkeypatch.setattr(vrp_module, "_waiting_solves", 0)
    assert vrp_module._solve_time_limit_ms(80) == 3000


@pytest.mark.skipif(not vrp_module.ORTOOLS_AVAILABLE, reason="OR-Tools not installed")
def test_single_order_solves_well_under_old_three_seconds():
    import time
    req = _request(1, 30, n_enroute=5)
    started = time.monotonic()
    res = asyncio.run(VrpService().optimize_routes(req))
    assert res.success and res.totalManifests == 1
    assert time.monotonic() - started < 2.0
