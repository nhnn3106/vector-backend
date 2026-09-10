"""Solution-quality invariant checks and performance statistics.

Invariants are recomputed from scratch off the solver's own response after
*every* run (acceptance criterion #9). If any structural invariant is broken -
capacity overload, pickup-after-delivery, duplicate assignment, or a
pickup/delivery pair split across two vehicles - the run is flagged
``valid = False`` and the enclosing scenario records ``has_invalid_runs``. A run
is never reported as successful just because it produced numbers.

Note: a non-empty ``unassignedOrders`` is NOT a violation. The dataset seeds
deliberately infeasible units (overweight / oversized) that are *expected* to
stay unassigned; assignment rate below 100% is a quality signal, not a bug.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

EPS = 1e-6


# --------------------------------------------------------------------------- #
# Percentiles / statistics
# --------------------------------------------------------------------------- #
def percentile(values: List[float], p: float) -> Optional[float]:
    """Linear-interpolation percentile (numpy 'linear' / R-7 method).

    For ``p=50`` with 10 samples this interpolates between the 5th and 6th
    ordered values. ``None`` for an empty list. The sample count ``n`` is always
    reported alongside so a p95 is never quoted without its support size.
    """
    if not values:
        return None
    s = sorted(values)
    if len(s) == 1:
        return s[0]
    rank = (p / 100.0) * (len(s) - 1)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return s[lo]
    frac = rank - lo
    return s[lo] + (s[hi] - s[lo]) * frac


def summarize(values: List[float]) -> Dict[str, Any]:
    if not values:
        return {"n": 0, "min": None, "max": None, "mean": None,
                "median_p50": None, "p95": None}
    return {
        "n": len(values),
        "min": min(values),
        "max": max(values),
        "mean": sum(values) / len(values),
        "median_p50": percentile(values, 50),
        "p95": percentile(values, 95),
    }


# --------------------------------------------------------------------------- #
# Invariants + quality metrics
# --------------------------------------------------------------------------- #
def check_solution(result, orders, vehicles, service) -> Dict[str, Any]:
    """Validate one ``OptimizeVrpResponse`` and extract quality metrics.

    ``service`` is a ``VrpService`` instance (for the exact production volume
    helpers). ``orders`` / ``vehicles`` are the Pydantic input models.
    """
    order_by_id = {o.orderId: o for o in orders}
    vehicle_by_id = {v.vehicleId: v for v in vehicles}
    total_input = len(orders)

    violations: List[str] = []

    assigned_counts: Dict[str, int] = {}          # orderId -> times seen across manifests
    order_to_vehicles: Dict[str, set] = {}         # orderId -> set of vehicleIds
    capacity_violations = 0
    precedence_violations = 0
    peak_weight_overall = 0.0
    peak_volume_overall = 0.0

    for manifest in result.manifests:
        vehicle = vehicle_by_id.get(manifest.vehicleId)
        if vehicle is None:
            violations.append(f"manifest references unknown vehicle {manifest.vehicleId}")
            continue

        max_w = vehicle.maxWeightKg
        max_v = service.get_vehicle_max_volume(vehicle)
        cur_w = vehicle.currentWeightKg or 0.0
        cur_v = vehicle.currentVolumeCbm or 0.0
        peak_w = cur_w
        peak_v = cur_v

        seen_type: Dict[str, List[str]] = {}
        manifest_cap_violated = False

        for stop in manifest.stops:
            oid = stop.orderId
            order = order_by_id.get(oid)
            order_to_vehicles.setdefault(oid, set()).add(manifest.vehicleId)
            seen_type.setdefault(oid, []).append(stop.type)

            if order is None:
                # Pending-stop style entries are out of scope for the benchmark
                # dataset (no pendingStops seeded), so treat as informational.
                continue

            if stop.type == "PICKUP":
                cur_w += order.weightKg or 0.0
                cur_v += service.get_order_volume(order)
            else:  # DELIVERY
                cur_w -= order.weightKg or 0.0
                cur_v -= service.get_order_volume(order)

            peak_w = max(peak_w, cur_w)
            peak_v = max(peak_v, cur_v)

            if cur_w > max_w + EPS or cur_v > max_v + EPS:
                manifest_cap_violated = True

        peak_weight_overall = max(peak_weight_overall, peak_w)
        peak_volume_overall = max(peak_volume_overall, peak_v)

        if manifest_cap_violated:
            capacity_violations += 1
            violations.append(f"capacity overload on vehicle {manifest.vehicleId}")

        # Precedence + pairing: each assigned order must be exactly PICKUP then DELIVERY.
        for oid, types in seen_type.items():
            if oid not in order_by_id:
                continue
            assigned_counts[oid] = assigned_counts.get(oid, 0) + 1
            if types != ["PICKUP", "DELIVERY"]:
                precedence_violations += 1
                violations.append(
                    f"order {oid} on {manifest.vehicleId} has stop order {types}, "
                    "expected ['PICKUP','DELIVERY']"
                )

    # Duplicate assignment: an order appearing in more than one manifest.
    duplicate_assignments = sum(1 for c in assigned_counts.values() if c > 1)
    if duplicate_assignments:
        violations.append(f"{duplicate_assignments} shipment unit(s) assigned to >1 manifest")

    # Split pair: pickup and delivery landed on different vehicles.
    split_pairs = sum(1 for v in order_to_vehicles.values() if len(v) > 1)
    if split_pairs:
        violations.append(f"{split_pairs} pickup/delivery pair(s) split across vehicles")

    assigned_order_ids = set(assigned_counts.keys())
    unassigned = list(result.unassignedOrders)

    # Cross-check: assigned + unassigned should cover every input exactly once.
    coverage_ok = (assigned_order_ids | set(unassigned)) == set(order_by_id.keys())
    overlap = assigned_order_ids & set(unassigned)
    if not coverage_ok:
        violations.append("assigned+unassigned does not partition the input set")
    if overlap:
        violations.append(f"{len(overlap)} order(s) both assigned and unassigned")

    total_distance = round(sum(m.totalDistanceKm for m in result.manifests), 3)
    total_minutes = round(sum(m.estimatedMinutes for m in result.manifests), 2)
    assigned_n = len(assigned_order_ids)

    quality = {
        "assignedOrders": assigned_n,
        "unassignedOrders": len(unassigned),
        "assignment_rate": round(assigned_n / total_input, 4) if total_input else None,
        "num_manifests": result.totalManifests,
        "total_distance_km": total_distance,
        "total_route_minutes": total_minutes,
        "max_vehicle_peak_weight_kg": round(peak_weight_overall, 3),
        "max_vehicle_peak_volume_cbm": round(peak_volume_overall, 4),
        "capacity_violations": capacity_violations,
        "precedence_violations": precedence_violations,
        "duplicate_assignments": duplicate_assignments,
        "split_pairs": split_pairs,
    }

    return {
        "valid": len(violations) == 0,
        "violations": violations,
        "quality": quality,
    }
