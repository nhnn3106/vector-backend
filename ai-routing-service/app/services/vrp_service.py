import asyncio
import math
import logging
import json
import hashlib
import os
from collections import Counter
from contextlib import asynccontextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from uuid import uuid4
from typing import List, Dict, Any, Tuple, Optional, Set
from app.models.vrp_schemas import (
    OptimizeVrpRequest,
    OptimizeVrpResponse,
    ManifestPlanResponse,
    ManifestStopResponse,
    OrderDispatchInput,
    VehicleDispatchInput,
    VrpProvenance,
)
from app.services.osrm_service import OsrmService
from app.services.bin_packing_service import BinPackingService
from app.services.pdp_heuristic import PdpHeuristic, PdpOrder, PdpVehicle

logger = logging.getLogger("vrp_service")

# How many times a plan is re-solved after the packing check rejected items.
MAX_PACKING_REPAIRS = 6


def _positive_int_env(name: str, default: int) -> int:
    try:
        value = int(os.environ.get(name, default))
    except ValueError:
        return default
    return value if value > 0 else default


# Xe rảnh (không có điểm dừng dở dang) tối đa đưa vào một bài toán, và số xe rảnh gần nhất
# giữ cho mỗi đơn. Kiểm thử tải 11/11/2026: 200 xe rảnh + 40 đơn làm mô hình OR-Tools phình
# to, vài lần giải đồng thời vượt 512 MB và container bị OOM-kill.
MAX_IDLE_VEHICLES = _positive_int_env("VRP_MAX_IDLE_VEHICLES", 40)
NEAREST_IDLE_PER_ORDER = _positive_int_env("VRP_NEAREST_IDLE_PER_ORDER", 6)

# Thời gian tìm kiếm cục bộ (GUIDED_LOCAL_SEARCH luôn chạy hết giới hạn): trước là 3 s
# cố định, nên bài 1 đơn cũng đốt 3 s CPU (kiểm thử tải lần 4, 11/11/2026). Giờ tính
# theo số điểm dừng: SOLVE_MS_PER_STOP mỗi điểm, kẹp trong [SOLVE_MIN_MS, SOLVE_MAX_MS].
SOLVE_MS_PER_STOP = _positive_int_env("VRP_SOLVE_MS_PER_STOP", 100)
SOLVE_MIN_MS = _positive_int_env("VRP_SOLVE_MIN_MS", 300)
SOLVE_MAX_MS = _positive_int_env("VRP_SOLVE_MAX_MS", 3000)


# Khi đã có bài khác xếp hàng chờ bộ giải, kẹp thời gian giải xuống mức này để hàng chờ
# chạy nhanh hơn (kiểm thử tải 24/11/2026, giữ 2 EC2): tuyến kém tối ưu hơn chút nhưng
# đơn ra chuyến sớm hơn thay vì bị 503 vì hàng đầy.
SOLVE_BUSY_MAX_MS = _positive_int_env("VRP_SOLVE_BUSY_MAX_MS", 1000)


def _solve_time_limit_ms(stop_count: int) -> int:
    """Giới hạn thời gian giải theo số điểm dừng (đón + giao mới + điểm dở dang).

    Có bài khác đang chờ (_waiting_solves > 0) thì trần là SOLVE_BUSY_MAX_MS.
    """
    upper = SOLVE_MAX_MS
    if _waiting_solves > 0:
        upper = max(SOLVE_MIN_MS, min(SOLVE_MAX_MS, SOLVE_BUSY_MAX_MS))
    limit = max(SOLVE_MIN_MS, min(upper, SOLVE_MS_PER_STOP * max(0, stop_count)))
    if upper < SOLVE_MAX_MS and SOLVE_MS_PER_STOP * stop_count > upper:
        logger.info(
            "VRP solver busy (%d waiting): time limit capped at %d ms for %d stops",
            _waiting_solves, limit, stop_count,
        )
    return limit

# Context binding is task-local; each invocation owns a fresh trace and resets it.
_execution_trace: ContextVar[Optional[dict]] = ContextVar("vrp_execution_trace", default=None)


def _reason(code: str) -> None:
    trace = _execution_trace.get()
    if trace is not None and code not in trace["reasons"]:
        trace["reasons"].append(code)


def _observe_matrix(data: dict, size: int, ends: List[int]) -> None:
    """Observe provider data without modifying the solver's existing matrix rules."""
    trace = _execution_trace.get()
    if trace is None:
        return
    def valid(values, i, j):
        try:
            value = values[i][j]
            return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and 0 <= value < 9999
        except (IndexError, TypeError):
            return False
    distances = data.get("distances_km", [])
    durations = data.get("durations_min", [])
    required = [(i, j) for i in range(size) for j in range(size) if i != j and j not in ends]
    distance_ok = all(valid(distances, i, j) for i, j in required)
    duration_ok = all(valid(durations, i, j) for i, j in required)
    any_duration = any(valid(durations, i, j) for i, j in required)
    trace["matrix"] = {"distanceSource": "OSRM" if distance_ok else "MIXED",
                       "durationSource": "OSRM" if duration_ok else "MIXED" if any_duration else "SPEED_ESTIMATE",
                       "complete": distance_ok and duration_ok}
    if not distance_ok or not duration_ok:
        _reason("MATRIX_INCOMPLETE")


def _observe_packing(vehicle_id: str, evaluation: dict) -> None:
    trace = _execution_trace.get()
    if trace is not None:
        trace["packing"][vehicle_id] = evaluation.get("is_feasible")


def _observe_matrix_fallback() -> None:
    _reason("MATRIX_FALLBACK")
    trace = _execution_trace.get()
    if trace is not None:
        trace["matrix"] = {"distanceSource": "HAVERSINE", "durationSource": "SPEED_ESTIMATE", "complete": False}
        trace["metric_distance"] = "HAVERSINE"


