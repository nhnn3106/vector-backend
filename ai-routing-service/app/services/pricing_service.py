from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional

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

    def to_dict(self) -> dict:
        return asdict(self)

class PricingService:
    """Calculates the server-authoritative delivery quote and its surcharge.

    Bảng giá không còn là hằng số trong lớp này: xem
    ``app/config/pricing_config.py``. Truyền ``config`` để test khỏi phải đặt
    biến môi trường.
    """

    RATE_PER_KM = Decimal("5000")
    EXPRESS_MULTIPLIER = Decimal("1.5")
    PEAK_HOUR_MULTIPLIER = Decimal("1.5")
    # Vietnam is UTC+7 all year, so a fixed offset avoids depending on host tzdata.
    LOCAL_TIMEZONE = timezone(timedelta(hours=7), name="Asia/Ho_Chi_Minh")

    def __init__(self, config: Optional[PricingConfig] = None):
        self.config = config or load_pricing_config()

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
    ) -> PricingEstimate:
        del duration_minutes  # Reserved for future duration-based pricing.

        distance = max(Decimal("0"), Decimal(str(distance_km)))
        # Phía gọi vẫn ghi đè được cước mở cửa cho từng đơn; không truyền thì
        # lấy theo bảng giá đang cấu hình.
        base_fare = (
            self.config.base_fare if base_price is None else Decimal(str(base_price))
        )
        distance_fee = distance * self.config.rate_per_km
        service_multiplier = (
            self.config.express_multiplier
            if service_type == "EXPRESS"
            else Decimal("1")
        )

        current_time = datetime.now(self.LOCAL_TIMEZONE)
        is_peak_time = self.config.is_peak_hour(current_time.hour)
        surge_multiplier = (
            self.config.peak_hour_multiplier if is_peak_time else Decimal("1")
        )

        amount_before_surge = (base_fare + distance_fee) * service_multiplier
        price_before_surge = self._round_to_thousand(amount_before_surge)
        estimated_price = self._round_to_thousand(amount_before_surge * surge_multiplier)

        return PricingEstimate(
            estimated_price=estimated_price,
            base_fare=self._round_to_thousand(base_fare),
            distance_fee=self._round_to_thousand(distance_fee),
            service_multiplier=float(service_multiplier),
            surge_multiplier=float(surge_multiplier),
            surge_fee=estimated_price - price_before_surge,
            is_peak_time=is_peak_time,
        )
