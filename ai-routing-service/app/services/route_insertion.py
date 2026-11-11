"""Insert new pickup/delivery orders into a vehicle that is already on the road.

The route of one vehicle is a sequence of stops. A sequence is valid when it
reads like a bracket expression: a delivery is a ``)`` and may only appear
after the ``(`` of its pickup, and the running load (the bracket depth,
weighted by kg and m3) never exceeds the vehicle. Unlike real brackets the
pairs need not nest, so ``P1 P2 D1 D2`` is fine. A delivery whose pickup is no
longer in the route (goods already on board) is a pre-matched ``)``.

Existing DELIVERY stops may not arrive later than ``baseline ETA +
maxDelayMin``. The baseline is the ETA of the route as it is today, so
repeated insertions never accumulate delay.

Algorithm: cheapest insertion of each new pair with O(1) candidate checks
(prefix loads plus suffix minimum of delay slack), then local search
(relocate pair, relocate node, Or-opt) that may reorder old stops too.
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
from dataclasses import dataclass, field
from typing import Dict, FrozenSet, List, Optional, Sequence, Tuple

from app.models.vrp_schemas import (
    InsertOrdersBatchItem,
    InsertOrdersBatchRequest,
    InsertOrdersBatchResponse,
    InsertOrdersRequest,
    InsertOrdersResponse,
    ManifestPlanResponse,
    ManifestStopResponse,
    OrderDispatchInput,
    RejectedOrder,
    StopRef,
    VehicleDispatchInput,
)
from app.services.bin_packing_service import BinPackingService
from app.services.osrm_service import OsrmService
from app.services.vrp_service import VrpService

logger = logging.getLogger("route_insertion")

INF = float("inf")
EPS = 1e-9
FALLBACK_SPEED_KPH = 30.0
MAX_LOCAL_SEARCH_PASSES = 50
FAR_MINUTES = 9999.0


@dataclass
class RouteNode:
    key: str
    order_id: str
    kind: str  # PICKUP | DELIVERY | START
    lat: float
    lng: float
    weight: float = 0.0
    volume: float = 0.0
    is_new: bool = False
    pinned: bool = False
    stop_id: Optional[str] = None
    order_code: Optional[str] = None
    address: Optional[str] = None
    unit_ids: Optional[FrozenSet[str]] = None
    # Escrow the driver must hold for a new order (VND); set on its pickup node only.
    escrow: int = 0


@dataclass
class Simulation:
    arrival: List[float]
    finish_at: List[float]
    load_w: List[float]  # load before node 0, then after each node (len m + 1)
    load_v: List[float]
    finish: float


@dataclass
class InsertionResult:
    sequence: List[int]
    accepted_orders: List[str]
    rejected: List[RejectedOrder]
    base_sequence: List[int]


def _units_compatible(a: Optional[FrozenSet[str]], b: Optional[FrozenSet[str]]) -> bool:
    if not a or not b:
        return True
    return bool(a & b)


class RouteInsertionSolver:
    """Pure (synchronous) solver. Node 0 is the vehicle's current position."""

    def __init__(
        self,
        nodes: Sequence[RouteNode],
        travel_min: Sequence[Sequence[float]],
        service_min: Dict[str, float],
        cap_weight: float,
        cap_volume: float,
        load_weight: float,
        load_volume: float,
        tolerance_min: float,
    ) -> None:
        self.nodes = list(nodes)
        self.T = travel_min
        self.service = service_min
        self.cap_w = cap_weight
        self.cap_v = cap_volume
        self.load_w0 = load_weight
        self.load_v0 = load_volume
        self.tol = tolerance_min
        self.base_eta: Dict[int, float] = {}
        self.pinned_count = 0
        self.prereq: Dict[int, List[int]] = {}
        self.succ: Dict[int, List[int]] = {}
        self._svc = [self.service.get(n.kind, 0.0) for n in self.nodes]
        self._build_precedence()

    # ------------------------------------------------------------------ setup
    def _build_precedence(self) -> None:
        pickups = [i for i, n in enumerate(self.nodes) if n.kind == "PICKUP"]
        for d, dn in enumerate(self.nodes):
            if dn.kind != "DELIVERY":
                continue
            for p in pickups:
                pn = self.nodes[p]
                if pn.order_id == dn.order_id and _units_compatible(pn.unit_ids, dn.unit_ids):
                    self.prereq.setdefault(d, []).append(p)
                    self.succ.setdefault(p, []).append(d)

    def set_baseline(self, base_sequence: List[int]) -> None:
        sim = self.simulate(base_sequence)
        self.base_eta = {
            node: sim.arrival[k]
            for k, node in enumerate(base_sequence)
            if self.nodes[node].kind == "DELIVERY" and not self.nodes[node].is_new
        }
        self.pinned_count = sum(1 for n in base_sequence if self.nodes[n].pinned)

    # ------------------------------------------------------------- simulation
    def simulate(self, seq: Sequence[int]) -> Simulation:
        T, svc, nodes = self.T, self._svc, self.nodes
        t, prev = 0.0, 0
        lw, lv = self.load_w0, self.load_v0
        arrival: List[float] = []
        finish_at: List[float] = []
        load_w = [lw]
        load_v = [lv]
        for n in seq:
            node = nodes[n]
            a = t if node.pinned else t + T[prev][n]
            t = a + svc[n]
            arrival.append(a)
            finish_at.append(t)
            if node.kind == "PICKUP":
                lw += node.weight
                lv += node.volume
            else:
                lw -= node.weight
                lv -= node.volume
            load_w.append(lw)
            load_v.append(lv)
            prev = n
        return Simulation(arrival, finish_at, load_w, load_v, t)

    def violation(self, seq: Sequence[int], sim: Optional[Simulation] = None) -> Optional[str]:
        """Return None if valid, else PRECEDENCE | CAPACITY | DELAY_TOLERANCE."""
        sim = sim or self.simulate(seq)
        position = {n: k for k, n in enumerate(seq)}
        for d, prereqs in self.prereq.items():
            if d not in position:
                continue
            for p in prereqs:
                if p in position and position[p] > position[d]:
                    return "PRECEDENCE"
        for k in range(1, len(sim.load_w)):
            if sim.load_w[k] > self.cap_w + EPS or sim.load_v[k] > self.cap_v + EPS:
                return "CAPACITY"
        for k, n in enumerate(seq):
            limit = self.base_eta.get(n)
            if limit is not None and sim.arrival[k] > limit + self.tol + EPS:
                return "DELAY_TOLERANCE"
        return None

    # --------------------------------------------------------------- insertion
    def _slack(self, node: int, arrival: float) -> float:
        limit = self.base_eta.get(node)
        if limit is None:
            return INF
        return limit + self.tol - arrival

    def best_pair_insert(
        self, seq: List[int], p: int, d: int
    ) -> Tuple[Optional[Tuple[float, List[int]]], str]:
        """Cheapest valid placement of a (pickup, delivery) pair into ``seq``.

        Returns ``((added_minutes, new_sequence), "")`` or ``(None, reason)``.
        """
        m = len(seq)
        T = self.T
        sim = self.simulate(seq)
        arr, fin = sim.arrival, sim.finish_at
        lw, lv = sim.load_w, sim.load_v
        slack = [self._slack(seq[k], arr[k]) for k in range(m)]
        suffix = [INF] * (m + 1)
        for k in range(m - 1, -1, -1):
            suffix[k] = min(suffix[k + 1], slack[k])

        pn, dn = self.nodes[p], self.nodes[d]
        sp, sd = self._svc[p], self._svc[d]
        wp, vp = pn.weight, pn.volume
        d_limit = self.base_eta.get(d)
        d_limit = None if d_limit is None else d_limit + self.tol + EPS

        best: Optional[Tuple[float, int, int]] = None
        any_capacity_ok = False

        for i in range(self.pinned_count, m + 1):
            prev = seq[i - 1] if i > 0 else 0
            leave_prev = fin[i - 1] if i > 0 else 0.0
            nxt = seq[i] if i < m else None
            arr_p = leave_prev + T[prev][p]
            fin_p = arr_p + sp

            # j == i: pickup and delivery back to back.
            if lw[i] + wp <= self.cap_w + EPS and lv[i] + vp <= self.cap_v + EPS:
                any_capacity_ok = True
                arr_d = fin_p + T[p][d]
                fin_d = arr_d + sd
                if nxt is None:
                    added = fin_d - leave_prev
                    ok = True
                else:
                    added = fin_d + T[d][nxt] - (leave_prev + T[prev][nxt])
                    ok = added <= suffix[i] + EPS
                if ok and (d_limit is None or arr_d <= d_limit):
                    if best is None or added < best[0] - EPS:
                        best = (added, i, i)

            if nxt is None:
                continue

            # j > i: delivery placed after node seq[j - 1].
            shift1 = T[prev][p] + sp + T[p][nxt] - T[prev][nxt]
            run_min = INF
            run_w = lw[i]
            run_v = lv[i]
            for j in range(i + 1, m + 1):
                k = j - 1
                run_min = min(run_min, slack[k])
                if shift1 > run_min + EPS:
                    break
                run_w = max(run_w, lw[j])
                run_v = max(run_v, lv[j])
                if run_w + wp > self.cap_w + EPS or run_v + vp > self.cap_v + EPS:
                    break
                any_capacity_ok = True
                before = seq[k]
                arr_d = fin[k] + shift1 + T[before][d]
                if d_limit is not None and arr_d > d_limit:
                    continue
                nx2 = seq[j] if j < m else None
                if nx2 is None:
                    shift2 = T[before][d] + sd
                    total = shift1 + shift2
                else:
                    shift2 = T[before][d] + sd + T[d][nx2] - T[before][nx2]
                    total = shift1 + shift2
                    if total > suffix[j] + EPS:
                        continue
                if best is None or total < best[0] - EPS:
                    best = (total, i, j)

        if best is None:
            return None, ("DELAY_TOLERANCE" if any_capacity_ok else "CAPACITY")
        added, i, j = best
        if j == i:
            new_seq = seq[:i] + [p, d] + seq[i:]
        else:
            new_seq = seq[:i] + [p] + seq[i:j] + [d] + seq[j:]
        return (added, new_seq), ""

    # ------------------------------------------------------------ local search
    def _pairs(self, seq: List[int]) -> List[Tuple[int, int]]:
        present = set(seq)
        pairs = []
        for p in seq:
            node = self.nodes[p]
            if node.kind != "PICKUP" or node.pinned:
                continue
            ds = [d for d in self.succ.get(p, []) if d in present]
            if len(ds) != 1:
                continue
            d = ds[0]
            if self.nodes[d].pinned:
                continue
            ps = [q for q in self.prereq.get(d, []) if q in present]
            if len(ps) == 1:
                pairs.append((p, d))
        return pairs

    def local_search(self, seq: List[int], deadline: float) -> List[int]:
        best_finish = self.simulate(seq).finish
        for _ in range(MAX_LOCAL_SEARCH_PASSES):
            improved = False
            for p, d in self._pairs(seq):
                if time.monotonic() > deadline:
                    return seq
                reduced = [n for n in seq if n != p and n != d]
                found, _ = self.best_pair_insert(reduced, p, d)
                if found is None:
                    continue
                candidate = found[1]
                if candidate == seq:
                    continue
                finish = self.simulate(candidate).finish
                if finish < best_finish - 1e-6:
                    seq, best_finish, improved = candidate, finish, True
            for segment_len in (1, 2, 3):
                start = self.pinned_count
                while start + segment_len <= len(seq):
                    if time.monotonic() > deadline:
                        return seq
                    segment = seq[start : start + segment_len]
                    reduced = seq[:start] + seq[start + segment_len :]
                    winner = None
                    for gap in range(self.pinned_count, len(reduced) + 1):
                        if gap == start:
                            continue
                        candidate = reduced[:gap] + segment + reduced[gap:]
                        sim = self.simulate(candidate)
                        if sim.finish >= best_finish - 1e-6:
                            continue
                        if self.violation(candidate, sim) is None:
                            winner = (sim.finish, candidate)
                            best_finish = sim.finish
                    if winner is not None:
                        seq, improved = winner[1], True
                    start += 1
            if not improved:
                break
        return seq

    # ------------------------------------------------------------------- solve
    def solve(
        self,
        base_sequence: List[int],
        new_orders: List[Tuple[int, int]],
        time_budget_ms: int,
        max_added_min: Optional[float] = None,
        escrow_budget: Optional[int] = None,
    ) -> Tuple[List[int], List[Tuple[int, int]], Dict[int, str]]:
        """Return (sequence, accepted (p, d) pairs, {pickup node: reject reason}).

        ``escrow_budget`` (None = unlimited) caps the summed escrow of accepted
        orders: the driver holds all of it at once when accepting the add-on.
        """
        self.set_baseline(base_sequence)
        seq = list(base_sequence)
        remaining = list(new_orders)
        accepted: List[Tuple[int, int]] = []
        rejected: Dict[int, str] = {}
        escrow_left = escrow_budget

        while remaining:
            options = []
            for p, d in remaining:
                if escrow_left is not None and self.nodes[p].escrow > escrow_left:
                    rejected[p] = "ESCROW"
                    continue
                found, reason = self.best_pair_insert(seq, p, d)
                if found is None:
                    rejected[p] = reason
                elif max_added_min is not None and found[0] > max_added_min + EPS:
                    rejected[p] = "EXTRA_TIME"
                else:
                    options.append((found[0], p, d, found[1]))
            if not options:
                break
            options.sort(key=lambda o: (o[0], o[1]))
            _, p, d, seq = options[0]
            accepted.append((p, d))
            if escrow_left is not None:
                escrow_left -= self.nodes[p].escrow
            remaining = [pair for pair in remaining if pair[0] != p and pair[0] not in rejected]

        if time_budget_ms > 0 and len(seq) > 1:
            seq = self.local_search(seq, time.monotonic() + time_budget_ms / 1000.0)
        return seq, accepted, rejected


