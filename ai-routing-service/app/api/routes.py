from fastapi import APIRouter, HTTPException
from app.models.schemas import PricingQuoteRequest, PricingRequest, RouteRequest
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
