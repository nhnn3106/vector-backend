from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP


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
    """Calculates the server-authoritative delivery quote and its surcharge."""

    RATE_PER_KM = Decimal("2000")
    EXPRESS_MULTIPLIER = Decimal("1.5")
    PEAK_HOUR_MULTIPLIER = Decimal("1.5")
    # Vietnam is UTC+7 all year, so a fixed offset avoids depending on host tzdata.
    LOCAL_TIMEZONE = timezone(timedelta(hours=7), name="Asia/Ho_Chi_Minh")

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
        base_price: float = 10000,
        service_type: str = "STANDARD",
    ) -> PricingEstimate:
        del duration_minutes  # Reserved for future duration-based pricing.

        distance = max(Decimal("0"), Decimal(str(distance_km)))
        base_fare = Decimal(str(base_price))
        distance_fee = distance * self.RATE_PER_KM
        service_multiplier = (
            self.EXPRESS_MULTIPLIER if service_type == "EXPRESS" else Decimal("1")
        )

        current_time = datetime.now(self.LOCAL_TIMEZONE)
        is_morning_peak = 7 <= current_time.hour <= 9
        is_evening_peak = 17 <= current_time.hour <= 19
        is_peak_time = is_morning_peak or is_evening_peak
        surge_multiplier = self.PEAK_HOUR_MULTIPLIER if is_peak_time else Decimal("1")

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