def _input_fingerprint(request: OptimizeVrpRequest) -> str:
    def normalize(value):
        if isinstance(value, float) and not math.isfinite(value):
            return {"nonFinite": str(value)}
        if isinstance(value, dict):
            return {key: normalize(item) for key, item in value.items()}
        if isinstance(value, list):
            return [normalize(item) for item in value]
        return value
    canonical = json.dumps(normalize(request.model_dump(mode="json")), sort_keys=True,
                           separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _coverage(request: OptimizeVrpRequest, result: Optional[OptimizeVrpResponse]) -> dict:
    inputs = [order.orderId for order in request.orders]
    if result is None:
        return {"status": "UNKNOWN", "inputCount": len(inputs), "assignedCount": 0,
                "unassignedCount": 0, "pendingStopsPreserved": "UNKNOWN"}
    ids = set(inputs)
    vehicles = {v.vehicleId: v for v in request.vehicles}
    invalid = len(ids) != len(inputs) or len(vehicles) != len(request.vehicles)
    invalid |= any(not oid for oid in inputs) or any(not v.vehicleId or not v.driverId for v in request.vehicles)
    invalid |= result.totalManifests != len(result.manifests)
    assigned = Counter()
    seen_vehicles = set()
    pending_state = "YES"
    for plan in result.manifests:
        vehicle = vehicles.get(plan.vehicleId)
        invalid |= vehicle is None or plan.vehicleId in seen_vehicles
        seen_vehicles.add(plan.vehicleId)
        if vehicle is not None:
            invalid |= plan.driverId != vehicle.driverId
        pending = vehicle.pendingStops if vehicle else []
        pending_ids = {s.orderId for s in pending}
        invalid |= len(plan.orderIds) != len(set(plan.orderIds))
        invalid |= any(oid not in ids | pending_ids for oid in plan.orderIds)
        for oid in plan.orderIds:
            if oid not in ids:
                continue
            assigned[oid] += 1
            stops = [s for s in plan.stops if s.orderId == oid]
            if oid in pending_ids:
                pending_state = "UNKNOWN"
            else:
                invalid |= [s.type for s in stops] != ["PICKUP", "DELIVERY"]
        invalid |= any(s.orderId not in set(plan.orderIds) for s in plan.stops)
        invalid |= [s.sequence for s in plan.stops] != list(range(1, len(plan.stops) + 1))
    for vehicle in request.vehicles:
        plans = [p for p in result.manifests if p.vehicleId == vehicle.vehicleId]
        expected = Counter((s.orderId, s.type, s.stopId) for s in vehicle.pendingStops)
        actual = Counter((s.orderId, s.type, s.stopId) for p in plans for s in p.stops)
        if expected - actual:
            pending_state = "NO"
        pending_ids = {s.orderId for s in vehicle.pendingStops}
        if not pending_ids & ids:
            required_order = [(s.orderId, s.type, s.stopId) for s in vehicle.pendingStops]
            actual_order = [(s.orderId, s.type, s.stopId) for p in plans for s in p.stops if s.orderId in pending_ids]
            if required_order != actual_order:
                pending_state = "NO"
    leftovers = Counter(result.unassignedOrders)
    invalid |= any(count != 1 for count in assigned.values())
    invalid |= any(count != 1 for count in leftovers.values())
    invalid |= bool(set(assigned) & set(leftovers)) or bool(set(leftovers) - ids)
    invalid |= pending_state == "NO"
    missing = ids - set(assigned) - set(leftovers)
    status = "INVALID" if invalid else "UNKNOWN" if pending_state == "UNKNOWN" else "PARTIAL" if missing else "COMPLETE"
    return {"status": status, "inputCount": len(inputs), "assignedCount": sum(assigned.values()),
            "unassignedCount": sum(leftovers.values()), "pendingStopsPreserved": pending_state}


def _inputs_complete(request: OptimizeVrpRequest) -> bool:
    def positive(values):
        return all(isinstance(v, (int, float)) and math.isfinite(v) and v > 0 for v in values)
    return bool(request.orders and request.vehicles) and all(
        {"weightKg", "volumeCbm", "lengthCm", "widthCm", "heightCm"} <= o.model_fields_set and
        positive([o.weightKg, o.volumeCbm, o.lengthCm, o.widthCm, o.heightCm]) for o in request.orders
    ) and all(
        {"maxWeightKg", "maxVolumeCbm", "boxLengthM", "boxWidthM", "boxHeightM", "currentLocation", "currentWeightKg", "currentVolumeCbm"} <= v.model_fields_set and
        v.currentLocation is not None and positive([v.maxWeightKg, v.maxVolumeCbm, v.boxLengthM, v.boxWidthM, v.boxHeightM])
        and all(math.isfinite(x) and x >= 0 for x in [v.currentWeightKg, v.currentVolumeCbm])
        for v in request.vehicles)


def _finish_provenance(request, trace, result=None, failed=False):
    coverage = _coverage(request, result)
    _reason("PHYSICAL_UNIT_UNKNOWN")  # Request model has no physical-unit identity.
    complete = _inputs_complete(request)
    if not complete:
        _reason("INPUT_INCOMPLETE")
    if coverage["status"] == "INVALID":
        _reason("COVERAGE_INVALID")
    elif coverage["status"] == "PARTIAL":
        _reason("COVERAGE_PARTIAL")
    if coverage["pendingStopsPreserved"] == "NO":
        _reason("PENDING_STOPS_LOST")
    plans = result.manifests if result else []
    packing_values = [trace["packing"].get(p.vehicleId) for p in plans]
    packing = "FAIL" if trace["rejected"] or any(v is False for v in packing_values) else "PASS" if packing_values and all(v is True for v in packing_values) else "UNKNOWN"
    if packing != "PASS":
        _reason("PACKING_FAILED" if packing == "FAIL" else "PACKING_UNKNOWN")
    metrics_invalid = any(not math.isfinite(value) or value < 0 for p in plans for value in
                          [p.totalDistanceKm, p.estimatedMinutes, p.totalWeightKg, p.totalVolumeCbm])
    if metrics_invalid:
        _reason("METRICS_INVALID")
    if failed:
        _reason("EXECUTION_FAILED")
    if plans:
        _reason("ESTIMATED_DURATION")
    else:
        _reason("NO_PLANS")
    quality = "FAILED" if failed or coverage["status"] == "INVALID" or metrics_invalid or packing == "FAIL" else "UNKNOWN" if not plans or coverage["status"] in ["PARTIAL", "UNKNOWN"] or not complete or packing == "UNKNOWN" or trace["metric_distance"] == "UNKNOWN" else "DEGRADED"
    return VrpProvenance(
        executionId=trace["id"], startedAt=trace["start"], completedAt=datetime.now(timezone.utc),
        inputFingerprint=_input_fingerprint(request), solver=trace["solver"], matrix=trace["matrix"],
        returnedMetrics={"distanceSource": trace["metric_distance"] if plans else "NONE",
                         "durationSource": "SPEED_PLUS_HANDLING_ESTIMATE" if plans else "NONE"},
        coverage=coverage, inputsComplete=complete, finalPacking=packing, quality=quality,
        reasonCodes=trace["reasons"],
    )

# Try to import Google OR-Tools
try:
    from ortools.constraint_solver import routing_enums_pb2
    from ortools.constraint_solver import pywrapcp
    ORTOOLS_AVAILABLE = True
except ImportError:
    ORTOOLS_AVAILABLE = False
    logger.warning("Google OR-Tools is not installed. Falling back to heuristic VRP solver.")



_SOLVER_SLOT: Optional[asyncio.Semaphore] = None


_SOLVER_SLOT_LOOP: Optional[asyncio.AbstractEventLoop] = None


def _solver_slot() -> asyncio.Semaphore:
    """Một bài toán OR-Tools mỗi lúc (tạo lười, gắn với event loop đang chạy).

    Semaphore của asyncio gắn với event loop đầu tiên dùng nó; tạo lại khi loop đổi
    (test chạy mỗi ca một loop) để không lỗi "bound to a different event loop".
    """
    global _SOLVER_SLOT, _SOLVER_SLOT_LOOP
    loop = asyncio.get_running_loop()
    if _SOLVER_SLOT is None or _SOLVER_SLOT_LOOP is not loop:
        _SOLVER_SLOT = asyncio.Semaphore(1)
        _SOLVER_SLOT_LOOP = loop
    return _SOLVER_SLOT


# Hàng chờ giải có giới hạn. Dispatcher gọi VRP cho từng đơn mới và bỏ cuộc sau 30 s;
# kiểm thử tải 11/11/2026: ≈ 5.900 lời gọi quá hạn vẫn nằm chờ ở đây, chiếm RAM rồi
# được giải cho không ai nhận. Đầy hàng hoặc chờ quá lâu thì trả 503 ngay — đơn đó
# được dispatcher gom vào lượt điều phối lại (nhiều đơn một bài toán). Lời gọi 1 đơn
# (đơn vừa tạo) chỉ được chờ khi hàng trống, để lượt gom nhiều đơn luôn còn chỗ.
MAX_WAITING_SOLVES = _positive_int_env("VRP_MAX_WAITING", 2)
MAX_WAIT_SECONDS = _positive_int_env("VRP_MAX_WAIT_SEC", 20)
_waiting_solves = 0


class VrpBusyError(Exception):
    """Bộ giải đang bận; người gọi nên thử lại sau."""


@asynccontextmanager
async def _admitted_solver_slot(order_count: int = 2):
    global _waiting_solves
    slot = _solver_slot()
    limit = MAX_WAITING_SOLVES if order_count > 1 else 1
    if slot.locked() and _waiting_solves >= limit:
        raise VrpBusyError(f"VRP solver busy ({_waiting_solves} request(s) already waiting)")
    _waiting_solves += 1
    try:
        await asyncio.wait_for(slot.acquire(), MAX_WAIT_SECONDS)
    except asyncio.TimeoutError:
        raise VrpBusyError(f"VRP solver busy (waited {MAX_WAIT_SECONDS}s)") from None
    finally:
        _waiting_solves -= 1
    try:
        yield
    finally:
        slot.release()

class VrpService:
    """
    Capacitated Vehicle Routing Problem with Pickup and Delivery (VRP-PDP)
    Supports:
    - Dual Capacity constraints: Weight (kg) AND Volume (cbm)
    - Precedence Constraints: Pickup must precede Delivery on the same vehicle
    - Dynamic En-route Insertion: Supports vehicles with existing pending stops
    - Google OR-Tools Guided Local Search + Fallback Greedy PDP Heuristic
    """

    @staticmethod
    def haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
        """Calculate great-circle distance between two points on Earth in kilometers."""
        radius = 6371.0  # km
        dlat = math.radians(lat2 - lat1)
        dlon = math.radians(lon2 - lon1)
        a = (
            math.sin(dlat / 2.0) ** 2
            + math.cos(math.radians(lat1))
            * math.cos(math.radians(lat2))
            * math.sin(dlon / 2.0) ** 2
        )
        c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
        return round(radius * c, 2)

    @classmethod
    def estimate_travel_minutes(cls, distance_km: float, num_stops: int) -> float:
        """Estimate travel duration in minutes assuming 30 km/h average speed + 5 min per stop."""
        urban_speed_kmh = 30.0
        driving_minutes = (distance_km / urban_speed_kmh) * 60.0
        handling_minutes = num_stops * 5.0  # 5 mins per stop
        return round(driving_minutes + handling_minutes, 1)

    @staticmethod
    def get_order_volume(order: OrderDispatchInput) -> float:
        """Calculate order volume in m³ from dimensions (cm) or explicit volumeCbm."""
        if order.lengthCm and order.widthCm and order.heightCm:
            calculated = (order.lengthCm * order.widthCm * order.heightCm) / 1_000_000.0
            return max(calculated, order.volumeCbm or 0.01)
        return order.volumeCbm or 0.01

    @staticmethod
    def get_escrow_demand(order: OrderDispatchInput) -> int:
        """Escrow the driver must hold for this order (VND), rounded up."""
        return int(math.ceil(max(0.0, order.declaredValue or 0.0)))

    @staticmethod
    def get_escrow_capacity(vehicle: VehicleDispatchInput) -> Optional[int]:
        """Escrow the driver can still hold (VND), rounded down; None = unconstrained."""
        if vehicle.escrowCapacity is None:
            return None
        return max(0, int(math.floor(vehicle.escrowCapacity)))

    @staticmethod
    def get_vehicle_max_volume(vehicle: VehicleDispatchInput) -> float:
        """Calculate vehicle box volume capacity in m³."""
        if vehicle.boxLengthM and vehicle.boxWidthM and vehicle.boxHeightM:
            calculated = vehicle.boxLengthM * vehicle.boxWidthM * vehicle.boxHeightM
            return max(calculated, vehicle.maxVolumeCbm or 5.0)
        return vehicle.maxVolumeCbm or 5.0

    async def optimize_routes(self, request: OptimizeVrpRequest) -> OptimizeVrpResponse:
        trace = {"id": uuid4(), "start": datetime.now(timezone.utc), "reasons": [],
                 "solver": {"engine": "NONE", "outcome": "NOT_RUN"},
                 "matrix": {"distanceSource": "NONE", "durationSource": "NONE", "complete": False},
                 "metric_distance": "UNKNOWN", "packing": {}, "rejected": False}
        token = _execution_trace.set(trace)
        try:
            result = await self._optimize_routes(request)
            result.provenance = _finish_provenance(request, trace, result)
            return result
        except Exception as error:
            # Preserve the original exception/type/message for legacy HTTP handling.
            error.vrp_provenance = _finish_provenance(request, trace, failed=True)
            raise
        finally:
            _execution_trace.reset(token)

    async def _optimize_routes(self, request: OptimizeVrpRequest) -> OptimizeVrpResponse:
        orders = list(request.orders)
        vehicles = list(request.vehicles)

        if not orders or not vehicles:
            return OptimizeVrpResponse(
                success=True,
                totalManifests=0,
                unassignedOrders=[o.orderId for o in orders],
                manifests=[]
            )

        # 1. Prefer Google OR-Tools if available
        if ORTOOLS_AVAILABLE and len(orders) > 0:
            # Mỗi lúc chỉ một bài toán (dựng mô hình + giải + sửa xếp thùng) nằm trong RAM;
            # các lời gọi khác chờ ở đây (có giới hạn, VrpBusyError -> HTTP 503).
            async with _admitted_solver_slot(len(orders)):
                try:
                    result = await self._solve_ortools_with_repairs(
                        orders, self._candidate_vehicles(orders, vehicles))
                    if result is not None:
                        logger.info(f"OR-Tools solver successfully optimized {result.totalManifests} manifests.")
                        return result
                except Exception as e:
                    _reason("SOLVER_ERROR")
                    logger.error(f"OR-Tools solver encountered error: {e}. Falling back to heuristic.", exc_info=True)

        # 2. Fallback: regret insertion + LNS + A* on the same travel matrix
        logger.info("Executing fallback PDP heuristic (regret insertion + LNS + A*)...")
        trace = _execution_trace.get()
        if trace is not None:
            if not ORTOOLS_AVAILABLE:
                _reason("ORTOOLS_UNAVAILABLE")
            elif trace["solver"]["outcome"] == "NO_SOLUTION" and "SOLVER_ERROR" not in trace["reasons"]:
                _reason("NO_SOLUTION")
            _reason("HEURISTIC_FALLBACK")
            trace["solver"] = {"engine": "HEURISTIC", "outcome": "ERROR"}
            trace["matrix"] = {"distanceSource": "NONE", "durationSource": "NONE", "complete": False}
            trace["metric_distance"] = "HAVERSINE"
            trace["packing"] = {}
            trace["rejected"] = False
        result = await self._solve_heuristic_with_matrix(orders, vehicles)
        if trace is not None:
            trace["solver"]["outcome"] = "SOLUTION"
        return result

    def _candidate_vehicles(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
    ) -> List[VehicleDispatchInput]:
        """Thu gọn danh sách xe cho OR-Tools.

        Xe đang có điểm dừng dở dang luôn được giữ (lời giải phải trả lại đủ các điểm đó).
        Xe rảnh: lần lượt lấy xe gần thứ 1, 2, ... của từng đơn (theo điểm lấy hàng) cho tới
        NEAREST_IDLE_PER_ORDER xe mỗi đơn hoặc chạm MAX_IDLE_VEHICLES — đơn nào cũng có xe
        gần nhất của mình trước khi đơn khác lấy thêm xe. Thứ tự xe giữ như đầu vào.
        """
        idle = [i for i, v in enumerate(vehicles) if not v.pendingStops]
        if len(idle) <= MAX_IDLE_VEHICLES:
            return vehicles

        def km(vehicle: VehicleDispatchInput, order: OrderDispatchInput) -> float:
            if vehicle.currentLocation is None:
                return float("inf")
            return self.haversine_distance(
                vehicle.currentLocation.lat, vehicle.currentLocation.lng,
                order.pickup.lat, order.pickup.lng)

        ranked = [sorted(idle, key=lambda i, o=order: km(vehicles[i], o)) for order in orders]
        keep: Set[int] = set()
        for rank in range(min(NEAREST_IDLE_PER_ORDER, len(idle))):
            for nearest in ranked:
                if len(keep) >= MAX_IDLE_VEHICLES:
                    break
                keep.add(nearest[rank])
        selected = [v for i, v in enumerate(vehicles) if v.pendingStops or i in keep]
        logger.info(
            f"VRP candidate vehicles: {len(selected)}/{len(vehicles)} "
            f"({len(vehicles) - len(idle)} en-route kept, {len(keep)}/{len(idle)} idle nearest).")
        return selected

    async def _solve_ortools_with_repairs(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
    ) -> Optional[OptimizeVrpResponse]:
        # The solver only sees weight/volume totals and per-item box limits. After
        # each solve, arrange every manifest's items in its cargo box (3D packing
        # with rotation); an item that does not fit is forbidden on that vehicle
        # and the plan is solved again, so it goes to another vehicle or stays
        # unassigned instead of being loaded into a box it cannot fit.
        forbidden: Set[Tuple[str, str]] = set()
        pinned: Dict[str, str] = {}
        result = None
        for attempt in range(MAX_PACKING_REPAIRS + 1):
            trace = _execution_trace.get()
            if trace is not None:
                trace["solver"] = {"engine": "ORTOOLS", "outcome": "NO_SOLUTION"}
                trace["packing"] = {}
            result = await self._solve_with_ortools(orders, vehicles, forbidden, pinned)
            if result is None:
                break
            rejected = await asyncio.to_thread(self._packing_rejects, result, orders, vehicles)
            if trace is not None:
                trace["solver"]["outcome"] = "SOLUTION"
                trace["rejected"] = bool(rejected)
            if rejected and attempt == MAX_PACKING_REPAIRS:
                _reason("PACKING_REPAIR_LIMIT")
            if not rejected:
                break
            logger.warning(
                f"Packing check rejected {sum(len(v) for v in rejected.values())} item(s) "
                f"on attempt {attempt + 1}; re-solving without them on those vehicles."
            )
            # Keep what already fits where it is and only let the rejected items look
            # for another vehicle (otherwise the solver just moves the whole load to
            # the next vehicle and is rejected again).
            for manifest in result.manifests:
                for order_id in manifest.orderIds:
                    pinned[order_id] = manifest.vehicleId
            for vehicle_id, ids in rejected.items():
                for order_id in ids:
                    pinned.pop(order_id, None)
                    forbidden.add((order_id, vehicle_id))
        return result

    # =========================================================================
    # TRAVEL MATRICES (shared by OR-Tools and the fallback heuristic)
    # =========================================================================
    SERVICE_TIME_MIN = 5  # minutes per stop

    def _haversine_matrices(
        self, node_locations: List[Tuple[float, float]], ends: List[int]
    ) -> Tuple[List[List[int]], List[List[int]]]:
        end_set = set(ends)
        distance_matrix: List[List[int]] = []
        time_matrix: List[List[int]] = []
        for i in range(len(node_locations)):
            dist_row = []
            time_row = []
            for j in range(len(node_locations)):
                if i == j or j in end_set:
                    dist_row.append(0)
                    time_row.append(0)
                else:
                    dist_km = self.haversine_distance(
                        node_locations[i][0], node_locations[i][1],
                        node_locations[j][0], node_locations[j][1]
                    )
                    dur_min = (dist_km / 30.0) * 60.0
                    dist_row.append(int(dist_km * 1000))
                    time_row.append(int(dur_min) + self.SERVICE_TIME_MIN)
            distance_matrix.append(dist_row)
            time_matrix.append(time_row)
        return distance_matrix, time_matrix

    async def _travel_matrices(
        self, node_locations: List[Tuple[float, float]], ends: List[int]
    ) -> Tuple[List[List[int]], List[List[int]]]:
        """Distance (m) and time (min, + service time) matrices from OSRM, haversine fallback."""
        num_nodes = len(node_locations)
        end_set = set(ends)
        try:
            # osrm_service expects (lon, lat)
            osrm_coords = [(lon, lat) for lat, lon in node_locations]
            matrix_data = await OsrmService().get_distance_matrix(osrm_coords)
            _observe_matrix(matrix_data, num_nodes, ends)
            osrm_distances = matrix_data.get("distances_km", [])
            osrm_durations = matrix_data.get("durations_min", [])
            distance_matrix: List[List[int]] = []
            time_matrix: List[List[int]] = []
            for i in range(num_nodes):
                dist_row = []
                time_row = []
                for j in range(num_nodes):
                    if i == j or j in end_set:
                        dist_row.append(0)
                        time_row.append(0)
                    else:
                        dist_km = osrm_distances[i][j]
                        dur_min = osrm_durations[i][j] if i < len(osrm_durations) and j < len(osrm_durations[i]) else None
                        if dist_km is None or dist_km >= 9999.0:
                            dist_km = 9999.0 # large penalty
                        if dur_min is None or dur_min >= 9999.0:
                            dur_min = (dist_km / 30.0) * 60.0 # fallback: 30 km/h
                        dist_row.append(int(dist_km * 1000))
                        time_row.append(int(dur_min) + self.SERVICE_TIME_MIN)
                distance_matrix.append(dist_row)
                time_matrix.append(time_row)
            logger.info("Successfully fetched OSRM distance and time matrix.")
            trace = _execution_trace.get()
            if trace is not None:
                trace["metric_distance"] = trace["matrix"]["distanceSource"]
            return distance_matrix, time_matrix
        except Exception as e:
            _observe_matrix_fallback()
            logger.warning(f"OSRM distance matrix failed: {e}. Falling back to Haversine.")
            return self._haversine_matrices(node_locations, ends)

    # =========================================================================
    # GOOGLE OR-TOOLS SOLVER (VRP-PDP with Dual-Capacity Constraints & En-route)
    # =========================================================================
    def _packing_rejects(
        self,
        result: OptimizeVrpResponse,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
    ) -> Dict[str, List[str]]:
        """vehicleId -> orderIds of its manifest that cannot be arranged in the cargo box."""
        order_by_id = {o.orderId: o for o in orders}
        vehicle_by_id = {v.vehicleId: v for v in vehicles}
        packer = BinPackingService()
        rejected: Dict[str, List[str]] = {}
        for manifest in result.manifests:
            vehicle = vehicle_by_id.get(manifest.vehicleId)
            items = [order_by_id[oid] for oid in manifest.orderIds if oid in order_by_id]
            if vehicle is None or len(items) < 2:
                continue
            unfit = packer.unpackable_orders(items, vehicle)
            if unfit:
                rejected[manifest.vehicleId] = unfit
        return rejected

    async def _solve_with_ortools(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
        forbidden: Optional[Set[Tuple[str, str]]] = None,
        pinned: Optional[Dict[str, str]] = None,
    ) -> Optional[OptimizeVrpResponse]:
        forbidden = forbidden or set()
        pinned = pinned or {}
        num_orders = len(orders)
        num_vehicles = len(vehicles)

        node_locations: List[Tuple[float, float]] = []
        node_order_map: Dict[int, OrderDispatchInput] = {}
        node_pending_map: Dict[int, Any] = {}
        node_type_map: Dict[int, str] = {}
        node_address_map: Dict[int, str] = {}

        weight_demands: List[int] = []
        volume_demands: List[int] = []

        # 1. Pickups for New Orders (nodes 0 .. num_orders - 1)
        for idx, o in enumerate(orders):
            node_id = len(node_locations)
            node_locations.append((o.pickup.lat, o.pickup.lng))
            node_order_map[node_id] = o
            node_type_map[node_id] = "PICKUP"
            node_address_map[node_id] = o.pickup.address or ""
            
            w = int(math.ceil(o.weightKg or 1.0))
            v = int(math.ceil(self.get_order_volume(o) * 1000))
            weight_demands.append(w)
            volume_demands.append(v)

        # 2. Deliveries for New Orders (nodes num_orders .. 2*num_orders - 1)
        for idx, o in enumerate(orders):
            node_id = len(node_locations)
            node_locations.append((o.delivery.lat, o.delivery.lng))
            node_order_map[node_id] = o
            node_type_map[node_id] = "DELIVERY"
            node_address_map[node_id] = o.delivery.address or ""
            
            w = int(math.ceil(o.weightKg or 1.0))
            v = int(math.ceil(self.get_order_volume(o) * 1000))
            weight_demands.append(-w)
            volume_demands.append(-v)

        # 3. Pending Stops for En-route Vehicles
        vehicle_required_nodes: Dict[int, List[int]] = {i: [] for i in range(num_vehicles)}
        for v_idx, v in enumerate(vehicles):
            stops = v.pendingStops or []
            for stop in stops:
                node_id = len(node_locations)
                node_locations.append((stop.lat, stop.lng))
                node_pending_map[node_id] = stop
                node_type_map[node_id] = "PENDING_" + (stop.type or "PICKUP")
                node_address_map[node_id] = stop.address or ""
                vehicle_required_nodes[v_idx].append(node_id)
                
                # If loading during pending pickup vs unloading pending delivery
                w = int(math.ceil(stop.weightKg or 0.0))
                v = int(math.ceil((stop.volumeCbm or 0.0) * 1000))
                if stop.type == "DELIVERY":
                    weight_demands.append(-w)
                    volume_demands.append(-v)
                else:
                    weight_demands.append(w)
                    volume_demands.append(v)

        # 4. Starts
        starts: List[int] = []
        for v in vehicles:
            node_id = len(node_locations)
            lat = v.currentLocation.lat if v.currentLocation else orders[0].pickup.lat
            lng = v.currentLocation.lng if v.currentLocation else orders[0].pickup.lng
            node_locations.append((lat, lng))
            starts.append(node_id)
            node_type_map[node_id] = "START"
            node_address_map[node_id] = "Current Location"
            
            # Start demand is 0, initial load is tracked via currentWeightKg
            weight_demands.append(0)
            volume_demands.append(0)

        # 5. Ends
        ends: List[int] = []
        for v in vehicles:
            node_id = len(node_locations)
            lat = v.currentLocation.lat if v.currentLocation else orders[0].pickup.lat
            lng = v.currentLocation.lng if v.currentLocation else orders[0].pickup.lng
            node_locations.append((lat, lng))
            ends.append(node_id)
            node_type_map[node_id] = "END"
            node_address_map[node_id] = "End Location"
            
            weight_demands.append(0)
            volume_demands.append(0)

        num_nodes = len(node_locations)
        end_set = set(ends)

        # Distance Matrix & Time Matrix
        distance_matrix, time_matrix = await self._travel_matrices(node_locations, ends)

        # Dựng mô hình (kể cả kiểm xếp thùng từng cặp đơn-xe), giải (tới 3 s, gọi lại
        # callback Python) và đọc lời giải đều là việc CPU: chạy trong luồng riêng để
        # event loop vẫn phục vụ request khác. Người gọi (_optimize_routes) đã giữ
        # _solver_slot nên mỗi lúc chỉ một mô hình nằm trong RAM.
        def build_and_solve() -> Optional[OptimizeVrpResponse]:
            # Demands are rounded up while capacities are rounded down, so the
            # integer model remains conservative and never creates payload room
            # that the physical vehicle does not have. A full vehicle must keep a
            # zero remaining capacity; the old 100 kg / 100 L floor allowed real
            # overloads on small or already-loaded vehicles.
            vehicle_weight_capacities = [
                max(0, math.floor(v.maxWeightKg - (v.currentWeightKg or 0)))
                for v in vehicles
            ]
            vehicle_volume_capacities = [
                max(
                    0,
                    math.floor(
                        (self.get_vehicle_max_volume(v) - (v.currentVolumeCbm or 0))
                        * 1000
                    ),
                )
                for v in vehicles
            ]

            manager = pywrapcp.RoutingIndexManager(num_nodes, num_vehicles, starts, ends)
            routing = pywrapcp.RoutingModel(manager)

            # Ma trận/vector đăng ký thẳng vào OR-Tools (C++) thay vì callback Python:
            # bộ giải không phải gọi ngược vào Python (và giữ GIL) cho mỗi cung.
            transit_callback_index = routing.RegisterTransitMatrix(distance_matrix)
            routing.SetArcCostEvaluatorOfAllVehicles(transit_callback_index)

            routing.AddDimension(
                transit_callback_index,
                0,
                10_000_000,
                True,
                "Distance"
            )
            distance_dimension = routing.GetDimensionOrDie("Distance")

            # Time Dimension
            time_callback_index = routing.RegisterTransitMatrix(time_matrix)
            routing.AddDimension(
                time_callback_index,
                1440, # allow waiting time up to 24 hours
                1440, # maximum time per vehicle
                False, # Don't force start cumul to zero
                "Time"
            )
            time_dimension = routing.GetDimensionOrDie("Time")

            weight_callback_index = routing.RegisterUnaryTransitVector(weight_demands)
            routing.AddDimensionWithVehicleCapacity(
                weight_callback_index,
                0,
                vehicle_weight_capacities,
                True,
                "Weight"
            )

            volume_callback_index = routing.RegisterUnaryTransitVector(volume_demands)
            routing.AddDimensionWithVehicleCapacity(
                volume_callback_index,
                0,
                vehicle_volume_capacities,
                True,
                "Volume"
            )

            # The Weight/Volume dimensions above only bound the load on board at any
            # moment, so one vehicle could still be handed a manifest whose total is far
            # above its capacity by serving units back to back (pick up, deliver, pick
            # up, ...). A manifest is a single trip, so also cap the cumulative amount
            # picked up along the route: only pickups count, deliveries add nothing.
            total_weight_demands = [max(0, d) for d in weight_demands]
            total_volume_demands = [max(0, d) for d in volume_demands]

            routing.AddDimensionWithVehicleCapacity(
                routing.RegisterUnaryTransitVector(total_weight_demands),
                0,
                vehicle_weight_capacities,
                True,
                "TotalWeight"
            )

            routing.AddDimensionWithVehicleCapacity(
                routing.RegisterUnaryTransitVector(total_volume_demands),
                0,
                vehicle_volume_capacities,
                True,
                "TotalVolume"
            )

            # Escrow: the driver holds the declared value of every new order from
            # the moment they accept, until each order settles, so the total over
            # the whole route (pickups only, like TotalWeight) must fit the
            # driver's available balance. Pending stops of an en-route vehicle are
            # already held and have been taken out of that balance.
            escrow_demands = [0] * num_nodes
            for idx, o in enumerate(orders):
                escrow_demands[idx] = self.get_escrow_demand(o)
            escrow_capacities = [self.get_escrow_capacity(v) for v in vehicles]
            if any(escrow_demands) and any(cap is not None for cap in escrow_capacities):
                unconstrained = sum(escrow_demands)

                routing.AddDimensionWithVehicleCapacity(
                    routing.RegisterUnaryTransitVector(escrow_demands),
                    0,
                    [unconstrained if cap is None else cap for cap in escrow_capacities],
                    True,
                    "Escrow"
                )

            penalty = 1_000_000
        
            # New Orders Constraints (Pickup & Delivery pair)
            for idx in range(num_orders):
                p_node = idx
                d_node = num_orders + idx

                pickup_index = manager.NodeToIndex(p_node)
                delivery_index = manager.NodeToIndex(d_node)

                routing.AddPickupAndDelivery(pickup_index, delivery_index)
                routing.solver().Add(
                    routing.VehicleVar(pickup_index) == routing.VehicleVar(delivery_index)
                )
                routing.solver().Add(
                    routing.ActiveVar(pickup_index) == routing.ActiveVar(delivery_index)
                )
                routing.solver().Add(
                    distance_dimension.CumulVar(pickup_index) <= distance_dimension.CumulVar(delivery_index)
                )
                routing.solver().Add(
                    time_dimension.CumulVar(pickup_index) <= time_dimension.CumulVar(delivery_index)
                )
                # Time Windows for Orders
                order = node_order_map[p_node]
                if getattr(order, 'pickupTimeWindow', None):
                    time_dimension.CumulVar(pickup_index).SetRange(
                        int(order.pickupTimeWindow.startMin),
                        int(order.pickupTimeWindow.endMin)
                    )
                if getattr(order, 'deliveryTimeWindow', None):
                    time_dimension.CumulVar(delivery_index).SetRange(
                        int(order.deliveryTimeWindow.startMin),
                        int(order.deliveryTimeWindow.endMin)
                    )

                # Restrict the pair to vehicles that can carry the order and whose
                # box dimensions pass the current screening logic. Aggregate
                # weight and volume remain enforced by the OR-Tools dimensions at
                # every route point.
                allowed_vehicle_indices = []
                escrow_demand = self.get_escrow_demand(order)
                for vehicle_index, vehicle in enumerate(vehicles):
                    escrow_capacity = escrow_capacities[vehicle_index]
                    if escrow_capacity is not None and escrow_demand > escrow_capacity:
                        continue
                    remaining_weight = (
                        vehicle.maxWeightKg - (vehicle.currentWeightKg or 0)
                    )
                    remaining_volume = (
                        self.get_vehicle_max_volume(vehicle)
                        - (vehicle.currentVolumeCbm or 0)
                    )
                    packing_eval = BinPackingService().evaluate_packing([order], vehicle)
                    if (
                        (order.weightKg or 0.0) <= remaining_weight
                        and self.get_order_volume(order) <= remaining_volume
                        and packing_eval.get("is_feasible", False)
                        and (order.orderId, vehicle.vehicleId) not in forbidden
                    ):
                        allowed_vehicle_indices.append(vehicle_index)

                pinned_vehicle = pinned.get(order.orderId)
                if pinned_vehicle is not None:
                    pinned_indices = [i for i, v in enumerate(vehicles) if v.vehicleId == pinned_vehicle]
                    if pinned_indices and pinned_indices[0] in allowed_vehicle_indices:
                        allowed_vehicle_indices = pinned_indices

                if allowed_vehicle_indices:
                    disallowed_vehicle_indices = (
                        set(range(num_vehicles)) - set(allowed_vehicle_indices)
                    )
                    for vehicle_index in disallowed_vehicle_indices:
                        routing.solver().Add(
                            routing.VehicleVar(pickup_index) != vehicle_index
                        )
                        routing.solver().Add(
                            routing.VehicleVar(delivery_index) != vehicle_index
                        )
                else:
                    routing.solver().Add(routing.ActiveVar(pickup_index) == 0)
                    routing.solver().Add(routing.ActiveVar(delivery_index) == 0)

                # Both pickup and delivery share the same disjunction pair.
                routing.AddDisjunction([pickup_index, delivery_index], penalty, 2)

            # Pending Stops Constraints (En-route Insertion Logic)
            for v_idx, nodes in vehicle_required_nodes.items():
                for node_id in nodes:
                    node_idx = manager.NodeToIndex(node_id)
                    routing.solver().Add(routing.VehicleVar(node_idx) == v_idx)
                
                if len(nodes) > 0:
                    for i in range(len(nodes) - 1):
                        node1_idx = manager.NodeToIndex(nodes[i])
                        node2_idx = manager.NodeToIndex(nodes[i+1])
                        routing.solver().Add(
                            distance_dimension.CumulVar(node1_idx) <= distance_dimension.CumulVar(node2_idx)
                        )
                        routing.solver().Add(
                            time_dimension.CumulVar(node1_idx) <= time_dimension.CumulVar(node2_idx)
                        )

            # Vehicle Shift Time Windows Constraints
            for v_idx, vehicle in enumerate(vehicles):
                end_idx = routing.End(v_idx)
                if getattr(vehicle, 'shiftTimeWindow', None):
                    time_dimension.CumulVar(end_idx).SetMax(
                        int(vehicle.shiftTimeWindow.endMin)
                    )

            search_parameters = pywrapcp.DefaultRoutingSearchParameters()
            search_parameters.first_solution_strategy = (
                routing_enums_pb2.FirstSolutionStrategy.PARALLEL_CHEAPEST_INSERTION
            )
            search_parameters.local_search_metaheuristic = (
                routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
            )
            stop_count = 2 * num_orders + sum(len(nodes) for nodes in vehicle_required_nodes.values())
            search_parameters.time_limit.FromMilliseconds(_solve_time_limit_ms(stop_count))

            solution = routing.SolveWithParameters(search_parameters)
            if not solution:
                logger.warning("OR-Tools solver found no feasible solution within time limit.")
                return None

            manifests: List[ManifestPlanResponse] = []
            served_order_ids = set()

            for vehicle_id in range(num_vehicles):
                vehicle_info = vehicles[vehicle_id]
                index = routing.Start(vehicle_id)

                vehicle_stops: List[ManifestStopResponse] = []
                route_distance_meters = 0
                order_ids_in_route = set()
                seq = 1
                total_weight = vehicle_info.currentWeightKg or 0.0
                total_volume = vehicle_info.currentVolumeCbm or 0.0

                while not routing.IsEnd(index):
                    node_id = manager.IndexToNode(index)
                    stype = node_type_map.get(node_id)
                
                    if stype in ["PICKUP", "DELIVERY", "PENDING_PICKUP", "PENDING_DELIVERY"]:
                        if stype in ["PICKUP", "DELIVERY"]:
                            order = node_order_map[node_id]
                            order_ids_in_route.add(order.orderId)
                            served_order_ids.add(order.orderId)
                        
                            if stype == "PICKUP":
                                total_weight += order.weightKg or 0.0
                                total_volume += self.get_order_volume(order)
                        
                            stop_res = ManifestStopResponse(
                                sequence=seq,
                                orderId=order.orderId,
                                orderCode=order.orderCode,
                                type=stype,
                                address=node_address_map[node_id],
                                lat=node_locations[node_id][0],
                                lng=node_locations[node_id][1]
                            )
                        else:
                            stop = node_pending_map[node_id]
                            order_ids_in_route.add(stop.orderId)
                            clean_type = "PICKUP" if "PICKUP" in stype else "DELIVERY"
                        
                            stop_res = ManifestStopResponse(
                                sequence=seq,
                                orderId=stop.orderId,
                                orderCode=stop.orderCode,
                                type=clean_type,
                                address=node_address_map[node_id],
                                lat=node_locations[node_id][0],
                                lng=node_locations[node_id][1]
                            )
                    
                        # Solver schedule in minutes, including waiting. This is an estimate,
                        # not a live traffic promise or an execution instruction.
                        stop_res.etaMin = float(solution.Min(time_dimension.CumulVar(index)))
                        vehicle_stops.append(stop_res)
                        seq += 1

                    previous_index = index
                    index = solution.Value(routing.NextVar(index))
                    route_distance_meters += routing.GetArcCostForVehicle(previous_index, index, vehicle_id)

                if vehicle_stops:
                    dist_km = round(route_distance_meters / 1000.0, 2)
                    est_min = self.estimate_travel_minutes(dist_km, len(vehicle_stops))
                
                    max_w = vehicle_info.maxWeightKg or 1500.0
                    max_v = self.get_vehicle_max_volume(vehicle_info)
                
                    # Check 3D Bin Packing
                    assigned_orders = [node_order_map[node_id] for node_id in node_order_map if node_order_map[node_id].orderId in order_ids_in_route]
                    # Filter unique since order_ids_in_route is a set, but node_order_map has pickups and deliveries
                    unique_assigned_orders = {o.orderId: o for o in assigned_orders}.values()
                
                    packing_eval = BinPackingService().evaluate_packing(list(unique_assigned_orders), vehicle_info)
                    _observe_packing(vehicle_info.vehicleId, packing_eval)
                    warnings = packing_eval.get("warnings", [])

                    manifest = ManifestPlanResponse(
                        vehicleId=vehicle_info.vehicleId,
                        driverId=vehicle_info.driverId,
                        plateNumber=vehicle_info.plateNumber,
                        totalWeightKg=round(total_weight, 2),
                        totalVolumeCbm=round(total_volume, 3),
                        weightUtilizationPercent=round(min(100.0, (total_weight / max_w) * 100.0), 1),
                        volumeUtilizationPercent=round(min(100.0, (total_volume / max_v) * 100.0), 1),
                        totalDistanceKm=dist_km,
                        estimatedMinutes=est_min,
                        orderIds=list(order_ids_in_route),
                        stops=vehicle_stops,
                        packingWarnings=warnings
                    )
                    manifests.append(manifest)

            unassigned_ids = [o.orderId for o in orders if o.orderId not in served_order_ids]

            return OptimizeVrpResponse(
                success=True,
                totalManifests=len(manifests),
                unassignedOrders=unassigned_ids,
                manifests=manifests
            )

        return await asyncio.to_thread(build_and_solve)

    # =========================================================================
    # FALLBACK HEURISTIC SOLVER (no OR-Tools): regret insertion + LNS + A*
    # =========================================================================
    def _heuristic_locations(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
    ) -> List[Tuple[float, float]]:
        """Node layout: pickups, deliveries, pending stops (per vehicle), vehicle starts."""
        locations = [(o.pickup.lat, o.pickup.lng) for o in orders]
        locations += [(o.delivery.lat, o.delivery.lng) for o in orders]
        for v in vehicles:
            locations += [(s.lat, s.lng) for s in (v.pendingStops or [])]
        for v in vehicles:
            if v.currentLocation:
                locations.append((v.currentLocation.lat, v.currentLocation.lng))
            elif orders:
                locations.append((orders[0].pickup.lat, orders[0].pickup.lng))
            else:
                locations.append((0.0, 0.0))
        return locations

    async def _solve_heuristic_with_matrix(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
    ) -> OptimizeVrpResponse:
        """Fallback on the same OSRM matrix as OR-Tools (haversine when OSRM fails)."""
        if not orders or not vehicles:
            return self._solve_with_heuristic(orders, vehicles)
        matrices = await self._travel_matrices(self._heuristic_locations(orders, vehicles), [])
        return await asyncio.to_thread(self._solve_with_heuristic, orders, vehicles, matrices)

    def _solve_with_heuristic(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
        matrices: Optional[Tuple[List[List[int]], List[List[int]]]] = None,
    ) -> OptimizeVrpResponse:
        """Never-failing PDP solver minimising total distance (see pdp_heuristic.py).

        ``matrices`` = (distance m, time min) over ``_heuristic_locations``; when
        omitted a haversine matrix is used (same formula as the OR-Tools fallback).
        """
        n = len(orders)
        if not orders or not vehicles:
            return OptimizeVrpResponse(success=True, totalManifests=0,
                                       unassignedOrders=[o.orderId for o in orders], manifests=[])
        locations = self._heuristic_locations(orders, vehicles)
        if matrices is None:
            matrices = self._haversine_matrices(locations, [])
        dist, travel = matrices

        num_nodes = len(locations)
        weight = [0] * num_nodes
        volume = [0] * num_nodes
        escrow = [0] * num_nodes
        windows: List[Optional[Tuple[float, float]]] = [None] * num_nodes
        pdp_orders: List[PdpOrder] = []
        for i, o in enumerate(orders):
            w = int(math.ceil(o.weightKg or 1.0))
            vol = int(math.ceil(self.get_order_volume(o) * 1000))
            weight[i], weight[n + i] = w, -w
            volume[i], volume[n + i] = vol, -vol
            escrow[i] = self.get_escrow_demand(o)
            if getattr(o, "pickupTimeWindow", None):
                windows[i] = (o.pickupTimeWindow.startMin, o.pickupTimeWindow.endMin)
            if getattr(o, "deliveryTimeWindow", None):
                windows[n + i] = (o.deliveryTimeWindow.startMin, o.deliveryTimeWindow.endMin)
            pdp_orders.append(PdpOrder(pickup=i, delivery=n + i))

        pending_nodes: Dict[int, Any] = {}
        node = 2 * n
        pending_lists: List[List[int]] = []
        for v in vehicles:
            ids = []
            for stop in (v.pendingStops or []):
                w = int(math.ceil(stop.weightKg or 0.0))
                vol = int(math.ceil((stop.volumeCbm or 0.0) * 1000))
                sign = -1 if stop.type == "DELIVERY" else 1
                weight[node], volume[node] = sign * w, sign * vol
                pending_nodes[node] = stop
                ids.append(node)
                node += 1
            pending_lists.append(ids)
        pdp_vehicles: List[PdpVehicle] = []
        for k, v in enumerate(vehicles):
            shift = getattr(v, "shiftTimeWindow", None)
            pdp_vehicles.append(PdpVehicle(
                start=node + k,
                weight_cap=max(0, math.floor(v.maxWeightKg - (v.currentWeightKg or 0))),
                volume_cap=max(0, math.floor(
                    (self.get_vehicle_max_volume(v) - (v.currentVolumeCbm or 0)) * 1000)),
                escrow_cap=self.get_escrow_capacity(v),
                shift_end=float(shift.endMin) if shift else None,
                pending=pending_lists[k],
            ))

        # Same per-order vehicle screening as the OR-Tools model.
        packer = BinPackingService()
        allowed: List[Set[int]] = []
        for o in orders:
            ok: Set[int] = set()
            o_escrow = self.get_escrow_demand(o)
            for k, v in enumerate(vehicles):
                cap = pdp_vehicles[k].escrow_cap
                if cap is not None and o_escrow > cap:
                    continue
                if (o.weightKg or 0.0) > v.maxWeightKg - (v.currentWeightKg or 0):
                    continue
                if self.get_order_volume(o) > self.get_vehicle_max_volume(v) - (v.currentVolumeCbm or 0):
                    continue
                if packer.evaluate_packing([o], v).get("is_feasible", False):
                    ok.add(k)
            allowed.append(ok)

        solver = PdpHeuristic(dist, travel, weight, volume, escrow, windows,
                              pdp_orders, pdp_vehicles, allowed)
        routes, assign = solver.solve(_solve_time_limit_ms(node))

        # 3D packing repair, like the OR-Tools branch: an order that cannot be
        # arranged in a vehicle's box is forbidden there and re-inserted elsewhere.
        for attempt in range(MAX_PACKING_REPAIRS + 1):
            moved = False
            for k, v in enumerate(vehicles):
                items = [orders[i] for i in range(n) if assign[i] == k]
                if len(items) < 2:
                    continue
                unfit = set(packer.unpackable_orders(items, v))
                for i in range(n):
                    if assign[i] == k and orders[i].orderId in unfit:
                        allowed[i].discard(k)
                        routes[k] = [x for x in routes[k] if x not in (i, n + i)]
                        assign[i] = None
                        moved = True
            if not moved:
                break
            if attempt == MAX_PACKING_REPAIRS:
                _reason("PACKING_REPAIR_LIMIT")
                break
            solver.recreate(routes, assign, [i for i in range(n) if assign[i] is None])

        manifests: List[ManifestPlanResponse] = []
        for k, v in enumerate(vehicles):
            route = routes[k]
            # Như thuật toán cũ: chỉ trả manifest cho xe nhận thêm đơn mới. Xe đang chạy
            # không nhận gì thì giữ nguyên lộ trình đang có, không phát lại manifest.
            if not any(nid < 2 * n for nid in route):
                continue
            etas = solver.simulate(k, route) or [None] * len(route)
            stops: List[ManifestStopResponse] = []
            assigned_orders: List[OrderDispatchInput] = []
            order_ids: List[str] = []
            total_w = v.currentWeightKg or 0.0
            total_v = v.currentVolumeCbm or 0.0
            for seq, (nid, eta) in enumerate(zip(route, etas), start=1):
                if nid < 2 * n:
                    o = orders[nid % n]
                    is_pickup = nid < n
                    point = o.pickup if is_pickup else o.delivery
                    if is_pickup:
                        assigned_orders.append(o)
                        order_ids.append(o.orderId)
                        total_w += o.weightKg or 0.0
                        total_v += self.get_order_volume(o)
                    stop = ManifestStopResponse(
                        sequence=seq, orderId=o.orderId, orderCode=o.orderCode,
                        type="PICKUP" if is_pickup else "DELIVERY",
                        address=point.address or ("Pickup" if is_pickup else "Delivery"),
                        lat=point.lat, lng=point.lng)
                else:
                    p = pending_nodes[nid]
                    if p.orderId not in order_ids:
                        order_ids.append(p.orderId)
                    stop = ManifestStopResponse(
                        sequence=seq, orderId=p.orderId, orderCode=p.orderCode,
                        type="DELIVERY" if p.type == "DELIVERY" else "PICKUP",
                        address=p.address or ("Pickup" if p.type == "PICKUP" else "Delivery"),
                        lat=p.lat, lng=p.lng)
                if eta is not None:
                    stop.etaMin = float(eta)
                stops.append(stop)

            dist_km = round(solver.route_cost(k, route) / 1000.0, 2)
            max_w = v.maxWeightKg or 1500.0
            max_v = self.get_vehicle_max_volume(v)
            packing_eval = packer.evaluate_packing(assigned_orders, v)
            _observe_packing(v.vehicleId, packing_eval)
            manifests.append(ManifestPlanResponse(
                vehicleId=v.vehicleId,
                driverId=v.driverId,
                plateNumber=v.plateNumber,
                totalWeightKg=round(total_w, 2),
                totalVolumeCbm=round(total_v, 3),
                weightUtilizationPercent=round(min(100.0, (total_w / max_w) * 100.0), 1),
                volumeUtilizationPercent=round(min(100.0, (total_v / max_v) * 100.0), 1),
                totalDistanceKm=dist_km,
                estimatedMinutes=self.estimate_travel_minutes(dist_km, len(stops)),
                orderIds=order_ids,
                stops=stops,
                packingWarnings=packing_eval.get("warnings", []),
            ))

        return OptimizeVrpResponse(
            success=True,
            totalManifests=len(manifests),
            unassignedOrders=[orders[i].orderId for i in range(n) if assign[i] is None],
            manifests=manifests,
        )


# Export alias for compatibility
VrpOptimizationService = VrpService
