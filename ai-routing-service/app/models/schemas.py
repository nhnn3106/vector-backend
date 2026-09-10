from pydantic import BaseModel, Field
from typing import List, Literal, Optional

class Location(BaseModel):
    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-90, le=90)

class RouteRequest(BaseModel):
    locations: List[Location]

class PricingRequest(BaseModel):
    distance_km: float
    duration_minutes: float
    # Không đặt mặc định ở đây nữa: bỏ trống thì lấy cước mở cửa của bảng giá
    # đang cấu hình (PRICING_BASE_FARE), để chỉ có một nguồn sự thật.
    base_price: Optional[float] = None
    service_type: Literal["STANDARD", "EXPRESS"] = "STANDARD"

class PricingQuoteRequest(BaseModel):
    locations: List[Location]
    service_type: Literal["STANDARD", "EXPRESS"] = "STANDARD"
