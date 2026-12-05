"""Thử nghiệm loại bỏ (ablation) cho bộ giải OR-Tools ở cỡ 100 kiện / 20 xe.

Ba cấu hình, cùng một bộ dữ liệu (hạt giống của bộ đo chính) và cùng ma trận haversine:

- ``full``       : đường chạy thật của hệ thống (``_solve_ortools_with_repairs``): lọc xe theo
                   kích thước từng kiện + xếp thùng 3D sau mỗi lần giải, giải lại nếu không vừa;
                   có chiều ký quỹ.
- ``no_3d``      : bỏ cả lọc kích thước lẫn vòng xếp thùng 3D (bộ giải chỉ thấy tổng
                   trọng lượng/thể tích). Ký quỹ giữ nguyên.
- ``no_escrow``  : bỏ chiều ký quỹ (coi mọi tài xế không giới hạn). 3D giữ nguyên.

Bộ dữ liệu gốc không có giá trị khai báo nên ràng buộc ký quỹ không bao giờ có hiệu lực.
Script gắn thêm, theo một hạt giống riêng: một nửa số kiện có giá trị khai báo 1--10 triệu
đồng, mỗi tài xế có số dư ký quỹ khả dụng 5--20 triệu đồng.

Sau mỗi lời giải, kết quả được kiểm lại bằng bộ xếp thùng thật và số dư ký quỹ thật (kể cả
ở cấu hình đã tắt ràng buộc đó), để đếm số chuyến không xếp vừa thùng / vượt ký quỹ.

Chạy trong container ai-routing-service::

    python -m benchmarks.vrp.ablation --runs 5 --warmup 1
"""
from __future__ import annotations

import argparse
import asyncio
import json
import random
import statistics
import time
from contextlib import ExitStack
from typing import Any, Dict, List
from unittest.mock import patch

from app.services.bin_packing_service import BinPackingService
from app.services.vrp_service import VrpService
from benchmarks.vrp.analysis import percentile
from benchmarks.vrp.dataset import build_models, dataset_fingerprint, generate_dataset
from benchmarks.vrp.matrix import HaversineMatrixAdapter, TimingHolder

ESCROW_SEED_OFFSET = 7


def attach_escrow(orders, vehicles, seed: int):
    rng = random.Random(seed + ESCROW_SEED_OFFSET)
    orders = [
        o.model_copy(update={"declaredValue": float(rng.randrange(1, 11) * 1_000_000)})
        if i % 2 == 0 else o
        for i, o in enumerate(orders)
    ]
    vehicles = [
        v.model_copy(update={"escrowCapacity": float(rng.randrange(5, 21) * 1_000_000)})
        for v in vehicles
    ]
    return orders, vehicles


def audit(result, orders, vehicles) -> Dict[str, int]:
    """Kiểm lại lời giải bằng ràng buộc thật, bất kể cấu hình đã tắt gì."""
    order_by_id = {o.orderId: o for o in orders}
    vehicle_by_id = {v.vehicleId: v for v in vehicles}
    packer = BinPackingService()
    unfit_trips = unfit_items = escrow_trips = 0
    for m in result.manifests:
        v = vehicle_by_id[m.vehicleId]
        items = [order_by_id[i] for i in m.orderIds if i in order_by_id]
        unfit = packer.unpackable_orders(items, v) if items else []
        if unfit:
            unfit_trips += 1
            unfit_items += len(unfit)
        demand = sum(VrpService.get_escrow_demand(o) for o in items)
        cap = VrpService.get_escrow_capacity(v)
        if cap is not None and demand > cap:
            escrow_trips += 1
    return {"unfit_trips": unfit_trips, "unfit_items": unfit_items,
            "escrow_over_trips": escrow_trips}


