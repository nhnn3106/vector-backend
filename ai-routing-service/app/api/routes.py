import asyncio
import logging

from fastapi import APIRouter, HTTPException, Header, Depends
from fastapi.responses import JSONResponse
from datetime import datetime, timedelta, timezone
from typing import Optional
from hmac import compare_digest
from os import environ
from app.models.schemas import PricingQuoteRequest, PricingRequest, RouteRequest
from app.models.vrp_schemas import (
    InsertOrdersBatchRequest,
    InsertOrdersBatchResponse,
    InsertOrdersRequest,
    InsertOrdersResponse,
    OptimizeVrpRequest,
    OptimizeVrpResponse,
    PackingCheckRequest,
)
from app.services.bin_packing_service import BinPackingService
from app.services.mapbox_service import MapboxService
from app.services.osrm_service import OsrmOutOfCoverageError, OsrmService
from app.services.pricing_override_store import get_pricing_provider
from app.services.pricing_service import PricingService
from app.services.route_cache import RouteSummaryCache
from app.services.route_insertion import RouteInsertionService
from app.services.vrp_service import VrpBusyError, VrpOptimizationService, VrpService
from app.services.weather_service import WeatherService

logger = logging.getLogger(__name__)
router = APIRouter()
osrm_service = OsrmService()
mapbox_service = MapboxService()
# Bảng giá = bảng giá admin đã lưu (nếu có) chồng lên biến môi trường; đọc lại
# ở mỗi lần tính nên admin lưu là báo giá mới theo giá mới ngay.
pricing_service = PricingService(provider=get_pricing_provider())
vrp_service = VrpOptimizationService()
route_insertion_service = RouteInsertionService()
weather_service = WeatherService()
quote_route_cache = RouteSummaryCache()


def _env_float(name: str, default: float) -> float:
    try:
        value = float(environ.get(name, default))
    except ValueError:
        return default
    return value if value > 0 else default


# Báo giá khi OSRM bận (kiểm thử tải 24/11/2026, giữ 2 EC2): OSRM dùng chung với ma
# trận VRP nên có lúc chậm vài giây. Chờ tối đa QUOTE_OSRM_TIMEOUT_MS rồi ước tính
# quãng đường = đường chim bay × QUOTE_ROAD_FACTOR, thời gian theo
# QUOTE_ESTIMATE_SPEED_KMH. Kết quả ghi routeSource="estimate".
QUOTE_OSRM_TIMEOUT_SECONDS = _env_float("QUOTE_OSRM_TIMEOUT_MS", 1500) / 1000.0
QUOTE_ROAD_FACTOR = _env_float("QUOTE_ROAD_FACTOR", 1.35)
QUOTE_ESTIMATE_SPEED_KMH = _env_float("QUOTE_ESTIMATE_SPEED_KMH", 25)


def estimate_quote_route(coords):
    """Quãng đường/thời gian ước tính từ đường chim bay (coords: [(lon, lat), ...])."""
    straight_km = sum(
        VrpService.haversine_distance(a[1], a[0], b[1], b[0])
        for a, b in zip(coords, coords[1:])
    )
    distance_km = round(straight_km * QUOTE_ROAD_FACTOR, 2)
    return {
        "distance_km": distance_km,
        "duration_minutes": round(distance_km / QUOTE_ESTIMATE_SPEED_KMH * 60.0, 2),
        "source": "estimate",
    }
MAX_ETA_ROUTE_LOCATIONS = 100
MAX_ETA_ROUTE_LEGS = 99
INTERNAL_API_KEY_HEADER = "X-Internal-Api-Key"

def require_internal_api_key(
    internal_api_key: Optional[str] = Header(default=None, alias=INTERNAL_API_KEY_HEADER),
) -> None:
    expected = environ.get("INTERNAL_API_KEY")
    if not expected:
        raise HTTPException(status_code=503, detail="Internal API key not configured")
    if not internal_api_key:
        raise HTTPException(status_code=401, detail="Internal API key required")
    if not compare_digest(internal_api_key, expected):
        raise HTTPException(status_code=403, detail="Invalid internal API key")

