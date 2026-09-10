"""Deterministic, reproducible VRP-PDP dataset generator.

Every scenario is generated from a single integer seed with ``random.Random``.
Re-running with the same ``seed`` and ``num_orders`` yields byte-for-byte
identical JSON (verified by :func:`dataset_fingerprint`). No external service,
network, or wall-clock is consulted here, so dataset generation time is never
counted against solver or matrix timings.

Geography: a fixed bounding box over Ho Chi Minh City (see ``HCMC_BBOX``) with a
handful of fixed cluster centres. Pickups and deliveries are drawn around those
centres so the points form several realistic clusters rather than a uniform
smear. See README for the exact box and rationale.

Each *shipment unit* carries its own ``orderId`` (the unit key the VRP schema
routes on) plus a ``parentOrderId`` (several units may belong to one customer
order). A deliberate mix is produced at every scale:

* ``small``            - light, easily-packed units.
* ``near_full``        - heavy/bulky units that meaningfully consume capacity.
* ``infeasible_weight``- heavier than any single vehicle can ever carry.
* ``infeasible_dim``   - one side longer than any vehicle box -> never packs.

The infeasible units guarantee a non-trivial ``unassignedOrders`` set: they are
*expected* to stay unassigned and are NOT treated as invariant violations by the
analysis layer.
"""

from __future__ import annotations

import hashlib
import json
import random
from dataclasses import dataclass, field
from typing import Any, Dict, List, Tuple

# --- Fixed Ho Chi Minh City bounding box (lat_min, lat_max, lng_min, lng_max) ---
HCMC_BBOX: Tuple[float, float, float, float] = (10.700, 10.860, 106.600, 106.800)

# Fixed cluster centres inside the bbox (roughly: D1, Thu Duc, D7, Binh Tan, Go Vap).
CLUSTER_CENTRES: List[Tuple[float, float]] = [
    (10.7769, 106.7009),
    (10.8231, 106.7550),
    (10.7340, 106.7215),
    (10.7650, 106.6300),
    (10.8386, 106.6656),
]
CLUSTER_SIGMA_DEG = 0.012  # ~1.3 km spread around a centre.

# Fleet vehicle templates (heterogeneous but deterministic).
VEHICLE_TEMPLATES: List[Dict[str, Any]] = [
    {"maxWeightKg": 1000.0, "box": (3.0, 1.8, 1.8)},
    {"maxWeightKg": 1200.0, "box": (4.0, 2.0, 2.0)},
    {"maxWeightKg": 800.0, "box": (2.5, 1.6, 1.6)},
]


@dataclass
class Dataset:
    num_orders: int
    seed: int
    orders: List[Dict[str, Any]]
    vehicles: List[Dict[str, Any]]
    meta: Dict[str, Any] = field(default_factory=dict)

    def to_json_obj(self) -> Dict[str, Any]:
        return {
            "num_orders": self.num_orders,
            "seed": self.seed,
            "meta": self.meta,
            "orders": self.orders,
            "vehicles": self.vehicles,
        }


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _point_near(rng: random.Random, centre: Tuple[float, float]) -> Dict[str, float]:
    lat_min, lat_max, lng_min, lng_max = HCMC_BBOX
    lat = _clamp(centre[0] + rng.gauss(0.0, CLUSTER_SIGMA_DEG), lat_min, lat_max)
    lng = _clamp(centre[1] + rng.gauss(0.0, CLUSTER_SIGMA_DEG), lng_min, lng_max)
    # 6-decimal rounding keeps the JSON stable and matches OSRM coord precision.
    return {"lat": round(lat, 6), "lng": round(lng, 6)}