def patches(config: str, stats: Dict[str, int]) -> List[Any]:
    """``stats`` đếm số lần vòng xếp thùng sau giải được gọi và số kiện bị từ chối."""
    original_rejects = VrpService._packing_rejects

    def counting_rejects(self, *a, **k):
        rejected = original_rejects(self, *a, **k)
        stats["checks"] += 1
        stats["rejected_items"] += sum(len(v) for v in rejected.values())
        return rejected

    if config == "size_only":
        # Giữ sàng lọc kích thước từng cặp kiện-xe trước giải, bỏ vòng xếp thùng
        # (Thuật toán 1) sau giải: tách đóng góp của hai bước.
        return [patch.object(VrpService, "_packing_rejects", lambda self, *a, **k: {})]
    if config in ("full", "no_escrow"):
        extra = [patch.object(VrpService, "_packing_rejects", counting_rejects)]
    else:
        extra = []
    if config == "no_3d":
        def always_fits(self, items, vehicle, *a, **k):
            return {"is_feasible": True, "warnings": []}
        return [
            patch.object(BinPackingService, "evaluate_packing", always_fits),
            patch.object(VrpService, "_packing_rejects", lambda self, *a, **k: {}),
        ]
    if config == "no_escrow":
        return extra + [patch.object(VrpService, "get_escrow_capacity", staticmethod(lambda v: None))]
    return extra


async def run_config(config, orders, vehicles, runs, warmup) -> Dict[str, Any]:
    holder = TimingHolder()
    adapter = HaversineMatrixAdapter(holder)
    records = []
    for i in range(warmup + runs):
        service = VrpService()
        stats = {"checks": 0, "rejected_items": 0}
        with ExitStack() as stack:
            stack.enter_context(adapter.patched())
            for p in patches(config, stats):
                stack.enter_context(p)
            t0 = time.perf_counter_ns()
            result = await service._solve_ortools_with_repairs(orders, vehicles)
            total_ms = (time.perf_counter_ns() - t0) / 1e6
        if result is None:
            raise SystemExit(f"{config}: OR-Tools returned no solution")
        if i < warmup:
            continue
        records.append({
            "total_ms": total_ms,
            "distance_km": round(sum(m.totalDistanceKm for m in result.manifests), 2),
            "assigned": len(orders) - len(result.unassignedOrders),
            "trips": result.totalManifests,
            # số lần giải lại = số lần kiểm xếp thùng - 1 (lần kiểm cuối không từ chối)
            "resolves": max(0, stats["checks"] - 1),
            "rejected_items": stats["rejected_items"],
            **audit(result, orders, vehicles),
        })

    def med(key):
        return statistics.median(r[key] for r in records)

    totals = sorted(r["total_ms"] for r in records)
    return {
        "config": config, "runs": runs, "warmup": warmup,
        "distance_km_median": med("distance_km"),
        "distance_km_min": min(r["distance_km"] for r in records),
        "distance_km_max": max(r["distance_km"] for r in records),
        "total_ms_p50": percentile(totals, 50), "total_ms_p95": percentile(totals, 95),
        "assigned_median": med("assigned"), "trips_median": med("trips"),
        "unfit_trips_median": med("unfit_trips"), "unfit_items_median": med("unfit_items"),
        "escrow_over_trips_median": med("escrow_over_trips"),
        "resolves_max": max(r["resolves"] for r in records),
        "rejected_items_max": max(r["rejected_items"] for r in records),
        "per_run": records,
    }


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--orders", type=int, default=100)
    ap.add_argument("--seed", type=int, default=20260909)
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--warmup", type=int, default=1)
    ap.add_argument("--output", default=None)
    args = ap.parse_args()

    dataset = generate_dataset(args.orders, args.seed)
    orders, vehicles = build_models(dataset)
    orders, vehicles = attach_escrow(orders, vehicles, args.seed)

    out = {"orders": args.orders, "vehicles": len(vehicles), "seed": args.seed,
           "dataset_fingerprint": dataset_fingerprint(dataset),
           "escrow_demand_total": sum(VrpService.get_escrow_demand(o) for o in orders),
           "escrow_capacity_total": sum(VrpService.get_escrow_capacity(v) for v in vehicles),
           "results": []}
    for config in ("full", "size_only", "no_3d", "no_escrow"):
        r = await run_config(config, orders, vehicles, args.runs, args.warmup)
        out["results"].append(r)
        print(f"{config:10} dist={r['distance_km_median']:8.2f} "
              f"p95={r['total_ms_p95']/1000:5.2f}s assigned={r['assigned_median']:5} "
              f"trips={r['trips_median']:4} unfit_trips={r['unfit_trips_median']} "
              f"unfit_items={r['unfit_items_median']} escrow_over={r['escrow_over_trips_median']} "
              f"resolves_max={r['resolves_max']} rejected_max={r['rejected_items_max']}")
    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    asyncio.run(main())
