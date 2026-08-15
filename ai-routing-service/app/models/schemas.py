from pydantic import BaseModel
from typing import List

class Location(BaseModel):
    longitude: float
    latitude: float

class RouteRequest(BaseModel):
    locations: List[Location]

class PricingRequest(BaseModel):
    distance_km: float
    duration_minutes: float
    base_price: float = 10000 # VND
