from pydantic import BaseModel
from typing import List, Literal

class Location(BaseModel):
    longitude: float
    latitude: float

class RouteRequest(BaseModel):
    locations: List[Location]

class PricingRequest(BaseModel):
    distance_km: float
    duration_minutes: float
    base_price: float = 10000 # VND
    service_type: Literal["STANDARD", "EXPRESS"] = "STANDARD"

class PricingQuoteRequest(BaseModel):
    locations: List[Location]
    service_type: Literal["STANDARD", "EXPRESS"] = "STANDARD"
