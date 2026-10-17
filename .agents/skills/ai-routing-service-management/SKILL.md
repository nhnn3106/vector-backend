---
name: ai-routing-service-management
description: Local OSRM routing boundaries used by pricing, VRP, and per-stop ETA.
---

# AI Routing Service Management

## Agent advisory solver schedule (2026-10-17)

The OR-Tools route builder returns `etaMin` from the existing Time-dimension solution
for each stop, including waiting. This allows the optional Dispatcher advisory adapter
to check supplied time/shift windows without inventing a schedule. It does not change
the solver, packing behavior, existing estimatedMinutes formula, provenance quality or
fallback policy. A feasible schedule is not a live-traffic promise or dispatch approval.
`test_agent_vrp_schedule.py` uses a real OR-Tools solve with a mocked OSRM matrix and a
network guard; runtime OSRM/business integration remains a separate verification gate.
There is no endpoint/path change, migration or broker event change in this addition.

## Routing providers

- Local OSRM is the primary route and duration source.
- Existing quote/general route endpoints may retain their documented Mapbox fallback.
- `POST /api/v1/routing/route-durations` is the per-stop ETA boundary and intentionally
  never falls back to external Mapbox. It returns HTTP 503 when local OSRM is unavailable
  so Dispatcher can produce an explicitly labeled degraded estimate.
- **Internal-only endpoint**: requires `X-Internal-Api-Key` header. Gateway strips any
  client-supplied header before proxy. Dispatcher must send the internal key when calling.
- Request validation: max 100 locations (99 route legs), coordinates must be finite and
  within longitude `[-180, 180]` and latitude `[-90, 90]`.

## Route-duration contract

Request:

```json
{ "locations": [{ "longitude": 106.68, "latitude": 10.78 }] }
```

The request needs 2–100 valid coordinates. Longitude is bounded to `[-180, 180]` and
latitude to `[-90, 90]`.

Response:

```json
{
  "success": true,
  "data": { "durationsSeconds": [420] },
  "provider": "osrm"
}
```

There must be exactly one duration for every consecutive pair of request coordinates.
The endpoint reads the OSRM route's `legs`; it does not optimize or reorder waypoints.

## Operational rules

- OSRM is not a live-traffic source; never describe these durations as live traffic.
- Keep explicit HTTP timeouts at both the AI Routing and Dispatcher boundaries.
- Do not increase OSRM table limits as part of ETA work. The ETA endpoint uses sequential
  route legs, not an N x N distance matrix.
- Internal API key must be configured via `INTERNAL_API_KEY` environment variable.
- Missing or invalid internal key returns 401/403.

## VRP response provenance v1 — offline implementation (2026-10-12)

OptimizeVrpResponse now has optional provenance. Legacy constructors and serialization
omit it when absent; other legacy fields, null values, plans, metrics, retries and
ordering remain unchanged. Golden payloads and HTTP compatibility tests compare the
legacy body with provenance removed. The endpoint still returns HTTP 500 and the same
detail string on execution errors; traced errors additionally carry bounded provenance.
No auth enforcement was added to optimize-vrp in this component.

The service records a fresh invocation-local ContextVar trace, server UUID and UTC
execution times, SHA-256 of canonical parsed request values, actual final solver
engine/outcome, matrix sources/completeness, returned metric sources, modeled packing
outcome, input completeness and routing-ID accounting. The trace is reset in finally;
concurrent tests verify different matrix paths do not leak between invocations. A
fingerprint binds parsed values, not authentication, source freshness, original field
presence or an Agent snapshot. Request extras containing provenance, verified status,
execution IDs or shipmentUnitId do not become trusted metadata.

Matrix provenance describes the selected result path. Failed earlier solver attempts
are retained as reason codes. OSRM completeness checks solver-relevant cells, excluding
model zero-cost self/end arcs. Missing/unreachable cells, estimated matrix times and
Haversine fallback are distinguished. Returned estimatedMinutes is STILL the original
30 km/h plus handling formula, including on OR-Tools/OSRM results. The algorithm and
reported metric values were not changed to produce VERIFIED.

Quality is FAILED for fatal execution, invalid accounting/metrics or observed final
packing rejection. UNKNOWN covers absent plans, incomplete/ambiguous accounting,
unknown instrumentation/packing or incomplete inputs. Otherwise plans are DEGRADED
because returned duration is estimated. Provenance v1 cannot issue VERIFIED; its
contract rejects that unsupported quality. Physical-unit coverage is always UNKNOWN
because the existing request model has no such identity. COMPLETE coverage means all
routing inputs are accounted for exactly once, including unassigned inputs; it does
not mean all units are assigned or routes are feasible. Missing inputs yield PARTIAL;
duplicates, foreign IDs, overlap, split/reversed/missing stop pairs, inconsistent
vehicles/drivers/sequences and provable pending-stop loss yield INVALID. Ambiguous
pending/new identity overlap stays UNKNOWN. No output is repaired by these checks.

Packing metadata observes existing evaluations/repair outcomes without adding packing
algorithm calls. Repair exhaustion is recorded even when the legacy algorithm returns
the last plan. Input completeness requires explicit positive parcel/box/capacity
values, location and explicit nonnegative initial load; existing default assumptions
remain in the solver and block verification. Metadata contains no raw IDs, coordinates,
addresses, plates, credentials or exception messages. Legacy response/error fields
retain their existing behavior and are outside the provenance privacy projection.

Verification: 33 new focused tests pass. Explicit selected unittest execution totals
71 tests:64 PASS and7 SKIPPED (real OR-Tools total-capacity tests; package unavailable).
The31 existing passing tests cover fallback capacity and packing. No broad discovery,
external provider request, Docker or runtime service was run. New tests guard the
HTTP provider send boundary and assert it was never called. OR-Tools execution paths
and matrix recording are tested with mocked solver/provider seams; real OR-Tools/OSRM
integration remains UNVERIFIED. Python syntax and whitespace checks pass. Six legacy
algorithm methods also pass AST parity against HEAD after excluding instrumentation.
Black/Ruff are unavailable locally; no dependencies were installed.

Before Agent trusts this evidence, separately review internal authentication for
optimize-vrp, trusted input composition, physical-unit identity, routing duration
verification, nonmutating location freshness reads, historical exhaustion provenance,
capacity/packing facts and C1 evidence-envelope binding. This component creates no
Agent consumer or actionable proposal and changes no Dispatcher/business writer,
OSRM client, packing algorithm, reservation or offer lifecycle. RabbitMQ registry:
no-op. B5 remains BLOCKED_REAL_SMOKE / UNVERIFIED; human approval and
BLOCKED_LIVE_INFERENCE remain. No migration, SQL, broker, inference, commit/push.
Stop for review.
