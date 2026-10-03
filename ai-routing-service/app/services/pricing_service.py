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
    #: Hàng lạnh: hệ số đã áp và phần giá tăng vì nó (trước phụ phí).
    temperature_requirement: str = "AMBIENT"
    cargo_multiplier: float = 1.0
    cargo_fee: int = 0
    #: Phí kiện dễ vỡ (cộng sau phụ phí).
    fragile_units: int = 0
    fragile_fee: int = 0

    def to_dict(self) -> dict:
        return asdict(self)

class PricingService:
    """Calculates the server-authoritative delivery quote and its surcharge.

    Bảng giá không còn là hằng số trong lớp này: xem
    ``app/config/pricing_config.py``. Truyền ``config`` để test khỏi phải đặt
    biến môi trường.
    """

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
        demand_ratio: Optional[float] = None,
        now: Optional[datetime] = None,
        rain_mm_per_hour: Optional[float] = None,
        temperature_requirement: str = "AMBIENT",
        fragile_units: int = 0,
    ) -> PricingEstimate:
        """Giá = làm_tròn_1000((mở cửa + đơn giá km × km) × hệ số dịch vụ × hệ số phụ phí).

        Hệ số phụ phí = min(trần, 1 + phụ_cao_điểm + phụ_mưa + phụ_cung_cầu).
        Các phụ phí được **cộng** chứ không nhân với nhau: giờ cao điểm trùng
        lúc mưa và thiếu xe không được thành 1,5 × 1,1 × 1,3; và luôn có trần
        để giá không vọt lên. Từng khoản phí tách theo thứ tự cao điểm → mưa →
        cung – cầu, nên khi chạm trần thì khoản xếp sau bị cắt trước.
        """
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

        current_time = (now or datetime.now(self.LOCAL_TIMEZONE)).astimezone(self.LOCAL_TIMEZONE)
        is_peak_time = self.config.is_peak_hour(current_time.hour)
        peak_add = (
            self.config.peak_hour_multiplier - Decimal("1") if is_peak_time else Decimal("0")
        )
        rain_add = self.config.rain_surcharge(rain_mm_per_hour)
        demand_add = self.config.demand_surcharge(demand_ratio)
        cap = self.config.max_surge_multiplier
        peak_multiplier = min(cap, Decimal("1") + peak_add)
        rain_multiplier = min(cap, Decimal("1") + peak_add + rain_add)
        surge_multiplier = min(cap, Decimal("1") + peak_add + rain_add + demand_add)

        # Hệ số hàng (mát/đông) nhân trước phụ phí như hệ số EXPRESS: chi phí chạy
        # máy lạnh tăng theo quãng đường. Trần phụ phí không cắt hệ số này.
        cargo_multiplier = self.config.cargo_multiplier(temperature_requirement)
        amount_without_cargo = (base_fare + distance_fee) * service_multiplier
        amount_before_surge = amount_without_cargo * cargo_multiplier
        price_before_surge = self._round_to_thousand(amount_before_surge)
        price_with_peak = self._round_to_thousand(amount_before_surge * peak_multiplier)
        price_with_rain = self._round_to_thousand(amount_before_surge * rain_multiplier)
        surged_price = self._round_to_thousand(amount_before_surge * surge_multiplier)
        # Phần tăng vì hàng lạnh tính TRƯỚC phụ phí, để các dòng chi tiết cộng đúng ra
        # tổng: gốc + phụ phí hàng lạnh + phụ phí (cao điểm/mưa/cung–cầu) + dễ vỡ.
        cargo_fee = price_before_surge - self._round_to_thousand(amount_without_cargo)
        # Phí dễ vỡ là phí thao tác cố định theo kiện, cộng ngoài phụ phí.
        units = max(0, int(fragile_units))
        fragile_fee = self._round_to_thousand(self.config.fragile_fee_per_unit * units)
        estimated_price = surged_price + fragile_fee

        return PricingEstimate(
            estimated_price=estimated_price,
            base_fare=self._round_to_thousand(base_fare),
            distance_fee=self._round_to_thousand(distance_fee),
            service_multiplier=float(service_multiplier),
            surge_multiplier=float(surge_multiplier),
            surge_fee=surged_price - price_before_surge,
            is_peak_time=is_peak_time,
            peak_fee=price_with_peak - price_before_surge,
            rain_fee=price_with_rain - price_with_peak,
            demand_fee=surged_price - price_with_rain,
            demand_ratio=demand_ratio,
            # Phần thực sự áp dụng sau khi chạm trần, không phải bậc danh nghĩa.
            demand_surcharge_rate=float(surge_multiplier - rain_multiplier),
            rain_mm_per_hour=rain_mm_per_hour,
            rain_surcharge_rate=float(rain_multiplier - peak_multiplier),
            temperature_requirement=temperature_requirement,
            cargo_multiplier=float(cargo_multiplier),
            cargo_fee=cargo_fee,
            fragile_units=units,
            fragile_fee=fragile_fee,
        )
