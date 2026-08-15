from fastapi import APIRouter, HTTPException, Depends
from app.models.schemas import RouteRequest, PricingRequest
from app.services.mapbox_service import MapboxService
from app.services.pricing_service import PricingService

router = APIRouter()
mapbox_service = MapboxService()
pricing_service = PricingService()

@router.post("/routes/calculate")
async def calculate_route(request: RouteRequest):
    if len(request.locations) < 2:
        raise HTTPException(status_code=400, detail="At least two locations are required")

    coords = [(loc.longitude, loc.latitude) for loc in request.locations]
    
    try:
        route_data = await mapbox_service.get_route(coords)
        return {
            "success": True,
            "data": route_data
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/pricing/estimate")
async def estimate_pricing(request: PricingRequest):
    estimated_price = pricing_service.estimate_price(
        distance_km=request.distance_km,
        duration_minutes=request.duration_minutes,
        base_price=request.base_price
    )
    
    return {
        "success": True,
        "estimated_price": estimated_price,
        "currency": "VND"
    }
