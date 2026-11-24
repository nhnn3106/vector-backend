"""Bộ giải dự phòng VRP lấy–giao (PDP) không cần OR-Tools, tối thiểu tổng quãng đường.

Thay cho thuật toán tham lam láng giềng gần nhất cũ (lấy hết rồi giao hết, đường chim
bay). Chạy trên cùng ma trận khoảng cách/thời gian (OSRM) mà nhánh OR-Tools dùng:

1. Dựng lời giải đầu bằng chèn theo regret-2: mỗi bước chọn đơn mà nếu không xếp ngay
   vào xe tốt nhất thì thiệt nhiều nhất, chèn cặp (lấy, giao) vào vị trí làm tăng
   quãng đường ít nhất.
2. Cải thiện bằng LNS (phá và dựng lại): bỏ ra một nhóm đơn liên quan (Shaw removal)
   rồi chèn lại bằng regret; nhận lời giải theo kiểu record-to-record.
3. Mỗi tuyến bị sửa được sắp lại thứ tự điểm dừng: tuyến ≤ ASTAR_MAX_STOPS điểm dùng
   A* (tối ưu chính xác theo quãng đường, có ràng buộc lấy trước giao, thứ tự điểm dở
   dang, tải); tuyến dài hơn dùng or-opt.

Ràng buộc giống mô hình OR-Tools: tải tức thời và tổng lấy trong chuyến (khối lượng,
thể tích), ký quỹ, khung giờ đơn, hết ca, xe được phép cho từng đơn, điểm dở dang giữ
nguyên thứ tự. Tuyến mở (không tính đường về), như OR-Tools (cung tới nút kết thúc = 0).

Tất định: cùng đầu vào cho cùng kết quả (hạt giống cố định, số vòng LNS cố định);
thời hạn chỉ là chốt an toàn.
"""

from __future__ import annotations

import heapq
import random
import time
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Set, Tuple

INF = float("inf")
UNASSIGNED_PENALTY = 10**12
ASTAR_MAX_STOPS = 12
ASTAR_MAX_EXPANSIONS = 30_000
MAX_INSERT_CHECKS = 80
LNS_SEED = 20261124


@dataclass
class PdpVehicle:
    start: int
    weight_cap: int
    volume_cap: int
    escrow_cap: Optional[int] = None
    shift_end: Optional[float] = None
    pending: List[int] = field(default_factory=list)


@dataclass
class PdpOrder:
    pickup: int
    delivery: int