@router.post("/routes/calculate")
async def calculate_route(request: RouteRequest):
    if len(request.locations) < 2:
        raise HTTPException(status_code=400, detail="At least two locations are required")

    coords = [(loc.longitude, loc.latitude) for loc in request.locations]
    
    try:
        # Primary: Local OSRM Server (Free, Fast, Offline)
        route_data = await osrm_service.get_route(coords)
        return {
            "success": True,
            "data": route_data,
            "provider": "osrm"
        }
    except Exception as osrm_err:
        try:
            # Fallback: Mapbox API
            route_data = await mapbox_service.get_route(coords)
            return {
                "success": True,
                "data": route_data,
                "provider": "mapbox"
            }
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Routing calculation failed: {str(e)}")


@router.post("/routing/route-durations")
async def calculate_route_durations(
    request: RouteRequest,
    _: None = Depends(require_internal_api_key),
):
    """Return one OSRM duration per consecutive route leg for stop ETA.

    This endpoint intentionally has no external Mapbox fallback: callers must
    label their own degraded estimate when local OSRM is unavailable.
    """
    location_count = len(request.locations)
    if location_count < 2:
        raise HTTPException(status_code=400, detail="At least two locations are required")
    if location_count > MAX_ETA_ROUTE_LOCATIONS:
        raise HTTPException(
            status_code=400,
            detail=f"At most {MAX_ETA_ROUTE_LOCATIONS} locations are supported",
        )
    leg_count = location_count - 1
    if leg_count > MAX_ETA_ROUTE_LEGS:
        raise HTTPException(
            status_code=400,
            detail=f"At most {MAX_ETA_ROUTE_LEGS} route legs are supported",
        )

    coords = [(location.longitude, location.latitude) for location in request.locations]
    try:
        route_data = await osrm_service.get_route(coords)
        return {
            "success": True,
            "data": {
                "durationsSeconds": route_data["leg_durations_seconds"],
            },
            "provider": "osrm",
        }
    except Exception as error:
        raise HTTPException(
            status_code=503,
            detail="Local routing service is unavailable",
        ) from error

@router.get("/weather/rain-window")
async def rain_window(
    lat: float,
    lng: float,
    start: datetime,
    end: datetime,
    _: None = Depends(require_internal_api_key),
):
    """Cường độ mưa lớn nhất (mm/h) tại một điểm trong một khoảng thời gian (UTC).

    order-service gọi khi tài xế giao sau hạn, để nới dung sai "đúng hạn" nếu
    lúc đó trời mưa. maxMmPerHour = null nghĩa là không có dữ liệu.
    """
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise HTTPException(status_code=400, detail="Invalid coordinates")
    to_utc = lambda value: (value.astimezone(timezone.utc) if value.tzinfo else value).replace(tzinfo=None)
    start_utc, end_utc = to_utc(start), to_utc(end)
    if end_utc < start_utc or end_utc - start_utc > timedelta(hours=6):
        raise HTTPException(status_code=400, detail="Window must be 0-6 hours long")
    value = await weather_service.max_rain_between(lat, lng, start_utc, end_utc)
    return {"success": True, "data": {"maxMmPerHour": value}}


@router.get("/pricing/config")
async def get_pricing_config():
    """Bảng giá đang áp dụng.

    Chỉ đọc. Admin sửa giá trên web qua ``/pricing/admin/config`` (xem
    ``pricing_admin_routes.py``); bảng giá từ biến môi trường là mặc định khi
    admin chưa sửa hoặc đã khôi phục.
    """
    return {"success": True, "data": pricing_service.config.to_dict()}


@router.post("/pricing/estimate")
async def estimate_pricing(request: PricingRequest):
    estimated_price = pricing_service.estimate_price(
        distance_km=request.distance_km,
        duration_minutes=request.duration_minutes,
        base_price=request.base_price,
        service_type=request.service_type,
    )
    
    return {
        "success": True,
        "estimated_price": estimated_price.estimated_price,
        "currency": "VND",
        **estimated_price.to_dict(),
    }

