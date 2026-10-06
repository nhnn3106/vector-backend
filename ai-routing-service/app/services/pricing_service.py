from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional, Protocol

from app.config.pricing_config import PricingConfig, load_pricing_config


@dataclass(frozen=True)
class PricingEstimate:
    estimated_price: int
    base_fare: int
    distance_fee: int
    service_multiplier: float
    surge_multiplier: float
    surge_fee: int
    is_peak_time: bool
    #: Phần của surge_fee do giờ cao điểm / mưa / cung – cầu (cộng lại = surge_fee).
    peak_fee: int = 0
    rain_fee: int = 0
    demand_fee: int = 0
    #: Tỉ lệ cầu/cung đã dùng; None = không có dữ liệu, không thu phụ phí.
    demand_ratio: Optional[float] = None
    demand_surcharge_rate: float = 0.0
    #: Cường độ mưa đã dùng (mm/h); None = không lấy được dữ liệu thời tiết.
    rain_mm_per_hour: Optional[float] = None
    rain_surcharge_rate: float = 0.0

    def to_dict(self) -> dict:
        return asdict(self)

class PricingConfigSource(Protocol):
    def current(self) -> PricingConfig: ...


class PricingService:
    """Calculates the server-authoritative delivery quote and its surcharge.

    Bảng giá không còn là hằng số trong lớp này: xem
    ``app/config/pricing_config.py``. Truyền ``config`` để test khỏi phải đặt
    biến môi trường; truyền ``provider`` để mỗi lần tính lấy bảng giá đang áp
    dụng (admin sửa trên web có hiệu lực ngay, xem
    ``app/services/pricing_override_store.py``).
    """

    # Vietnam is UTC+7 all year, so a fixed offset avoids depending on host tzdata.
    LOCAL_TIMEZONE = timezone(timedelta(hours=7), name="Asia/Ho_Chi_Minh")

    def __init__(
        self,
        config: Optional[PricingConfig] = None,
        provider: Optional[PricingConfigSource] = None,
    ):
        if config is not None and provider is not None:
            raise ValueError("Chỉ truyền một trong hai: config hoặc provider.")
        self._provider = provider
        self._config = None if provider is not None else (config or load_pricing_config())

    @property
    def config(self) -> PricingConfig:
        """Bảng giá áp dụng cho lần tính kế tiếp."""
        if self._provider is not None:
            return self._provider.current()
        return self._config

    @staticmethod
    def _round_to_thousand(amount: Decimal) -> int:
        return int(
            (amount / Decimal("1000")).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
            * Decimal("1000")
        )

    def estimate_price(
        self,
        distance_km: float,
        duration_minutes: float,
        base_price: Optional[float] = None,
        service_type: str = "STANDARD",
        demand_ratio: Optional[float] = None,
        now: Optional[datetime] = None,
        rain_mm_per_hour: Optional[float] = None,
    ) -> PricingEstimate:
        """Giá = làm_tròn_1000((mở cửa + đơn giá km × km) × hệ số dịch vụ × hệ số phụ phí).

        Hệ số phụ phí = min(trần, 1 + phụ_cao_điểm + phụ_mưa + phụ_cung_cầu).
        Các phụ phí được **cộng** chứ không nhân với nhau: giờ cao điểm trùng
        lúc mưa và thiếu xe không được thành 1,5 × 1,1 × 1,3; và luôn có trần
        để giá không vọt lên. Từng khoản phí tách theo thứ tự cao điểm → mưa →
        cung – cầu, nên khi chạm trần thì khoản xếp sau bị cắt trước.
        """
        del duration_minutes  # Reserved for future duration-based pricing.
        # Lấy bảng giá một lần: admin lưu bảng giá mới giữa chừng thì lần tính
        # này vẫn trọn vẹn theo một bảng, không trộn hai bảng.
        config = self.config

        distance = max(Decimal("0"), Decimal(str(distance_km)))
        # Phía gọi vẫn ghi đè được cước mở cửa cho từng đơn; không truyền thì
        # lấy theo bảng giá đang cấu hình.
        base_fare = (
            config.base_fare if base_price is None else Decimal(str(base_price))
        )
        distance_fee = distance * config.rate_per_km
        service_multiplier = (
            config.express_multiplier
            if service_type == "EXPRESS"
            else Decimal("1")
        )

        current_time = (now or datetime.now(self.LOCAL_TIMEZONE)).astimezone(self.LOCAL_TIMEZONE)
        is_peak_time = config.is_peak_hour(current_time.hour)
        peak_add = (
            config.peak_hour_multiplier - Decimal("1") if is_peak_time else Decimal("0")
        )
        rain_add = config.rain_surcharge(rain_mm_per_hour)
        demand_add = config.demand_surcharge(demand_ratio)
        cap = config.max_surge_multiplier
        peak_multiplier = min(cap, Decimal("1") + peak_add)
        rain_multiplier = min(cap, Decimal("1") + peak_add + rain_add)
        surge_multiplier = min(cap, Decimal("1") + peak_add + rain_add + demand_add)

        amount_before_surge = (base_fare + distance_fee) * service_multiplier
        price_before_surge = self._round_to_thousand(amount_before_surge)
        price_with_peak = self._round_to_thousand(amount_before_surge * peak_multiplier)
        price_with_rain = self._round_to_thousand(amount_before_surge * rain_multiplier)
        estimated_price = self._round_to_thousand(amount_before_surge * surge_multiplier)

        return PricingEstimate(
            estimated_price=estimated_price,
            base_fare=self._round_to_thousand(base_fare),
            distance_fee=self._round_to_thousand(distance_fee),
            service_multiplier=float(service_multiplier),
            surge_multiplier=float(surge_multiplier),
            surge_fee=estimated_price - price_before_surge,
            is_peak_time=is_peak_time,
            peak_fee=price_with_peak - price_before_surge,
            rain_fee=price_with_rain - price_with_peak,
            demand_fee=estimated_price - price_with_rain,
            demand_ratio=demand_ratio,
            # Phần thực sự áp dụng sau khi chạm trần, không phải bậc danh nghĩa.
            demand_surcharge_rate=float(surge_multiplier - rain_multiplier),
            rain_mm_per_hour=rain_mm_per_hour,
            rain_surcharge_rate=float(rain_multiplier - peak_multiplier),
        )