class PdpHeuristic:
    def __init__(
        self,
        dist: Sequence[Sequence[int]],
        travel: Sequence[Sequence[float]],
        weight: Sequence[int],
        volume: Sequence[int],
        escrow: Sequence[int],
        windows: Sequence[Optional[Tuple[float, float]]],
        orders: List[PdpOrder],
        vehicles: List[PdpVehicle],
        allowed: List[Set[int]],
        max_time: float = 1440.0,
    ) -> None:
        self.D = dist
        self.T = travel
        self.w = weight
        self.v = volume
        self.esc = escrow
        self.win = windows
        self.orders = orders
        self.vehicles = vehicles
        self.allowed = allowed
        self.max_time = max_time
        self.pickup_of = {o.delivery: o.pickup for o in orders}
        self.pending_prev: Dict[int, int] = {}
        for veh in vehicles:
            for a, b in zip(veh.pending, veh.pending[1:]):
                self.pending_prev[b] = a

    # ------------------------------------------------------------- evaluation
    def route_cost(self, k: int, route: Sequence[int]) -> float:
        prev = self.vehicles[k].start
        total = 0
        for n in route:
            total += self.D[prev][n]
            prev = n
        return total

    def simulate(self, k: int, route: Sequence[int]) -> Optional[List[float]]:
        """Arrival time (minutes, after service) of every stop; None if infeasible."""
        veh = self.vehicles[k]
        prev = veh.start
        t = 0.0
        load_w = load_v = tot_w = tot_v = esc = 0
        limit = self.max_time if veh.shift_end is None else min(self.max_time, veh.shift_end)
        etas: List[float] = []
        members = set(route)
        seen: Set[int] = set()
        for n in route:
            pre = self.pickup_of.get(n)
            if pre is None:
                pre = self.pending_prev.get(n)
            if pre is not None and pre in members and pre not in seen:
                return None  # delivery before its pickup / pending stops out of order
            seen.add(n)
            t += self.T[prev][n]
            win = self.win[n]
            if win is not None:
                if t < win[0]:
                    t = win[0]
                if t > win[1]:
                    return None
            if t > limit:
                return None
            dw, dv = self.w[n], self.v[n]
            load_w = max(0, load_w + dw)
            load_v = max(0, load_v + dv)
            if load_w > veh.weight_cap or load_v > veh.volume_cap:
                return None
            if dw > 0:
                tot_w += dw
            if dv > 0:
                tot_v += dv
            if tot_w > veh.weight_cap or tot_v > veh.volume_cap:
                return None
            esc += self.esc[n]
            if veh.escrow_cap is not None and esc > veh.escrow_cap:
                return None
            etas.append(t)
            prev = n
        return etas

    def _totals_fit(self, k: int, route: Sequence[int], o: PdpOrder) -> bool:
        veh = self.vehicles[k]
        tot_w = sum(max(0, self.w[n]) for n in route) + max(0, self.w[o.pickup])
        tot_v = sum(max(0, self.v[n]) for n in route) + max(0, self.v[o.pickup])
        if tot_w > veh.weight_cap or tot_v > veh.volume_cap:
            return False
        if veh.escrow_cap is not None:
            if sum(self.esc[n] for n in route) + self.esc[o.pickup] > veh.escrow_cap:
                return False
        return True

    # -------------------------------------------------------------- insertion
    def best_insert(self, k: int, route: List[int], oi: int) -> Optional[Tuple[float, List[int]]]:
        o = self.orders[oi]
        if k not in self.allowed[oi] or not self._totals_fit(k, route, o):
            return None
        D = self.D
        p, d = o.pickup, o.delivery
        seq = [self.vehicles[k].start] + route
        L = len(route)
        dp = [0.0] * (L + 1)
        dd = [0.0] * (L + 1)
        same = [0.0] * (L + 1)
        for i in range(L + 1):
            a = seq[i]
            if i < L:
                b = seq[i + 1]
                base = D[a][b]
                dp[i] = D[a][p] + D[p][b] - base
                dd[i] = D[a][d] + D[d][b] - base
                same[i] = D[a][p] + D[p][d] + D[d][b] - base
            else:
                dp[i] = D[a][p]
                dd[i] = D[a][d]
                same[i] = D[a][p] + D[p][d]
        cands = []
        for i in range(L + 1):
            cands.append((same[i], i, i))
            dpi = dp[i]
            for j in range(i + 1, L + 1):
                cands.append((dpi + dd[j], i, j))
        cands.sort()
        for checks, (delta, i, j) in enumerate(cands):
            if checks >= MAX_INSERT_CHECKS:
                break
            if i == j:
                new = route[:i] + [p, d] + route[i:]
            else:
                new = route[:i] + [p] + route[i:j] + [d] + route[j:]
            if self.simulate(k, new) is not None:
                return delta, new
        return None

    def recreate(self, routes: List[List[int]], assign: List[Optional[int]],
                 pending_orders: List[int]) -> None:
        """Regret-2 insertion of ``pending_orders`` into ``routes`` (in place)."""
        cache: Dict[int, Dict[int, Optional[Tuple[float, List[int]]]]] = {}
        for oi in pending_orders:
            cache[oi] = {k: self.best_insert(k, routes[k], oi) for k in self.allowed[oi]}
        remaining = list(pending_orders)
        while remaining:
            pick = None
            for oi in remaining:
                opts = sorted((r[0], k) for k, r in cache[oi].items() if r is not None)
                if not opts:
                    continue
                regret = (opts[1][0] - opts[0][0]) if len(opts) > 1 else INF
                key = (regret, -opts[0][0], -oi)
                if pick is None or key > pick[0]:
                    pick = (key, oi, opts[0][1])
            if pick is None:
                break
            _, oi, k = pick
            routes[k] = cache[oi][k][1]
            assign[oi] = k
            remaining.remove(oi)
            for other in remaining:
                if k in cache[other]:
                    cache[other][k] = self.best_insert(k, routes[k], other)

    # -------------------------------------------------- intra-route ordering
    def astar_order(self, k: int, route: List[int]) -> Optional[List[int]]:
        """Shortest feasible order of the stops in ``route`` (open path from start)."""
        r = len(route)
        if r < 3 or r > ASTAR_MAX_STOPS:
            return None
        D = self.D
        start = self.vehicles[k].start
        index = {n: i for i, n in enumerate(route)}
        need = [0] * r
        for i, n in enumerate(route):
            pre = self.pickup_of.get(n)
            if pre is None:
                pre = self.pending_prev.get(n)
            if pre is not None and pre in index:
                need[i] = 1 << index[pre]
        full = (1 << r) - 1
        # cols[i][u] = distance into stop i from u (u = r means the start node)
        src = route + [start]
        cols = [[D[src[u]][route[i]] for u in range(r + 1)] for i in range(r)]

        def h(mask: int, last: int) -> float:
            # Admissible: every remaining stop is entered exactly once, from the
            # current stop or another remaining stop.
            total = 0
            for i in range(r):
                if mask >> i & 1:
                    continue
                row = cols[i]
                best = row[last]
                for u in range(r):
                    if u != i and not (mask >> u & 1) and row[u] < best:
                        best = row[u]
                total += best
            return total

        ub = self.route_cost(k, route) - 1e-9
        start_state = (0, r)
        best_g = {start_state: 0}
        parent: Dict[Tuple[int, int], Tuple[int, int]] = {}
        heap = [(h(0, r), 0, 0, r)]
        expansions = 0
        goal = None
        while heap:
            f, g, mask, last = heapq.heappop(heap)
            if g > best_g.get((mask, last), INF) or f >= ub:
                continue
            if mask == full:
                goal = (mask, last)
                break
            expansions += 1
            if expansions > ASTAR_MAX_EXPANSIONS:
                return None
            for i in range(r):
                bit = 1 << i
                if mask & bit or (need[i] & mask) != need[i]:
                    continue
                nm = mask | bit
                ng = g + cols[i][last]
                state = (nm, i)
                if ng < best_g.get(state, INF):
                    nf = ng + h(nm, i)
                    if nf < ub:
                        best_g[state] = ng
                        parent[state] = (mask, last)
                        heapq.heappush(heap, (nf, ng, nm, i))
        if goal is None:
            return None
        order: List[int] = []
        state = goal
        while state != start_state:
            order.append(route[state[1]])
            state = parent[state]
        order.reverse()
        # Load/time are path-dependent and not in the A* state: verify.
        if self.simulate(k, order) is None:
            return None
        return order

    def or_opt(self, k: int, route: List[int], deadline: float) -> List[int]:
        best_cost = self.route_cost(k, route)
        improved = True
        while improved and time.monotonic() < deadline:
            improved = False
            for seg_len in (1, 2, 3):
                i = 0
                while i + seg_len <= len(route):
                    seg = route[i:i + seg_len]
                    rest = route[:i] + route[i + seg_len:]
                    for gap in range(len(rest) + 1):
                        if gap == i:
                            continue
                        cand = rest[:gap] + seg + rest[gap:]
                        c = self.route_cost(k, cand)
                        if c < best_cost - 1e-9 and self.simulate(k, cand) is not None:
                            route, best_cost, improved = cand, c, True
                            break
                    i += 1
        return route

    def improve_route(self, k: int, route: List[int], deadline: float) -> List[int]:
        if len(route) <= ASTAR_MAX_STOPS:
            better = self.astar_order(k, route)
            return better if better is not None else route
        return self.or_opt(k, route, deadline)

    # -------------------------------------------------------------- solving
    def _score(self, routes: List[List[int]], assign: List[Optional[int]]) -> float:
        return (sum(self.route_cost(k, rt) for k, rt in enumerate(routes))
                + UNASSIGNED_PENALTY * sum(1 for a in assign if a is None))

    def solve(self, time_budget_ms: int, lns_iterations: Optional[int] = None
              ) -> Tuple[List[List[int]], List[Optional[int]]]:
        deadline = time.monotonic() + max(0, time_budget_ms) / 1000.0
        n = len(self.orders)
        routes = [list(veh.pending) for veh in self.vehicles]
        assign: List[Optional[int]] = [None] * n
        self.recreate(routes, assign, list(range(n)))
        for k in range(len(routes)):
            if len(routes[k]) > len(self.vehicles[k].pending):
                routes[k] = self.improve_route(k, routes[k], deadline)

        best_routes = [list(rt) for rt in routes]
        best_assign = list(assign)
        best_score = self._score(routes, assign)
        if n < 2:
            return best_routes, best_assign

        rng = random.Random(LNS_SEED)
        iterations = lns_iterations if lns_iterations is not None else min(3000, 60 * n)
        cur_routes, cur_assign, cur_score = routes, assign, best_score
        for _ in range(iterations):
            if time.monotonic() > deadline:
                break
            q = max(1, min(n, rng.randint(1, max(2, n // 6) + 1)))
            removed = self._shaw_pick(cur_assign, q, rng)
            routes = [list(rt) for rt in cur_routes]
            assign = list(cur_assign)
            touched: Set[int] = set()
            for oi in removed:
                k = assign[oi]
                if k is None:
                    continue
                o = self.orders[oi]
                routes[k] = [x for x in routes[k] if x != o.pickup and x != o.delivery]
                assign[oi] = None
                touched.add(k)
            pool = sorted(set(removed) | {i for i, a in enumerate(assign) if a is None})
            before = {i: assign[i] for i in pool}
            self.recreate(routes, assign, pool)
            for oi in pool:
                if assign[oi] is not None and assign[oi] != before[oi]:
                    touched.add(assign[oi])
            for k in touched:
                routes[k] = self.improve_route(k, routes[k], deadline)
            score = self._score(routes, assign)
            if score < cur_score - 1e-9 or score <= best_score * 1.005:
                cur_routes, cur_assign, cur_score = routes, assign, score
            if score < best_score - 1e-9:
                best_routes = [list(rt) for rt in routes]
                best_assign = list(assign)
                best_score = score
        return best_routes, best_assign

    def _shaw_pick(self, assign: List[Optional[int]], q: int, rng: random.Random) -> List[int]:
        served = [i for i, a in enumerate(assign) if a is not None]
        if not served:
            return []
        seed = served[rng.randrange(len(served))]
        so = self.orders[seed]
        D = self.D

        def related(i: int) -> float:
            o = self.orders[i]
            return (D[so.pickup][o.pickup] + D[o.pickup][so.pickup]
                    + D[so.delivery][o.delivery] + D[o.delivery][so.delivery])

        ranked = sorted((i for i in served if i != seed), key=related)
        chosen = [seed]
        while len(chosen) < q and ranked:
            idx = int(len(ranked) * rng.random() ** 4)
            chosen.append(ranked.pop(idx))
        return chosen


def brute_force_order(solver: PdpHeuristic, k: int, route: List[int]) -> Optional[List[int]]:
    """Exhaustive reference for tests: best feasible permutation by distance."""
    from itertools import permutations

    best = None
    for perm in permutations(route):
        perm = list(perm)
        if solver.simulate(k, perm) is None:
            continue
        c = solver.route_cost(k, perm)
        if best is None or c < best[0]:
            best = (c, perm)
    return None if best is None else best[1]
