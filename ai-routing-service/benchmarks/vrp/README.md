# VRP-PDP Benchmark (AI Routing Service)

A reproducible benchmark for the **OR-Tools VRP-PDP** solver in
`app/services/vrp_service.py`. It measures **performance** (wall time, split into
matrix-prep vs solver) and **solution quality** (assignment, distance, capacity /
precedence invariants), and compares OR-Tools against the fallback heuristic on
the **same dataset**.

It runs the **real production code paths** — the solver itself is never mocked.
Only the OSRM I/O boundary is replaced (solver-only) or timed (local-integration),
using the same seam as `test_ortools_routing.py`.

---

## 1. Goals

1. Same seed → same dataset → comparable, re-runnable results.
2. Separate **distance-matrix prep time** from **solver time**.
3. Measure both performance and solution quality.
4. Compare OR-Tools vs the fallback heuristic on identical input.
5. Export **JSON + CSV** for the KLTN report.
6. Do **not** change production solver behaviour to make numbers look better.
7. Do **not** call the external Mapbox service.

## 2. Dataset & seed

- Default seed: **`20260909`**. RNG per scenario is `random.Random(seed*1000 + num_orders)`,
  so every scale is independent yet fully reproducible from the one seed.
- Scales: **10 / 50 / 100** shipment units, with **3 / 10 / 20** vehicles.
- Geography: fixed **Ho Chi Minh City bounding box**
  `lat ∈ [10.700, 10.860]`, `lng ∈ [106.600, 106.800]`, with 5 fixed cluster
  centres (≈ D1, Thu Duc, D7, Binh Tan, Go Vap); pickups/deliveries are drawn
  around those centres (Gaussian σ ≈ 0.012° ≈ 1.3 km) so points form real clusters.
- Every shipment unit has a unique `orderId`, a `parentOrderId` (units can share a
  parent order), pickup + delivery coords, weight, volume, and L/W/H (cm).
- Deliberate mix at each scale (position-based, ~%): `infeasible_weight` (heavier
  than any vehicle) + `infeasible_dim` (one side > largest box) ≈ **15%**,
  `near_full` ≈ **25%**, `small` the rest. The infeasible units guarantee a
  non-trivial unassigned set — they are **expected** to stay unassigned and are
  **not** counted as invariant violations.
