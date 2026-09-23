from fastapi import APIRouter, HTTPException, Header, Depends
from typing import Optional
from hmac import compare_digest
from os import environ
from app.models.schemas import PricingQuoteRequest, PricingRequest, RouteRequest
from app.models.vrp_schemas import (
    InsertOrdersRequest,
    InsertOrdersResponse,
    OptimizeVrpRequest,
    OptimizeVrpResponse,
)
from app.services.mapbox_service import MapboxService
from app.services.osrm_service import OsrmService
from app.services.pricing_service import PricingService
from app.services.route_insertion import RouteInsertionService
from app.services.vrp_service import VrpOptimizationService

router = APIRouter()
osrm_service = OsrmService()
mapbox_service = MapboxService()
pricing_service = PricingService()
vrp_service = VrpOptimizationService()
route_insertion_service = RouteInsertionService()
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

@router.get("/pricing/config")
async def get_pricing_config():
    """Bảng giá đang áp dụng.

    Chỉ đọc — sửa giá là sửa biến môi trường rồi khởi động lại service. Endpoint
    này để xác nhận cấu hình đã ăn, khỏi phải chui vào container xem biến.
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

    try:
        try:
            route_data = await osrm_service.get_route(coords)
        except Exception:
            route_data = await mapbox_service.get_route(coords)

        estimate = pricing_service.estimate_price(
            distance_km=route_data["distance_km"],
            duration_minutes=route_data["duration_minutes"],
            service_type=request.service_type,
        )

        return {
            "success": True,
            "data": {
                "shippingFee": estimate.estimated_price,
                "currency": "VND",
                "distanceKm": route_data["distance_km"],
                "durationMinutes": route_data["duration_minutes"],
                "baseFare": estimate.base_fare,
                "distanceFee": estimate.distance_fee,
                "serviceMultiplier": estimate.service_multiplier,
                "surgeMultiplier": estimate.surge_multiplier,
                "surgeFee": estimate.surge_fee,
                "isPeakTime": estimate.is_peak_time,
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
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"VRP optimization failed: {str(e)}")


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

