"""Reproducible VRP-PDP benchmark runner for the AI Routing Service.

Runs the REAL production solver code paths - never a mock of the solver itself -
under two clearly separated modes and reports both performance and solution
quality. See ``benchmarks/vrp/README.md`` for the full method.

Usage (inside the ai-routing-service container, where OR-Tools is installed)::

    python -m benchmarks.vrp.run_benchmark \
        --orders 10,50,100 --runs 10 --warmup 2 --seed 20260909 \
        --mode solver-only --output-dir benchmarks/vrp/output

Modes:
  * ``solver-only``       - deterministic local haversine matrix (no OSRM/Mapbox).
                            Runs OR-Tools AND fallback for a same-dataset compare.
  * ``local-integration`` - real local OSRM (``vector_osrm``) for the matrix,
                            then OR-Tools. SKIPPED if OSRM is unreachable.
  * ``both``              - run both of the above.

Solvers: ``ortools``, ``fallback``, ``both`` (default). Under
``local-integration`` only ``ortools`` is meaningful (the heuristic never
consults a distance matrix); the fallback is reported once under solver-only.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import os
import platform
import socket
import sys
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from unittest.mock import patch

from benchmarks.vrp.analysis import check_solution, percentile, summarize
from benchmarks.vrp.dataset import build_models, dataset_fingerprint, generate_dataset
from benchmarks.vrp.matrix import (
    HaversineMatrixAdapter,
    LocalOsrmMatrixAdapter,
    TimingHolder,
)

# The production OR-Tools branch hardcodes this search time limit
# (ai-routing-service/app/services/vrp_service.py, `time_limit.seconds = 3`).
# The benchmark does NOT change it; this constant only documents it in output.
# If that source line changes, update this value to keep metadata honest.
ORTOOLS_TIME_LIMIT_SECONDS = 3


def get_env_metadata() -> Dict[str, Any]:
    import app.services.vrp_service as vrp_module

    ortools_version = None
    try:
        import ortools

        ortools_version = ortools.__version__
    except Exception:
        ortools_version = None

    return {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "hostname": socket.gethostname(),
        "platform": platform.platform(),
        "processor": platform.processor(),
        "cpu_count": os.cpu_count(),
        "python_version": sys.version.split()[0],
        "ortools_version": ortools_version,
        "ortools_available": bool(vrp_module.ORTOOLS_AVAILABLE),
        "ortools_time_limit_seconds": ORTOOLS_TIME_LIMIT_SECONDS,
        "osrm_url": os.getenv("OSRM_URL", "http://localhost:5000"),
    }


def _new_service():
    from app.services.vrp_service import VrpService

    return VrpService()


async def _verify_ortools_path(service, orders, vehicles, adapter) -> Dict[str, Any]:
    """Prove the production entrypoint routes to OR-Tools, never the fallback.

    Uses the same seam as ``test_ortools_routing.py``: spy (``wraps``) the real
    ``_solve_with_ortools`` and make ``_solve_with_heuristic`` raise if touched.
    """
    from app.models.vrp_schemas import OptimizeVrpRequest

    with adapter.patched():
        with patch.object(
            service, "_solve_with_heuristic",
            side_effect=AssertionError("fallback must not run during OR-Tools benchmark"),
        ) as fallback_spy:
            with patch.object(
                service, "_solve_with_ortools", wraps=service._solve_with_ortools,
            ) as ortools_spy:
                result = await service.optimize_routes(
                    OptimizeVrpRequest(orders=orders, vehicles=vehicles)
                )
    return {
        "ortools_called": ortools_spy.await_count == 1,
        "fallback_called": fallback_spy.called,
        "produced_manifests": result.totalManifests,
    }


async def _measure_ortools(service, orders, vehicles, adapter, holder) -> Dict[str, Any]:
    """One measured OR-Tools run. Calls the REAL ``_solve_with_ortools`` directly
    so the fallback path is structurally unreachable during measurement."""
    holder.reset()
    with adapter.patched():
        t0 = time.perf_counter_ns()
        result = await service._solve_with_ortools(orders, vehicles)
        total_ns = time.perf_counter_ns() - t0

    matrix_ns = holder.matrix_ns
    solver_ns = max(0, total_ns - matrix_ns)
    if result is None:
        return {
            "total_ms": total_ns / 1e6, "matrix_ms": matrix_ns / 1e6,
            "solver_ms": solver_ns / 1e6, "timeout": True, "error": None,
            "valid": False, "violations": ["OR-Tools returned no feasible solution"],
            "quality": None,
        }
    check = check_solution(result, orders, vehicles, service)
    return {
        "total_ms": total_ns / 1e6, "matrix_ms": matrix_ns / 1e6,
        "solver_ms": solver_ns / 1e6, "timeout": False, "error": None,
        "valid": check["valid"], "violations": check["violations"],
        "quality": check["quality"],
    }


def _measure_fallback(service, orders, vehicles) -> Dict[str, Any]:
    """One measured fallback run. Calls the REAL ``_solve_with_heuristic``
    directly - OR-Tools is never imported or invoked on this path. The heuristic
    computes distances inline (no matrix stage), so ``matrix_ms`` is 0."""
    t0 = time.perf_counter_ns()
    result = service._solve_with_heuristic(orders, vehicles)
    total_ns = time.perf_counter_ns() - t0
    check = check_solution(result, orders, vehicles, service)
    return {
        "total_ms": total_ns / 1e6, "matrix_ms": 0.0,
        "solver_ms": total_ns / 1e6, "timeout": False, "error": None,
        "valid": check["valid"], "violations": check["violations"],
        "quality": check["quality"],
    }


def _aggregate(runs: List[Dict[str, Any]]) -> Dict[str, Any]:
    ok = [r for r in runs if r["error"] is None]
    totals = [r["total_ms"] for r in ok]
    solvers = [r["solver_ms"] for r in ok]
    matrices = [r["matrix_ms"] for r in ok]

    # Quality can vary run-to-run (OR-Tools GLS is stochastic under a time limit),
    # so report medians plus the full spread of the headline quality fields.
    q_runs = [r["quality"] for r in ok if r["quality"] is not None]

    def q_list(key: str) -> List[float]:
        return [q[key] for q in q_runs]

    quality_summary: Dict[str, Any] = {}
    if q_runs:
        for key in ("assignedOrders", "unassignedOrders", "num_manifests",
                    "total_distance_km", "total_route_minutes", "assignment_rate",
                    "max_vehicle_peak_weight_kg", "max_vehicle_peak_volume_cbm"):
            vals = q_list(key)
            quality_summary[key] = {
                "median": percentile(vals, 50), "min": min(vals), "max": max(vals),
            }
        # Invariant-violation counters: report the worst (max) observed.
        for key in ("capacity_violations", "precedence_violations",
                    "duplicate_assignments", "split_pairs"):
            quality_summary[key + "_max"] = max(q_list(key))

    return {
        "total_ms": summarize(totals),
        "solver_ms": summarize(solvers),
        "matrix_ms": summarize(matrices),
        "timeouts": sum(1 for r in runs if r.get("timeout")),
        "errors": sum(1 for r in runs if r["error"] is not None),
        "has_invalid_runs": any(not r["valid"] for r in ok),
        "invalid_run_count": sum(1 for r in ok if not r["valid"]),
        "quality": quality_summary,
    }


async def run_combo(size: int, seed: int, warmup: int, runs: int,
                    mode: str, solver: str, verbose: bool) -> Optional[Dict[str, Any]]:
    """Run one (scenario, mode, solver) combination end to end."""
    dataset = generate_dataset(size, seed)
    fingerprint = dataset_fingerprint(dataset)
    orders, vehicles = build_models(dataset)
    service = _new_service()
    holder = TimingHolder()

    label = f"orders={size} mode={mode} solver={solver}"

    verification: Optional[Dict[str, Any]] = None
    run_records: List[Dict[str, Any]] = []

    if solver == "ortools":
        import app.services.vrp_service as vrp_module

        if not vrp_module.ORTOOLS_AVAILABLE:
            raise SystemExit(
                "OR-Tools benchmark requested but ORTOOLS_AVAILABLE is False. "
                "Run inside the ai-routing-service container. Refusing to run a "
                "silent fallback."
            )

        adapter = (HaversineMatrixAdapter(holder) if mode == "solver-only"
                   else LocalOsrmMatrixAdapter(holder))

        if mode == "local-integration":
            # Probe OSRM with the SAME node count the solve will request
            # (2*orders pickups+deliveries + 2*vehicles starts+ends). This
            # catches both an unreachable OSRM and an over-limit table request
            # (OSRM max-table-size), so 50/100 are honestly SKIPPED instead of
            # silently degrading to the solver's internal haversine fallback.
            node_count = 2 * size + 2 * dataset.meta["num_vehicles"]
            try:
                await adapter(_probe_coords(node_count))
            except Exception as exc:  # noqa: BLE001
                return {
                    "scenario": size, "mode": mode, "solver": solver,
                    "status": "SKIPPED",
                    "reason": (f"local OSRM cannot serve a {node_count}-node table "
                               f"(orders={size}, vehicles={dataset.meta['num_vehicles']}): "
                               f"{str(exc)[:160]}"),
                    "dataset_fingerprint": fingerprint,
                }

        verification = await _verify_ortools_path(service, orders, vehicles, adapter)
        if not (verification["ortools_called"] and not verification["fallback_called"]):
            raise SystemExit(f"[{label}] OR-Tools path verification FAILED: {verification}")

        for w in range(warmup):
            await _measure_ortools(service, orders, vehicles, adapter, holder)
        for r in range(runs):
            rec = await _measure_ortools(service, orders, vehicles, adapter, holder)
            run_records.append(rec)
            if verbose:
                print(f"  [{label}] run {r+1}/{runs} "
                      f"total={rec['total_ms']:.1f}ms solver={rec['solver_ms']:.1f}ms "
                      f"matrix={rec['matrix_ms']:.2f}ms valid={rec['valid']}")

    elif solver == "fallback":
        # Matrix-independent; only meaningful once (tagged solver-only).
        for w in range(warmup):
            _measure_fallback(service, orders, vehicles)
        for r in range(runs):
            rec = _measure_fallback(service, orders, vehicles)
            run_records.append(rec)
            if verbose:
                print(f"  [{label}] run {r+1}/{runs} total={rec['total_ms']:.2f}ms "
                      f"valid={rec['valid']}")
    else:
        raise ValueError(f"unknown solver {solver}")

    agg = _aggregate(run_records)
    return {
        "scenario": size,
        "num_vehicles": dataset.meta["num_vehicles"],
        "mode": mode,
        "solver": solver,
        "status": "OK",
        "seed": seed,
        "warmup": warmup,
        "runs": runs,
        "dataset_fingerprint": fingerprint,
        "dataset_class_counts": dataset.meta["class_counts"],
        "ortools_path_verification": verification,
        "aggregate": agg,
        "run_details": run_records,
    }


def _probe_coords(n: int = 2):
    # ``n`` points inside the HCMC bbox, (lon, lat) order for OSRM. Used to
    # pre-flight the real OSRM table request at the exact size the solve needs.
    from benchmarks.vrp.dataset import HCMC_BBOX

    lat_min, lat_max, lng_min, lng_max = HCMC_BBOX
    coords = []
    for i in range(max(2, n)):
        frac = i / max(1, n - 1)
        coords.append((round(lng_min + (lng_max - lng_min) * frac, 6),
                       round(lat_min + (lat_max - lat_min) * frac, 6)))
    return coords


def _plan(mode_arg: str, solver_arg: str):
    """Return the list of (mode, solver) combos to execute."""
    modes = ["solver-only", "local-integration"] if mode_arg == "both" else [mode_arg]
    combos = []
    for mode in modes:
        if mode == "solver-only":
            if solver_arg in ("ortools", "both"):
                combos.append((mode, "ortools"))
            if solver_arg in ("fallback", "both"):
                combos.append((mode, "fallback"))
        else:  # local-integration: OR-Tools only (heuristic has no matrix stage)
            if solver_arg in ("ortools", "both"):
                combos.append((mode, "ortools"))
    return combos


def _write_outputs(payload: Dict[str, Any], output_dir: str) -> Dict[str, str]:
    os.makedirs(output_dir, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    json_path = os.path.join(output_dir, f"vrp_benchmark_{stamp}.json")
    csv_path = os.path.join(output_dir, f"vrp_benchmark_{stamp}.csv")

    with open(json_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, ensure_ascii=False)

    fieldnames = [
        "num_orders", "num_vehicles", "mode", "solver", "status", "runs", "warmup",
        "seed", "dataset_fingerprint",
        "total_p50_ms", "total_p95_ms", "solver_p50_ms", "solver_p95_ms",
        "matrix_p50_ms", "matrix_p95_ms",
        "assigned", "unassigned", "assignment_rate", "num_manifests",
        "total_distance_km", "total_route_minutes",
        "capacity_violations", "precedence_violations", "duplicate_assignments",
        "split_pairs", "has_invalid_runs", "timeouts", "errors",
    ]
    with open(csv_path, "w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for res in payload["results"]:
            if res.get("status") != "OK":
                writer.writerow({
                    "num_orders": res["scenario"], "mode": res["mode"],
                    "solver": res["solver"], "status": res.get("status"),
                    "seed": payload["config"]["seed"],
                    "dataset_fingerprint": res.get("dataset_fingerprint", ""),
                })
                continue
            agg = res["aggregate"]
            q = agg["quality"]

            def qv(key: str, stat: str = "median"):
                return q.get(key, {}).get(stat) if isinstance(q.get(key), dict) else None

            writer.writerow({
                "num_orders": res["scenario"],
                "num_vehicles": res["num_vehicles"],
                "mode": res["mode"],
                "solver": res["solver"],
                "status": res["status"],
                "runs": res["runs"],
                "warmup": res["warmup"],
                "seed": res["seed"],
                "dataset_fingerprint": res["dataset_fingerprint"][:16],
                "total_p50_ms": _round(agg["total_ms"]["median_p50"]),
                "total_p95_ms": _round(agg["total_ms"]["p95"]),
                "solver_p50_ms": _round(agg["solver_ms"]["median_p50"]),
                "solver_p95_ms": _round(agg["solver_ms"]["p95"]),
                "matrix_p50_ms": _round(agg["matrix_ms"]["median_p50"]),
                "matrix_p95_ms": _round(agg["matrix_ms"]["p95"]),
                "assigned": qv("assignedOrders"),
                "unassigned": qv("unassignedOrders"),
                "assignment_rate": qv("assignment_rate"),
                "num_manifests": qv("num_manifests"),
                "total_distance_km": qv("total_distance_km"),
                "total_route_minutes": qv("total_route_minutes"),
                "capacity_violations": q.get("capacity_violations_max"),
                "precedence_violations": q.get("precedence_violations_max"),
                "duplicate_assignments": q.get("duplicate_assignments_max"),
                "split_pairs": q.get("split_pairs_max"),
                "has_invalid_runs": agg["has_invalid_runs"],
                "timeouts": agg["timeouts"],
                "errors": agg["errors"],
            })
    return {"json": json_path, "csv": csv_path}


def _round(value: Optional[float], ndigits: int = 3):
    return round(value, ndigits) if isinstance(value, (int, float)) else value


async def _amain(args) -> None:
    sizes = [int(s) for s in args.orders.split(",") if s.strip()]
    combos = _plan(args.mode, args.solver)
    env = get_env_metadata()

    print(f"VRP benchmark | python={env['python_version']} "
          f"ortools={env['ortools_version']} available={env['ortools_available']} "
          f"time_limit={env['ortools_time_limit_seconds']}s")
    print(f"scenarios={sizes} combos={combos} runs={args.runs} warmup={args.warmup} "
          f"seed={args.seed}")

    results: List[Dict[str, Any]] = []
    for size in sizes:
        for mode, solver in combos:
            print(f"-> orders={size} mode={mode} solver={solver}")
            res = await run_combo(size, args.seed, args.warmup, args.runs,
                                  mode, solver, args.verbose)
            if res is not None:
                results.append(res)
                if res.get("status") == "SKIPPED":
                    print(f"   SKIPPED: {res['reason']}")

    payload = {
        "config": {
            "orders": sizes, "runs": args.runs, "warmup": args.warmup,
            "seed": args.seed, "mode": args.mode, "solver": args.solver,
        },
        "environment": env,
        "results": results,
    }
    paths = _write_outputs(payload, args.output_dir)
    print(f"\nJSON: {paths['json']}\nCSV : {paths['csv']}")
    _print_table(results)


def _print_table(results: List[Dict[str, Any]]) -> None:
    print("\n=== SUMMARY ===")
    header = (f"{'orders':>6} {'mode':<17} {'solver':<8} {'status':<7} "
              f"{'solver_p50':>10} {'solver_p95':>10} {'assigned':>8} "
              f"{'unassign':>8} {'manif':>5} {'dist_km':>9} {'valid':>6}")
    print(header)
    for r in results:
        if r.get("status") != "OK":
            print(f"{r['scenario']:>6} {r['mode']:<17} {r['solver']:<8} "
                  f"{r.get('status',''):<7} {'-':>10} {'-':>10} {'-':>8} {'-':>8} "
                  f"{'-':>5} {'-':>9} {'-':>6}")
            continue
        agg = r["aggregate"]
        q = agg["quality"]

        def qm(key):
            return q.get(key, {}).get("median") if isinstance(q.get(key), dict) else None

        valid = "yes" if not agg["has_invalid_runs"] else "NO"
        print(f"{r['scenario']:>6} {r['mode']:<17} {r['solver']:<8} "
              f"{r['status']:<7} {_round(agg['solver_ms']['median_p50']):>10} "
              f"{_round(agg['solver_ms']['p95']):>10} {qm('assignedOrders'):>8} "
              f"{qm('unassignedOrders'):>8} {qm('num_manifests'):>5} "
              f"{qm('total_distance_km'):>9} {valid:>6}")


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Reproducible VRP-PDP benchmark")
    p.add_argument("--orders", default="10,50,100",
                   help="comma-separated scenario sizes")
    p.add_argument("--runs", type=int, default=10, help="measured runs per combo")
    p.add_argument("--warmup", type=int, default=2, help="warm-up runs (not measured)")
    p.add_argument("--seed", type=int, default=20260909, help="dataset seed")
    p.add_argument("--mode", default="solver-only",
                   choices=["solver-only", "local-integration", "both"])
    p.add_argument("--solver", default="both",
                   choices=["ortools", "fallback", "both"])
    p.add_argument("--output-dir", default="benchmarks/vrp/output")
    p.add_argument("--verbose", action="store_true")
    return p.parse_args(argv)


def main(argv=None) -> None:
    args = parse_args(argv)
    asyncio.run(_amain(args))


if __name__ == "__main__":
    main()