def _vehicle_count(num_orders: int) -> int:
    return {10: 3, 50: 10, 100: 20}.get(num_orders, max(1, num_orders // 5))


def _class_for_index(i: int, num_orders: int) -> str:
    """Deterministic, position-based class assignment (no randomness needed).

    ~15% infeasible (split between overweight and oversized), ~25% near-full,
    the rest small. Using the index keeps the mix identical across runs and
    trivially reproducible.
    """
    n_infeasible = max(2, round(num_orders * 0.15))
    n_near_full = max(1, round(num_orders * 0.25))
    if i < n_infeasible:
        return "infeasible_weight" if i % 2 == 0 else "infeasible_dim"
    if i < n_infeasible + n_near_full:
        return "near_full"
    return "small"


def _make_order(rng: random.Random, i: int, num_orders: int) -> Dict[str, Any]:
    unit_class = _class_for_index(i, num_orders)

    pickup_centre = CLUSTER_CENTRES[rng.randrange(len(CLUSTER_CENTRES))]
    delivery_centre = CLUSTER_CENTRES[rng.randrange(len(CLUSTER_CENTRES))]
    pickup = _point_near(rng, pickup_centre)
    delivery = _point_near(rng, delivery_centre)

    if unit_class == "infeasible_weight":
        weight = round(rng.uniform(1600.0, 2400.0), 1)  # > any vehicle maxWeightKg
        dims = (rng.randrange(30, 60), rng.randrange(30, 60), rng.randrange(30, 60))
    elif unit_class == "infeasible_dim":
        weight = round(rng.uniform(20.0, 80.0), 1)
        # One side longer than the largest vehicle box side (4.0 m) -> 420-480 cm.
        long_side = rng.randrange(420, 480)
        dims = (long_side, rng.randrange(20, 40), rng.randrange(20, 40))
    elif unit_class == "near_full":
        weight = round(rng.uniform(300.0, 650.0), 1)
        dims = (rng.randrange(90, 160), rng.randrange(80, 140), rng.randrange(80, 140))
    else:  # small
        weight = round(rng.uniform(5.0, 60.0), 1)
        dims = (rng.randrange(30, 80), rng.randrange(25, 70), rng.randrange(25, 70))

    length_cm, width_cm, height_cm = (float(d) for d in dims)
    volume_cbm = round(length_cm * width_cm * height_cm / 1_000_000.0, 4)

    # Group units under parent orders: a new parent roughly every 1-3 units.
    parent_index = i // 2  # deterministic: two units may share a parent.
    parent_order_id = f"ORD-{num_orders}-{parent_index:04d}"
    unit_id = f"SU-{num_orders}-{i:04d}"

    order: Dict[str, Any] = {
        "orderId": unit_id,
        "orderCode": parent_order_id,
        "parentOrderId": parent_order_id,
        "weightKg": weight,
        "volumeCbm": volume_cbm,
        "lengthCm": length_cm,
        "widthCm": width_cm,
        "heightCm": height_cm,
        "pickup": {**pickup, "address": f"Pickup {unit_id}"},
        "delivery": {**delivery, "address": f"Delivery {unit_id}"},
        "_class": unit_class,
    }
    return order


def _make_vehicle(i: int, num_orders: int) -> Dict[str, Any]:
    tpl = VEHICLE_TEMPLATES[i % len(VEHICLE_TEMPLATES)]
    box_l, box_w, box_h = tpl["box"]
    # Depot-ish start: first cluster centre, deterministic.
    start = CLUSTER_CENTRES[i % len(CLUSTER_CENTRES)]
    return {
        "vehicleId": f"VEH-{num_orders}-{i:03d}",
        "driverId": f"DRV-{num_orders}-{i:03d}",
        "plateNumber": f"51H-{num_orders}{i:03d}",
        "maxWeightKg": tpl["maxWeightKg"],
        "maxVolumeCbm": round(box_l * box_w * box_h, 3),
        "boxLengthM": box_l,
        "boxWidthM": box_w,
        "boxHeightM": box_h,
        "currentLocation": {"lat": round(start[0], 6), "lng": round(start[1], 6),
                            "address": "Depot"},
        "currentWeightKg": 0.0,
        "currentVolumeCbm": 0.0,
    }


def generate_dataset(num_orders: int, seed: int) -> Dataset:
    """Generate a deterministic dataset for ``num_orders`` shipment units.

    The RNG is seeded with ``seed * 1000 + num_orders`` so each scale is
    independent yet fully reproducible from the single top-level ``seed``.
    """
    rng = random.Random(seed * 1000 + num_orders)

    orders = [_make_order(rng, i, num_orders) for i in range(num_orders)]

    # Guard: no duplicate shipment-unit IDs.
    ids = [o["orderId"] for o in orders]
    if len(ids) != len(set(ids)):
        raise RuntimeError("Generated dataset contains duplicate shipment unit IDs")

    n_vehicles = _vehicle_count(num_orders)
    vehicles = [_make_vehicle(i, num_orders) for i in range(n_vehicles)]

    class_counts: Dict[str, int] = {}
    for o in orders:
        class_counts[o["_class"]] = class_counts.get(o["_class"], 0) + 1

    meta = {
        "bbox_hcmc": {"lat_min": HCMC_BBOX[0], "lat_max": HCMC_BBOX[1],
                      "lng_min": HCMC_BBOX[2], "lng_max": HCMC_BBOX[3]},
        "cluster_centres": CLUSTER_CENTRES,
        "num_vehicles": n_vehicles,
        "class_counts": class_counts,
        "rng_seed_effective": seed * 1000 + num_orders,
    }
    return Dataset(num_orders=num_orders, seed=seed, orders=orders,
                   vehicles=vehicles, meta=meta)


def dataset_fingerprint(dataset: Dataset) -> str:
    """Stable SHA-256 over the canonical JSON of orders+vehicles.

    Two datasets with the same fingerprint are byte-for-byte identical, which is
    how the benchmark proves reproducibility (acceptance criterion #1).
    """
    canonical = json.dumps(
        {"orders": dataset.orders, "vehicles": dataset.vehicles},
        sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build_models(dataset: Dataset):
    """Convert the plain dataset into production Pydantic models.

    Imported lazily so the module is importable without the service package on
    the path (e.g. when only fingerprinting datasets). The ``_class`` and
    ``parentOrderId`` helper fields are dropped - they are not part of the VRP
    schema and Pydantic would ignore them anyway.
    """
    from app.models.vrp_schemas import OrderDispatchInput, VehicleDispatchInput

    orders = []
    for o in dataset.orders:
        payload = {k: v for k, v in o.items() if k not in ("_class", "parentOrderId")}
        orders.append(OrderDispatchInput(**payload))
    vehicles = [VehicleDispatchInput(**v) for v in dataset.vehicles]
    return orders, vehicles
