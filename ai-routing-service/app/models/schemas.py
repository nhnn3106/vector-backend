from pydantic import BaseModel, Field, field_validator
from typing import List, Literal, Optional
from math import isfinite

class Location(BaseModel):
    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-90, le=90)

    @field_validator("longitude", "latitude")
    @classmethod
    def coordinates_must_be_finite(cls, value: float) -> float:
        if not isfinite(value):
            raise ValueError("Coordinate must be finite")
        return value

class RouteRequest(BaseModel):
    locations: List[Location] = Field(min_length=2, max_length=100)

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
    # Tỉ lệ cầu/cung quanh điểm lấy do order-service lấy từ dispatcher-service.
    # Bỏ trống = không có dữ liệu, không thu phụ phí cung – cầu.
    demand_ratio: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    # Hàng đặc thù (PLAN_XeChuyenDung_HangDacThu.md): một mức nhiệt cho cả đơn,
    # và số kiện dễ vỡ (mỗi kiện một khoản phí thao tác).
    temperature_requirement: Literal["AMBIENT", "CHILLED", "FROZEN"] = "AMBIENT"
    fragile_units: int = Field(default=0, ge=0)