@router.post("/pricing/quote")
async def quote_pricing(request: PricingQuoteRequest):
    if len(request.locations) != 2:
        raise HTTPException(status_code=400, detail="Exactly two locations are required")

    coords = [(location.longitude, location.latitude) for location in request.locations]

    async def load_route():
        try:
            route = await osrm_service.get_route(
                coords, include_geometry=False, timeout_seconds=QUOTE_OSRM_TIMEOUT_SECONDS
            )
            return {**route, "source": "osrm"}
        except OsrmOutOfCoverageError:
            # Ngoài vùng bản đồ OSRM (đơn liên tỉnh): cần quãng đường thật, hỏi Mapbox
            # như trước; Mapbox lỗi thì báo giá lỗi (503).
            route = await mapbox_service.get_route(coords)
            return {**route, "source": "mapbox"}
        except Exception as error:  # noqa: BLE001 - OSRM chậm/lỗi: ước tính, không chặn báo giá
            logger.warning("Quote: OSRM unavailable (%s); using estimated distance.", error)
            return estimate_quote_route(coords)

    async def route():
        # Báo giá chỉ cần quãng đường + thời gian: nhớ theo cặp toạ độ (Redis).
        return await quote_route_cache.get_or_load(coords, load_route)

    try:
        # Thời tiết lấy song song với tìm đường; không bao giờ ném lỗi (None = không biết).
        route_data, rain_mm_per_hour = await asyncio.gather(
            route(),
            weather_service.max_rain_mm_per_hour(
                (location.latitude, location.longitude) for location in request.locations
            ),
        )

        estimate = pricing_service.estimate_price(
            distance_km=route_data["distance_km"],
            duration_minutes=route_data["duration_minutes"],
            service_type=request.service_type,
            demand_ratio=request.demand_ratio,
            rain_mm_per_hour=rain_mm_per_hour,
        )

        return {
            "success": True,
            "data": {
                "shippingFee": estimate.estimated_price,
                "currency": "VND",
                "distanceKm": route_data["distance_km"],
                "durationMinutes": route_data["duration_minutes"],
                "routeSource": route_data.get("source", "osrm"),
                "baseFare": estimate.base_fare,
                "distanceFee": estimate.distance_fee,
                "serviceMultiplier": estimate.service_multiplier,
                "surgeMultiplier": estimate.surge_multiplier,
                "surgeFee": estimate.surge_fee,
                "isPeakTime": estimate.is_peak_time,
                "peakFee": estimate.peak_fee,
                "demandFee": estimate.demand_fee,
                "demandRatio": estimate.demand_ratio,
                "demandSurchargeRate": estimate.demand_surcharge_rate,
                "rainFee": estimate.rain_fee,
                "rainMmPerHour": estimate.rain_mm_per_hour,
                "rainSurchargeRate": estimate.rain_surcharge_rate,
            },
        }
    except Exception as error:
        raise HTTPException(status_code=503, detail="Unable to calculate a delivery quote") from error


@router.post("/routing/optimize-vrp", response_model=OptimizeVrpResponse)
async def optimize_vrp(request: OptimizeVrpRequest):
    """
    Vehicle Routing Problem (VRP) optimization endpoint.
    Batches candidate orders, clusters them by vehicle capacity,
    and sequences multi-stop routes with precedence constraints (Pickup before Delivery).
    """
    try:
        return await vrp_service.optimize_routes(request)
    except VrpBusyError as e:
        # Hàng chờ giải đã đầy: trả nhanh để dispatcher gom đơn vào lượt điều phối lại.
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "20"})
    except Exception as e:
        provenance = getattr(e, "vrp_provenance", None)
        if provenance is not None:
            return JSONResponse(status_code=500, content={
                "detail": f"VRP optimization failed: {str(e)}",
                "provenance": provenance.model_dump(mode="json"),
            })
        raise HTTPException(status_code=500, detail=f"VRP optimization failed: {str(e)}")


@router.post("/routing/check-packing")
def check_packing(request: PackingCheckRequest):
    # Hàm thường (không async): FastAPI chạy trong threadpool, xếp 3D không chặn event loop.
    """
    Can these parcels be arranged together in the vehicle's cargo box? Same
    3D packing VRP applies to a planned manifest — used by manual dispatch.
    """
    return BinPackingService().evaluate_packing(request.orders, request.vehicle)


@router.post("/routing/insert-orders", response_model=InsertOrdersResponse)
async def insert_orders(request: InsertOrdersRequest):
    """
    Merge new orders into a vehicle that is already on the road and re-sequence
    its remaining stops. Existing delivery stops may arrive at most
    `maxDelayMin` later than their current ETA.
    """
    try:
        return await route_insertion_service.insert_orders(request)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Route insertion failed: {str(e)}")


@router.post("/routing/insert-orders-batch", response_model=InsertOrdersBatchResponse)
async def insert_orders_batch(request: InsertOrdersBatchRequest):
    """
    Same as /routing/insert-orders for several running vehicles in one call: the
    dispatcher sends its candidate vehicles once instead of one request each.
    Results come back in the same order as `vehicles`.
    """
    return await route_insertion_service.insert_orders_batch(request)