- **Reproducibility check:** `dataset_fingerprint()` is a SHA-256 over the
  canonical JSON of orders+vehicles. Same seed ⇒ identical fingerprint
  (acceptance criterion #1). The fingerprint is written into every JSON/CSV row.

## 3. The two benchmark modes

| Mode | Matrix source | External deps | What it measures |
|------|---------------|---------------|------------------|
| **solver-only** | deterministic **haversine**, local (production formula) | none (no OSRM, no Mapbox) | OR-Tools in isolation, plus fallback comparison |
| **local-integration** | **real local OSRM** (`vector_osrm`) | local OSRM container | matrix fetch + solver end-to-end |

- Both modes patch the **same boundary**
  `app.services.vrp_service.OsrmService.get_distance_matrix`. Nothing inside
  `_solve_with_ortools` is mocked.
- **OR-Tools is forced, fallback is proven absent:** before timing, a verification
  pass calls the production entrypoint `optimize_routes` with `_solve_with_ortools`
  spied (`wraps`) and `_solve_with_heuristic` patched to raise. It asserts
  `ortools_called and not fallback_called`. Measured OR-Tools runs then call the
  real `_solve_with_ortools` directly, so the fallback path is structurally
  unreachable during measurement. If `ORTOOLS_AVAILABLE` is False the benchmark
  **fails loudly** — it never silently degrades to the heuristic.
- **Fallback is isolated:** fallback runs call the real `_solve_with_heuristic`
  directly; OR-Tools is never invoked on that path.
- **local-integration is honest about OSRM limits.** OSRM `table` is capped at
  `max-table-size = 100` coordinates. The solve needs `2·orders + 2·vehicles`
  nodes (10→26, 50→120, 100→240). Before timing, the runner pre-flights an OSRM
  table of exactly that size; if OSRM refuses (or is unreachable), the scenario is
  marked **`SKIPPED`** with the reason — never a fake pass, and never a silent
  fall-through to the internal haversine fallback. In practice only the
  **10-order** scenario runs local-integration on the stock OSRM; 50/100 are
  SKIPPED.

Solver-only and local-integration numbers are **never mixed** in one statistic.

## 4. Running

Prereqs: OR-Tools (present in the `vector_ai_routing_service` image); for
local-integration, a running `vector_osrm` reachable at `$OSRM_URL`
(`http://osrm:5000` in-cluster).

Inside the service container (source is baked into the image, not mounted, so copy
the benchmark in first):

```bash
# from vector-backend/ai-routing-service on the host
docker exec -u root vector_ai_routing_service rm -rf /app/benchmarks
docker cp benchmarks vector_ai_routing_service:/app/benchmarks
docker exec -u root vector_ai_routing_service sh -c "mkdir -p /tmp/vrpbench && chmod 777 /tmp/vrpbench"
docker exec vector_ai_routing_service sh -c \
  "cd /app && python -m benchmarks.vrp.run_benchmark \
     --orders 10,50,100 --runs 10 --warmup 2 --seed 20260909 \
     --mode both --solver both --output-dir /tmp/vrpbench"
docker cp vector_ai_routing_service:/tmp/vrpbench/. benchmarks/vrp/output/
```

If you have a local Python env with `ortools` installed you can also run it
directly: `python -m benchmarks.vrp.run_benchmark ...` from `ai-routing-service/`.

### CLI options

| Flag | Default | Meaning |
|------|---------|---------|
| `--orders` | `10,50,100` | comma-separated scenario sizes |
| `--runs` | `10` | measured runs per combo (min 10 for stable p50/p95) |
| `--warmup` | `2` | warm-up runs, **excluded** from all statistics |
| `--seed` | `20260909` | dataset seed |
| `--mode` | `solver-only` | `solver-only` \| `local-integration` \| `both` |
| `--solver` | `both` | `ortools` \| `fallback` \| `both` |
| `--output-dir` | `benchmarks/vrp/output` | where JSON+CSV are written |
| `--verbose` | off | print each run |

### How a run is timed

- Warm-up ≥ 2 (not measured), then ≥ 10 measured runs on the **same** dataset.
- High-resolution monotonic clock `time.perf_counter_ns()`.
- Dataset generation is **outside** all timed regions.
- Decomposition: `matrix_duration_ms` = time inside the boundary adapter;
  `total_duration_ms` = full solve call; `solver_duration_ms = total − matrix`.
  For the fallback (no matrix stage) `matrix_ms = 0`.

## 5. Metrics

**Performance** (per combo): input orders, vehicles, warm-up, runs, seed, Python
version, OR-Tools version, `ORTOOLS_AVAILABLE`, mode, solver, and for
matrix/solver/total durations: **n, min, max, mean, median (p50), p95**, plus
**timeout** count (OR-Tools returned no solution within its time limit) and
**error** count.

**Percentile method:** numpy-`linear` (a.k.a. R-7) interpolation between closest
ranks. With `n = 10`, p50 interpolates between the 5th/6th ordered values and p95
between the 9th/10th. `n` is always reported, so a p95 is never quoted without its
support size. Implemented in `analysis.percentile`.

**Solution quality** (per run, then aggregated): `assignedOrders`,
`unassignedOrders`, assignment rate, number of manifests, total distance, total
route minutes, **peak** weight and volume per vehicle, and invariant counters —
capacity violations, pickup-before-delivery violations, duplicate shipment-unit
assignments, and pickup/delivery pairs split across two vehicles.

**Invariant gate (acceptance #9):** after **every** solution, invariants are
recomputed from the solver's own response. Any structural violation flags the run
`valid = False` and the scenario `has_invalid_runs = true`. A run is never counted
as successful just because it produced numbers. (A non-empty `unassignedOrders` is
a quality signal, **not** a violation.)

## 6. Reading the output

- **JSON** (`vrp_benchmark_<UTCstamp>.json`): environment metadata + per-run
  details + aggregate stats + the OR-Tools path-verification result + dataset
  fingerprint per combo.
- **CSV** (`vrp_benchmark_<UTCstamp>.csv`): one row per
  scenario/solver/mode with `p50`/`p95` (total, solver, matrix), assigned,
  unassigned, assignment_rate, manifests, total distance, invariant counters,
  `has_invalid_runs`, timeouts, errors. Easy to load into Excel / a plotter.
- `sample_results/` holds a **curated example** captured from this environment
  (volatile timestamp/hostname/CPU stripped) for the report. It is a *sample*,
  **not** an official baseline. Live runs go to `output/` (git-ignored).

## 7. What changes the numbers

- **CPU / RAM / machine load** — absolute wall times are machine-specific.
- **Docker** — running in a memory-limited container (`mem_limit: 512m`) affects timing.
- **OSRM cache & data** — local-integration matrix time depends on the OSRM graph
  and warm caches; it is **not** real-time traffic.
- **Python / OR-Tools version** — recorded in every output.
- **Solver time limit** — the OR-Tools branch uses a **hardcoded 3 s** search
  limit (`vrp_service.py`, `time_limit.seconds = 3`). The benchmark does **not**
  change it. Consequence: under Guided Local Search the solver runs to that limit
  regardless of size, so **solver wall time is time-limit-bound (~3 s), not a clean
  function of order count** — the meaningful differentiator across sizes is
  **solution quality**, not solve time. This is reported honestly, not hidden.

## 8. Limitations

- The dataset is **synthetic**; it does not represent real order distributions.
- The benchmark does **not** prove non-overlapping 3D box placement — capacity is
  aggregate weight/volume plus the existing dimension-screening heuristic.
- Results on one machine do **not** represent production.
- `p50` / `p95` here are **not** a production SLA.
- Local OSRM is **not** real-time traffic, and on the stock config only serves the
  10-order integration scenario (table-size limit).