# ---------------------------------------------------------------------------
# Service layer: builds nodes and the travel matrix, then maps the result back.
# ---------------------------------------------------------------------------


def _weight_of(order: OrderDispatchInput) -> float:
    return float(order.weightKg or 1.0)


class RouteInsertionService:
    async def insert_orders(self, request: InsertOrdersRequest) -> InsertOrdersResponse:
        vehicle = request.vehicle
        stops = sorted(vehicle.pendingStops, key=lambda s: s.sequence)

        start = self._start_location(vehicle, request)
        nodes: List[RouteNode] = [RouteNode("START", "", "START", start[0], start[1])]

        old: List[int] = []
        for index, stop in enumerate(stops):
            status = (stop.status or "PENDING").upper()
            if status not in {"PENDING", "IN_PROGRESS", "ARRIVED"}:
                continue
            nodes.append(
                RouteNode(
                    key=f"old:{stop.stopId or index}",
                    order_id=stop.orderId,
                    kind=stop.type,
                    lat=stop.lat,
                    lng=stop.lng,
                    weight=abs(stop.weightKg or 0.0),
                    volume=abs(stop.volumeCbm or 0.0),
                    pinned=status == "ARRIVED",
                    stop_id=stop.stopId,
                    order_code=stop.orderCode,
                    address=stop.address,
                    unit_ids=frozenset(stop.shipmentUnitIds) if stop.shipmentUnitIds else None,
                )
            )
            old.append(len(nodes) - 1)
        # ARRIVED stops stay first even if the caller sent them out of order.
        old.sort(key=lambda n: (not nodes[n].pinned,))

        packing = BinPackingService()
        rejected: List[RejectedOrder] = []
        candidates: List[Tuple[OrderDispatchInput, int, int]] = []
        for order in request.orders:
            if not packing.evaluate_packing([order], vehicle).get("is_feasible", False):
                rejected.append(
                    RejectedOrder(orderId=order.orderId, reason="CAPACITY", detail="DIMENSIONS")
                )
                continue
            volume = VrpService.get_order_volume(order)
            nodes.append(
                RouteNode(
                    f"new:{order.orderId}:P", order.orderId, "PICKUP",
                    order.pickup.lat, order.pickup.lng, _weight_of(order), volume,
                    is_new=True, order_code=order.orderCode, address=order.pickup.address,
                    escrow=VrpService.get_escrow_demand(order),
                )
            )
            p = len(nodes) - 1
            nodes.append(
                RouteNode(
                    f"new:{order.orderId}:D", order.orderId, "DELIVERY",
                    order.delivery.lat, order.delivery.lng, _weight_of(order), volume,
                    is_new=True, order_code=order.orderCode, address=order.delivery.address,
                )
            )
            candidates.append((order, p, len(nodes) - 1))

        if not candidates:
            return InsertOrdersResponse(success=True, rejectedOrders=rejected)

        travel, distance, provider = await self._matrix(nodes)
        # Tìm kiếm cục bộ là Python thuần (tới timeBudgetMs): chạy trong luồng riêng
        # để event loop vẫn phục vụ request khác.
        return await asyncio.to_thread(
            self._solve_insertion,
            request, vehicle, nodes, travel, distance, provider, old, candidates, rejected,
        )

    def _solve_insertion(
        self, request, vehicle, nodes, travel, distance, provider, old, candidates, rejected,
    ) -> InsertOrdersResponse:
        solver = RouteInsertionSolver(
            nodes,
            travel,
            {"PICKUP": request.serviceMinutes.PICKUP, "DELIVERY": request.serviceMinutes.DELIVERY},
            cap_weight=vehicle.maxWeightKg,
            cap_volume=VrpService.get_vehicle_max_volume(vehicle),
            load_weight=vehicle.currentWeightKg or 0.0,
            load_volume=vehicle.currentVolumeCbm or 0.0,
            tolerance_min=request.maxDelayMin,
        )
        seq, accepted, reasons = solver.solve(
            old,
            [(p, d) for _, p, d in candidates],
            request.timeBudgetMs,
            request.maxAdditionalMin,
            VrpService.get_escrow_capacity(vehicle),
        )

        by_pickup = {p: order for order, p, _ in candidates}
        for p, reason in reasons.items():
            rejected.append(RejectedOrder(orderId=by_pickup[p].orderId, reason=reason))
        accepted_ids = [by_pickup[p].orderId for p, _ in accepted]
        if not accepted_ids:
            return InsertOrdersResponse(success=True, rejectedOrders=rejected, provider=provider)

        return self._build_response(
            vehicle, nodes, solver, distance, old, seq, accepted_ids, rejected, provider
        )

    async def insert_orders_batch(self, request: InsertOrdersBatchRequest) -> InsertOrdersBatchResponse:
        """Chèn cùng nhóm đơn vào từng xe, lần lượt (không tranh CPU với nhau).

        Lỗi của một xe chỉ làm xe đó không có kết quả; các xe còn lại vẫn được thử.
        """
        results: List[InsertOrdersBatchItem] = []
        for vehicle in request.vehicles:
            single = InsertOrdersRequest(
                vehicle=vehicle,
                orders=request.orders,
                maxDelayMin=request.maxDelayMin,
                serviceMinutes=request.serviceMinutes,
                timeBudgetMs=request.timeBudgetMs,
                maxAdditionalMin=request.maxAdditionalMin,
            )
            try:
                results.append(InsertOrdersBatchItem(
                    vehicleId=vehicle.vehicleId, result=await self.insert_orders(single)))
            except Exception as e:  # noqa: BLE001 — một xe lỗi không làm hỏng cả lô
                logger.warning("Insertion failed for vehicle %s: %s", vehicle.vehicleId, e)
                results.append(InsertOrdersBatchItem(vehicleId=vehicle.vehicleId, error=str(e)))
        return InsertOrdersBatchResponse(results=results)

    # ------------------------------------------------------------------ helpers
    @staticmethod
    def _start_location(vehicle: VehicleDispatchInput, request: InsertOrdersRequest) -> Tuple[float, float]:
        if vehicle.currentLocation:
            return vehicle.currentLocation.lat, vehicle.currentLocation.lng
        if vehicle.pendingStops:
            first = min(vehicle.pendingStops, key=lambda s: s.sequence)
            return first.lat, first.lng
        first_order = request.orders[0]
        return first_order.pickup.lat, first_order.pickup.lng

    @staticmethod
    async def _matrix(nodes: List[RouteNode]) -> Tuple[List[List[float]], List[List[float]], str]:
        size = len(nodes)
        try:
            data = await OsrmService().get_distance_matrix([(n.lng, n.lat) for n in nodes])
            km = data.get("distances_km", [])
            minutes = data.get("durations_min", [])
            travel = [[0.0] * size for _ in range(size)]
            distance = [[0.0] * size for _ in range(size)]
            for i in range(size):
                for j in range(size):
                    if i == j:
                        continue
                    dist = km[i][j]
                    dur = minutes[i][j] if i < len(minutes) and j < len(minutes[i]) else None
                    if dist is None or dist >= FAR_MINUTES:
                        dist = FAR_MINUTES
                    if dur is None or dur >= FAR_MINUTES:
                        dur = dist / FALLBACK_SPEED_KPH * 60.0
                    distance[i][j] = float(dist)
                    travel[i][j] = float(dur)
            return travel, distance, "osrm"
        except Exception as error:  # noqa: BLE001 - any OSRM failure degrades to haversine
            logger.warning("OSRM matrix failed (%s); using haversine.", error)
            travel = [[0.0] * size for _ in range(size)]
            distance = [[0.0] * size for _ in range(size)]
            for i in range(size):
                for j in range(size):
                    if i == j:
                        continue
                    km_ij = VrpService.haversine_distance(
                        nodes[i].lat, nodes[i].lng, nodes[j].lat, nodes[j].lng
                    )
                    distance[i][j] = km_ij
                    travel[i][j] = km_ij / FALLBACK_SPEED_KPH * 60.0
            return travel, distance, "haversine"

    def _build_response(
        self,
        vehicle: VehicleDispatchInput,
        nodes: List[RouteNode],
        solver: RouteInsertionSolver,
        distance: List[List[float]],
        base_seq: List[int],
        seq: List[int],
        accepted_ids: List[str],
        rejected: List[RejectedOrder],
        provider: str,
    ) -> InsertOrdersResponse:
        sim = solver.simulate(seq)
        base_sim = solver.simulate(base_seq)

        def route_km(sequence: List[int]) -> float:
            total, prev = 0.0, 0
            for n in sequence:
                if not nodes[n].pinned:
                    total += distance[prev][n]
                prev = n
            return total

        stops: List[ManifestStopResponse] = []
        max_delay = 0.0
        for k, n in enumerate(seq):
            node = nodes[n]
            base = solver.base_eta.get(n)
            delay = None
            if base is not None:
                delay = round(max(0.0, sim.arrival[k] - base), 2)
                max_delay = max(max_delay, delay)
            stops.append(
                ManifestStopResponse(
                    sequence=k + 1,
                    orderId=node.order_id,
                    orderCode=node.order_code,
                    type=node.kind,  # type: ignore[arg-type]
                    address=node.address,
                    lat=node.lat,
                    lng=node.lng,
                    stopId=node.stop_id,
                    etaMin=round(sim.arrival[k], 2),
                    delayMin=delay,
                    isNew=node.is_new,
                )
            )

        old_after = [n for n in seq if not nodes[n].is_new]
        reordered = old_after != [n for n in base_seq]
        first_changed = bool(base_seq) and seq[0] != base_seq[0]

        def ref(n: int) -> StopRef:
            node = nodes[n]
            return StopRef(
                stopId=node.stop_id, orderId=node.order_id,
                type=node.kind, isNew=node.is_new,  # type: ignore[arg-type]
            )

        pickups = sum(nodes[n].weight for n in seq if nodes[n].kind == "PICKUP")
        pickup_volume = sum(nodes[n].volume for n in seq if nodes[n].kind == "PICKUP")
        total_w = (vehicle.currentWeightKg or 0.0) + pickups
        total_v = (vehicle.currentVolumeCbm or 0.0) + pickup_volume
        cap_w, cap_v = solver.cap_w, solver.cap_v
        peak_w = max(sim.load_w) if sim.load_w else 0.0
        peak_v = max(sim.load_v) if sim.load_v else 0.0
        order_ids: List[str] = []
        for n in seq:
            if nodes[n].order_id not in order_ids:
                order_ids.append(nodes[n].order_id)

        plan = ManifestPlanResponse(
            vehicleId=vehicle.vehicleId,
            driverId=vehicle.driverId,
            plateNumber=vehicle.plateNumber,
            totalWeightKg=round(total_w, 2),
            totalVolumeCbm=round(total_v, 3),
            weightUtilizationPercent=round(min(100.0, peak_w / cap_w * 100.0), 1) if cap_w else 0.0,
            volumeUtilizationPercent=round(min(100.0, peak_v / cap_v * 100.0), 1) if cap_v else 0.0,
            totalDistanceKm=round(route_km(seq), 2),
            estimatedMinutes=round(sim.finish, 1),
            orderIds=order_ids,
            stops=stops,
        )
        return InsertOrdersResponse(
            success=True,
            acceptedOrderIds=accepted_ids,
            rejectedOrders=rejected,
            plan=plan,
            reordered=reordered,
            firstStopChanged=first_changed,
            previousFirstStop=ref(base_seq[0]) if base_seq else None,
            newFirstStop=ref(seq[0]) if seq else None,
            additionalMinutes=round(sim.finish - base_sim.finish, 2),
            additionalDistanceKm=round(route_km(seq) - route_km(base_seq), 2),
            maxOldDeliveryDelayMin=round(max_delay, 2),
            provider=provider,  # type: ignore[arg-type]
        )
