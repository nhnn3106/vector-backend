"""Unit tests for the fallback PDP heuristic (regret insertion + LNS + A*).

Run from ai-routing-service: py -3.12 -m unittest test_pdp_heuristic -v
"""

import random
import unittest

from app.services.pdp_heuristic import (
    PdpHeuristic,
    PdpOrder,
    PdpVehicle,
    brute_force_order,
)


def euclid_problem(n_orders, n_vehicles, seed, cap=10_000, pending=0):
    rng = random.Random(seed)
    n_nodes = 2 * n_orders + pending + n_vehicles
    pts = [(rng.uniform(0, 10_000), rng.uniform(0, 10_000)) for _ in range(n_nodes)]
    dist = [[int(((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5) for b in pts] for a in pts]
    travel = [[d / 500.0 + 5 for d in row] for row in dist]
    weight = [0] * n_nodes
    for i in range(n_orders):
        w = rng.randint(1, 5)
        weight[i], weight[n_orders + i] = w, -w
    orders = [PdpOrder(i, n_orders + i) for i in range(n_orders)]
    pend = list(range(2 * n_orders, 2 * n_orders + pending))
    vehicles = [PdpVehicle(start=2 * n_orders + pending + k, weight_cap=cap, volume_cap=10**9,
                           pending=pend if k == 0 else [])
                for k in range(n_vehicles)]
    allowed = [set(range(n_vehicles)) for _ in orders]
    return PdpHeuristic(dist, travel, weight, [0] * n_nodes, [0] * n_nodes,
                        [None] * n_nodes, orders, vehicles, allowed)


def precedence_ok(solver, route):
    pos = {n: i for i, n in enumerate(route)}
    for o in solver.orders:
        if (o.pickup in pos) != (o.delivery in pos):
            return False
        if o.pickup in pos and pos[o.pickup] > pos[o.delivery]:
            return False
    return True


class AStarTests(unittest.TestCase):
    def test_astar_matches_brute_force(self):
        for seed in range(25):
            n = 2 + seed % 3  # 4..8 stops
            solver = euclid_problem(n, 1, seed, cap=6 + seed % 5)
            route = [i for o in solver.orders for i in (o.pickup, o.delivery)]
            if solver.simulate(0, route) is None:
                continue
            ref = brute_force_order(solver, 0, route)
            got = solver.astar_order(0, route) or route
            with self.subTest(seed=seed):
                self.assertTrue(precedence_ok(solver, got))
                self.assertIsNotNone(solver.simulate(0, got))
                self.assertEqual(solver.route_cost(0, got), solver.route_cost(0, ref))

    def test_astar_keeps_pending_order(self):
        solver = euclid_problem(2, 1, 7, pending=3)
        pend = solver.vehicles[0].pending
        route = pend + [0, 2, 1, 3]
        got = solver.astar_order(0, route) or route
        self.assertEqual([x for x in got if x in pend], pend)


class SolveTests(unittest.TestCase):
    def test_solution_is_feasible_and_beats_nearest_neighbour(self):
        solver = euclid_problem(40, 6, 3, cap=30)
        routes, assign = solver.solve(3000)
        self.assertTrue(all(a is not None for a in assign))
        seen = sorted(n for r in routes for n in r)
        self.assertEqual(seen, list(range(80)))
        for k, r in enumerate(routes):
            self.assertTrue(precedence_ok(solver, r))
            self.assertIsNotNone(solver.simulate(k, r))
        total = sum(solver.route_cost(k, r) for k, r in enumerate(routes))

        # Old fallback: fill vehicles in list order, pickups then deliveries by NN.
        nn_total, todo = 0, list(range(40))
        for k, veh in enumerate(solver.vehicles):
            load, mine = 0, []
            for i in list(todo):
                if load + solver.w[i] <= veh.weight_cap:
                    load += solver.w[i]
                    mine.append(i)
                    todo.remove(i)
            last = veh.start
            for stops in ([solver.orders[i].pickup for i in mine],
                          [solver.orders[i].delivery for i in mine]):
                while stops:
                    nxt = min(stops, key=lambda s: solver.D[last][s])
                    nn_total += solver.D[last][nxt]
                    last = nxt
                    stops.remove(nxt)
        self.assertLess(total, nn_total * 0.8)

    def test_deterministic(self):
        a = euclid_problem(15, 3, 11).solve(5000)
        b = euclid_problem(15, 3, 11).solve(5000)
        self.assertEqual(a, b)

    def test_unservable_order_left_unassigned(self):
        solver = euclid_problem(3, 1, 5)
        solver.allowed[1] = set()
        _, assign = solver.solve(1000)
        self.assertIsNone(assign[1])
        self.assertIsNotNone(assign[0])


if __name__ == "__main__":
    unittest.main()
