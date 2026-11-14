"""Tests for inserting new orders into a running vehicle route.

Run from ai-routing-service/:

    python -m unittest test_route_insertion -v

Only the OSRM matrix is replaced (with a deterministic haversine matrix at
30 km/h). The validator below re-simulates a returned route on its own, so it
does not share code with the solver.
"""

import itertools
import math
import random
import time
import unittest
from unittest.mock import AsyncMock, patch

from app.models.vrp_schemas import (
    InsertOrdersBatchRequest,
    InsertOrdersRequest,
    LocationPoint,
    ManifestStopInput,
    OrderDispatchInput,
    ServiceMinutes,
    VehicleDispatchInput,
)
from app.services.route_insertion import RouteInsertionService

LAT = 10.7
KM_PER_DEG_LNG = 111.32 * math.cos(math.radians(LAT))
SPEED_KPH = 30.0
NO_SERVICE = ServiceMinutes(PICKUP=0.0, DELIVERY=0.0)


def at(km_x: float, km_y: float = 0.0) -> LocationPoint:
    return LocationPoint(lat=LAT + km_y / 111.32, lng=106.6 + km_x / KM_PER_DEG_LNG)


def km_between(a, b) -> float:
    radius = 6371.0
    dlat = math.radians(b.lat - a.lat)
    dlon = math.radians(b.lng - a.lng)
    h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(a.lat)) * math.cos(math.radians(b.lat)) * math.sin(dlon / 2) ** 2
    return radius * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h))


def minutes_between(a, b) -> float:
    return km_between(a, b) / SPEED_KPH * 60.0


async def geometric_matrix(coordinates):
    points = [LocationPoint(lat=lat, lng=lng) for lng, lat in coordinates]
    km = [[km_between(a, b) for b in points] for a in points]
    minutes = [[value / SPEED_KPH * 60.0 for value in row] for row in km]
    return {"distances_km": km, "durations_min": minutes}


def stop(seq, order_id, kind, point, *, weight=10.0, status="PENDING", stop_id=None, units=None):
    return ManifestStopInput(
        sequence=seq, orderId=order_id, type=kind, lat=point.lat, lng=point.lng,
        weightKg=weight, volumeCbm=0.01, status=status,
        stopId=stop_id or f"s{seq}", shipmentUnitIds=units,
    )


def order(order_id, pickup, delivery, weight=10.0):
    return OrderDispatchInput(
        orderId=order_id, weightKg=weight, volumeCbm=0.01, pickup=pickup, delivery=delivery,
    )


def vehicle(stops, *, current_weight=0.0, max_weight=1000.0, location=None):
    return VehicleDispatchInput(
        vehicleId="veh-1", driverId="drv-1", maxWeightKg=max_weight, maxVolumeCbm=50.0,
        currentLocation=location or at(0), currentWeightKg=current_weight, currentVolumeCbm=0.0,
        pendingStops=stops,
    )


def validate(case: unittest.TestCase, request: InsertOrdersRequest, response) -> None:
    """Independent re-simulation: precedence, capacity and the delay tolerance."""
    service = {"PICKUP": request.serviceMinutes.PICKUP, "DELIVERY": request.serviceMinutes.DELIVERY}
    veh = request.vehicle
    start = veh.currentLocation

    old = sorted(veh.pendingStops, key=lambda s: s.sequence)
    base_eta = {}
    t, prev = 0.0, start
    for s in old:
        here = LocationPoint(lat=s.lat, lng=s.lng)
        arrival = t if (s.status or "").upper() == "ARRIVED" else t + minutes_between(prev, here)
        if s.type == "DELIVERY":
            base_eta[s.stopId] = arrival
        t = arrival + service[s.type]
        prev = here

    weights = {(o.orderId, "PICKUP"): o.weightKg for o in request.orders}
    weights.update({(o.orderId, "DELIVERY"): o.weightKg for o in request.orders})
    old_by_id = {s.stopId: s for s in old}
    picked, load, t, prev = set(), veh.currentWeightKg, 0.0, start
    pending_pickup_orders = {s.orderId for s in old if s.type == "PICKUP"} | {o.orderId for o in request.orders}
    for s in response.plan.stops:
        here = LocationPoint(lat=s.lat, lng=s.lng)
        source = old_by_id.get(s.stopId) if s.stopId else None
        pinned = source is not None and (source.status or "").upper() == "ARRIVED"
        arrival = t if pinned else t + minutes_between(prev, here)
        if s.type == "DELIVERY" and s.orderId in pending_pickup_orders:
            case.assertIn(s.orderId, picked, f"delivery of {s.orderId} before its pickup")
        weight = source.weightKg if source else weights[(s.orderId, s.type)]
        load += weight if s.type == "PICKUP" else -weight
        case.assertLessEqual(load, veh.maxWeightKg + 1e-6, "capacity exceeded")
        if s.type == "PICKUP":
            picked.add(s.orderId)
        if s.stopId in base_eta:
            case.assertLessEqual(
                arrival, base_eta[s.stopId] + request.maxDelayMin + 1e-6,
                f"old delivery {s.stopId} delayed beyond tolerance",
            )
        t = arrival + service[s.type]
        prev = here


class RouteInsertionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        patcher = patch(
            "app.services.route_insertion.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=geometric_matrix),
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.service = RouteInsertionService()

    async def run_insert(self, request):
        response = await self.service.insert_orders(request)
        if response.plan:
            validate(self, request, response)
        return response

    async def test_case1_new_pickup_goes_before_the_current_target_when_nobody_is_delayed(self):
        stops = [
            stop(1, "o1", "PICKUP", at(10), status="IN_PROGRESS", stop_id="p1"),
            stop(2, "o1", "DELIVERY", at(20), stop_id="d1"),
        ]
        request = InsertOrdersRequest(
            vehicle=vehicle(stops),
            orders=[order("o2", at(2), at(3))],
            serviceMinutes=NO_SERVICE,
        )
        response = await self.run_insert(request)

        self.assertEqual(response.acceptedOrderIds, ["o2"])
        first = response.plan.stops[0]
        self.assertTrue(first.isNew)
        self.assertEqual(first.type, "PICKUP")
        self.assertTrue(response.firstStopChanged)
        self.assertEqual(response.previousFirstStop.stopId, "p1")
        self.assertLessEqual(response.maxOldDeliveryDelayMin, 2.0)

    async def test_case1_keeps_old_order_when_service_time_would_delay_the_old_delivery(self):
        stops = [
            stop(1, "o1", "PICKUP", at(10), status="IN_PROGRESS", stop_id="p1"),
            stop(2, "o1", "DELIVERY", at(20), stop_id="d1"),
        ]
        request = InsertOrdersRequest(vehicle=vehicle(stops), orders=[order("o2", at(2), at(3))])
        response = await self.run_insert(request)

        self.assertEqual(response.acceptedOrderIds, ["o2"])
        self.assertFalse(response.firstStopChanged)
        self.assertEqual(response.plan.stops[0].stopId, "p1")
        self.assertEqual([s.isNew for s in response.plan.stops], [False, False, True, True])
        self.assertEqual(response.maxOldDeliveryDelayMin, 0.0)

    async def test_case1_pickup_next_door_goes_before_old_delivery_with_dispatcher_tolerance(self):
        # The dispatcher sends detour tolerance + one pickup service time, so a
        # new pickup right next to the current pickup is collected on the spot
        # instead of after delivering o1 and driving back.
        stops = [
            stop(1, "o1", "PICKUP", at(1), status="IN_PROGRESS", stop_id="p1"),
            stop(2, "o1", "DELIVERY", at(8), stop_id="d1"),
        ]
        service = ServiceMinutes(PICKUP=10.0, DELIVERY=5.0)
        request = InsertOrdersRequest(
            vehicle=vehicle(stops),
            orders=[order("o2", at(1.3), at(8.5))],
            maxDelayMin=2.0 + service.PICKUP,
            serviceMinutes=service,
        )
        response = await self.run_insert(request)

        self.assertEqual(response.acceptedOrderIds, ["o2"])
        self.assertEqual(
            [(s.orderId, s.type) for s in response.plan.stops],
            [("o1", "PICKUP"), ("o2", "PICKUP"), ("o1", "DELIVERY"), ("o2", "DELIVERY")],
        )

    async def test_case2_new_order_on_the_way_is_inserted_before_the_old_delivery(self):
        stops = [stop(1, "o1", "DELIVERY", at(10), stop_id="d1")]
        request = InsertOrdersRequest(
            vehicle=vehicle(stops, current_weight=10.0),
            orders=[order("o2", at(4), at(6))],
            serviceMinutes=NO_SERVICE,
        )
        response = await self.run_insert(request)

        self.assertEqual(
            [(s.orderId, s.type) for s in response.plan.stops],
            [("o2", "PICKUP"), ("o2", "DELIVERY"), ("o1", "DELIVERY")],
        )
        self.assertEqual(response.plan.stops[2].delayMin, 0.0)

    async def test_old_stops_are_reordered_when_that_delays_nobody(self):
        stops = [
            stop(1, "far", "DELIVERY", at(20), stop_id="dfar"),
            stop(2, "mid", "DELIVERY", at(10), stop_id="dmid"),
        ]
        request = InsertOrdersRequest(
            vehicle=vehicle(stops, current_weight=20.0),
            orders=[order("o3", at(30), at(31))],
            serviceMinutes=NO_SERVICE,
        )
        response = await self.run_insert(request)

        ids = [s.stopId for s in response.plan.stops if s.stopId]
        self.assertEqual(ids, ["dmid", "dfar"])
        self.assertTrue(response.reordered)

    async def test_arrived_stop_is_pinned_first(self):
        stops = [
            stop(1, "a", "DELIVERY", at(5), status="ARRIVED", stop_id="arrived"),
            stop(2, "b", "DELIVERY", at(3), stop_id="b"),
        ]
        request = InsertOrdersRequest(
            vehicle=vehicle(stops, current_weight=20.0),
            orders=[order("o3", at(1), at(2))],
            serviceMinutes=NO_SERVICE,
        )
        response = await self.run_insert(request)
        self.assertEqual(response.plan.stops[0].stopId, "arrived")

    async def test_capacity_rejects_the_order(self):
        request = InsertOrdersRequest(
            vehicle=vehicle([stop(1, "o1", "DELIVERY", at(10))], current_weight=90.0, max_weight=100.0),
            orders=[order("big", at(2), at(3), weight=30.0)],
        )
        response = await self.run_insert(request)
        self.assertEqual(response.acceptedOrderIds, [])
        self.assertEqual(response.rejectedOrders[0].reason, "CAPACITY")
        self.assertIsNone(response.plan)

    async def test_capacity_allows_an_order_that_fits_after_a_delivery(self):
        request = InsertOrdersRequest(
            vehicle=vehicle([stop(1, "o1", "DELIVERY", at(10), weight=60.0)], current_weight=90.0, max_weight=100.0),
            orders=[order("o2", at(11), at(12), weight=30.0)],
        )
        response = await self.run_insert(request)
        self.assertEqual(response.acceptedOrderIds, ["o2"])
        self.assertEqual([s.orderId for s in response.plan.stops], ["o1", "o2", "o2"])

    async def test_max_additional_minutes_rejects_an_expensive_insertion(self):
        request = InsertOrdersRequest(
            vehicle=vehicle([stop(1, "o1", "DELIVERY", at(10))], current_weight=10.0),
            orders=[order("far", at(40), at(50))],
            maxAdditionalMin=10.0,
        )
        response = await self.run_insert(request)
        self.assertEqual(response.rejectedOrders[0].reason, "EXTRA_TIME")

    async def test_delivery_only_stop_without_a_pickup_is_treated_as_on_board(self):
        request = InsertOrdersRequest(
            vehicle=vehicle([stop(1, "gone", "DELIVERY", at(10))], current_weight=10.0),
            orders=[order("o2", at(11), at(12))],
        )
        response = await self.run_insert(request)
        self.assertEqual(response.acceptedOrderIds, ["o2"])

    async def test_falls_back_to_haversine_when_osrm_fails(self):
        with patch(
            "app.services.route_insertion.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=RuntimeError("osrm down")),
        ):
            request = InsertOrdersRequest(
                vehicle=vehicle([stop(1, "o1", "DELIVERY", at(10))], current_weight=10.0),
                orders=[order("o2", at(11), at(12))],
            )
            response = await self.service.insert_orders(request)
        self.assertEqual(response.provider, "haversine")
        self.assertEqual(response.acceptedOrderIds, ["o2"])

    async def test_route_level_endpoint(self):
        try:
            from app.api import routes
        except ImportError as error:  # fastapi is only present inside the service image
            self.skipTest(f"route module unavailable: {error}")
        request = InsertOrdersRequest(
            vehicle=vehicle([stop(1, "o1", "DELIVERY", at(10))], current_weight=10.0),
            orders=[order("o2", at(11), at(12))],
        )
        response = await routes.insert_orders(request)
        self.assertTrue(response.success)
        self.assertEqual(response.acceptedOrderIds, ["o2"])

    async def test_many_orders_keep_every_constraint(self):
        rng = random.Random(20260919)
        old_orders = []
        for index in range(20):
            old_orders.append(
                (f"old{index}", at(rng.uniform(-8, 8), rng.uniform(-8, 8)), at(rng.uniform(-8, 8), rng.uniform(-8, 8)))
            )

        # Build a valid base route by nearest neighbour under the precedence rule.
        remaining = [(oid, "PICKUP", p) for oid, p, _ in old_orders]
        deliveries = {oid: d for oid, _, d in old_orders}
        base, cursor, seq = [], at(0), 1
        while remaining:
            oid, kind, point = min(remaining, key=lambda item: minutes_between(cursor, item[2]))
            remaining.remove((oid, kind, point))
            base.append(stop(seq, oid, kind, point, weight=5.0, stop_id=f"{oid}-{kind[0]}"))
            seq += 1
            cursor = point
            if kind == "PICKUP":
                remaining.append((oid, "DELIVERY", deliveries[oid]))

        new_orders = [
            order(f"new{index}", at(rng.uniform(-8, 8), rng.uniform(-8, 8)), at(rng.uniform(-8, 8), rng.uniform(-8, 8)), 5.0)
            for index in range(3)
        ]
        request = InsertOrdersRequest(vehicle=vehicle(base, max_weight=1000.0), orders=new_orders)

        started = time.monotonic()
        response = await self.run_insert(request)
        elapsed = time.monotonic() - started

        self.assertLess(elapsed, 5.0)
        self.assertEqual(len(response.acceptedOrderIds), 3)
        self.assertEqual(len(response.plan.stops), 40 + 6)

        # Never worse than appending every accepted order at the very end.
        appended, prev, t = 0.0, None, 0.0
        service = {"PICKUP": 10.0, "DELIVERY": 5.0}
        prev, t = at(0), 0.0
        for s in base:
            here = LocationPoint(lat=s.lat, lng=s.lng)
            t += minutes_between(prev, here) + service[s.type]
            prev = here
        for o in new_orders:
            t += minutes_between(prev, o.pickup) + service["PICKUP"]
            t += minutes_between(o.pickup, o.delivery) + service["DELIVERY"]
            prev = o.delivery
        self.assertLessEqual(response.plan.estimatedMinutes, t + 0.1)

    async def test_result_is_close_to_the_exact_optimum_on_small_instances(self):
        rng = random.Random(7)
        gaps = []
        for _ in range(25):
            old_o = [(f"o{i}", at(rng.uniform(-6, 6), rng.uniform(-6, 6)), at(rng.uniform(-6, 6), rng.uniform(-6, 6))) for i in range(2)]
            new_o = order("new", at(rng.uniform(-6, 6), rng.uniform(-6, 6)), at(rng.uniform(-6, 6), rng.uniform(-6, 6)))
            base, seq = [], 1
            for oid, p, d in old_o:
                base.append(stop(seq, oid, "PICKUP", p, weight=1.0, stop_id=f"{oid}p"))
                base.append(stop(seq + 1, oid, "DELIVERY", d, weight=1.0, stop_id=f"{oid}d"))
                seq += 2
            request = InsertOrdersRequest(
                vehicle=vehicle(base), orders=[new_o], maxDelayMin=10_000.0, serviceMinutes=NO_SERVICE,
            )
            response = await self.service.insert_orders(request)

            nodes = [(oid, "PICKUP", p) for oid, p, _ in old_o] + [(oid, "DELIVERY", d) for oid, _, d in old_o]
            nodes += [("new", "PICKUP", new_o.pickup), ("new", "DELIVERY", new_o.delivery)]
            best = math.inf
            for perm in itertools.permutations(nodes):
                seen, ok, t, prev = set(), True, 0.0, at(0)
                for oid, kind, point in perm:
                    if kind == "DELIVERY" and oid not in seen:
                        ok = False
                        break
                    if kind == "PICKUP":
                        seen.add(oid)
                    t += minutes_between(prev, point)
                    prev = point
                if ok:
                    best = min(best, t)
            gaps.append(response.plan.estimatedMinutes / best if best else 1.0)

        self.assertLessEqual(max(gaps), 1.20, f"worst ratio to optimum: {max(gaps):.3f}")
        self.assertLessEqual(sum(gaps) / len(gaps), 1.05)



class InsertOrdersBatchTests(unittest.IsolatedAsyncioTestCase):
    """Một lời gọi cho nhiều xe đang chạy (kiểm thử tải 11/11/2026)."""

    def setUp(self) -> None:
        patcher = patch(
            "app.services.route_insertion.OsrmService.get_distance_matrix",
            new=AsyncMock(side_effect=geometric_matrix),
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.service = RouteInsertionService()

    def _vehicle(self, vehicle_id, km_x, max_weight=1000.0):
        v = vehicle([
            stop(1, f"{vehicle_id}-o", "PICKUP", at(km_x + 1), status="IN_PROGRESS", stop_id=f"{vehicle_id}-p"),
            stop(2, f"{vehicle_id}-o", "DELIVERY", at(km_x + 8), stop_id=f"{vehicle_id}-d"),
        ], location=at(km_x), max_weight=max_weight)
        return v.model_copy(update={"vehicleId": vehicle_id, "driverId": f"drv-{vehicle_id}"})

    async def test_batch_matches_single_calls_in_vehicle_order(self):
        orders = [order("new", at(2), at(5))]
        vehicles = [self._vehicle("near", 0), self._vehicle("far", 40), self._vehicle("full", 0, max_weight=5)]
        batch = await self.service.insert_orders_batch(
            InsertOrdersBatchRequest(vehicles=vehicles, orders=orders, serviceMinutes=NO_SERVICE))

        self.assertEqual([item.vehicleId for item in batch.results], ["near", "far", "full"])
        for v, item in zip(vehicles, batch.results):
            single = await self.service.insert_orders(
                InsertOrdersRequest(vehicle=v, orders=orders, serviceMinutes=NO_SERVICE))
            self.assertIsNone(item.error)
            self.assertEqual(item.result.acceptedOrderIds, single.acceptedOrderIds)
        self.assertEqual(batch.results[0].result.acceptedOrderIds, ["new"])
        self.assertEqual(batch.results[2].result.acceptedOrderIds, [])

    async def test_one_vehicle_failing_does_not_break_the_batch(self):
        original = self.service.insert_orders

        async def flaky(request):
            if request.vehicle.vehicleId == "bad":
                raise RuntimeError("boom")
            return await original(request)

        self.service.insert_orders = flaky
        batch = await self.service.insert_orders_batch(InsertOrdersBatchRequest(
            vehicles=[self._vehicle("bad", 0), self._vehicle("good", 0)],
            orders=[order("new", at(2), at(5))], serviceMinutes=NO_SERVICE))

        self.assertEqual(batch.results[0].error, "boom")
        self.assertIsNone(batch.results[0].result)
        self.assertEqual(batch.results[1].result.acceptedOrderIds, ["new"])


def test_insert_orders_batch_endpoint():
    from fastapi.testclient import TestClient
    from main import app

    v = InsertOrdersBatchTests._vehicle(None, "v1", 0)
    body = InsertOrdersBatchRequest(vehicles=[v], orders=[order("new", at(2), at(5))]).model_dump(mode="json")
    with patch("app.services.route_insertion.OsrmService.get_distance_matrix",
               new=AsyncMock(side_effect=geometric_matrix)):
        res = TestClient(app).post("/api/v1/routing/insert-orders-batch", json=body)
    assert res.status_code == 200
    assert res.json()["results"][0]["vehicleId"] == "v1"
    assert res.json()["results"][0]["result"]["acceptedOrderIds"] == ["new"]


if __name__ == "__main__":
    unittest.main()
