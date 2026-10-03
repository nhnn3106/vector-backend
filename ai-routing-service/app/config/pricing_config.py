"""Bảng giá cước — đọc từ biến môi trường, không nằm trong mã.

Trước đây ``RATE_PER_KM``, hệ số EXPRESS và hệ số giờ cao điểm là hằng số trong
``pricing_service.py``: muốn đổi giá phải sửa mã rồi build lại image. Toàn bộ
nằm ở đây để chỉnh qua ``docker-compose.yml`` hoặc ``.env`` như các ngưỡng tài
chính bên payment-service (``app.withdrawal.min-amount``…).

Giá trị sai định dạng làm service **không khởi động được** thay vì âm thầm quay
về mặc định. Một biến gõ nhầm mà vẫn chạy nghĩa là mọi đơn đều bị tính sai giá
và không ai biết.
"""

import os
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Optional, Tuple


class PricingConfigError(RuntimeError):
    """Cấu hình bảng giá không hợp lệ."""


# Cửa sổ giờ cao điểm, giờ địa phương, bao gồm cả hai đầu.
PeakWindow = Tuple[int, int]

# Bậc phụ phí: (ngưỡng tối thiểu, phụ phí cộng thêm vào hệ số). Dùng cho cả
# cung – cầu (ngưỡng = tỉ lệ cầu/cung) và mưa (ngưỡng = mm/h).
SurchargeTier = Tuple[Decimal, Decimal]
DemandTier = SurchargeTier


@dataclass(frozen=True)
class PricingConfig:
    """Bảng giá đang áp dụng."""

    #: Cước mở cửa, cộng vào mọi đơn.
    base_fare: Decimal
    #: Đơn giá mỗi ki-lô-mét.
    rate_per_km: Decimal
    #: Hệ số nhân cho dịch vụ EXPRESS.
    express_multiplier: Decimal
    #: Hệ số nhân trong khung giờ cao điểm.
    peak_hour_multiplier: Decimal
    #: Các khung giờ cao điểm, ví dụ ``((7, 9), (17, 19))``.
    peak_windows: Tuple[PeakWindow, ...]
    #: Bậc phụ phí cung – cầu, tăng dần theo ngưỡng. Rỗng = tắt.
    demand_tiers: Tuple[DemandTier, ...] = ()
    #: Trần của hệ số phụ phí gộp (cao điểm + mưa + cung – cầu).
    max_surge_multiplier: Decimal = Decimal("2")
    #: Bậc phụ phí mưa theo cường độ mưa (mm/h). Rỗng = tắt.
    rain_tiers: Tuple[SurchargeTier, ...] = ()
    #: Hệ số hàng mát (xe bảo ôn) và hàng đông (xe đông lạnh), nhân trước phụ phí.
    chilled_multiplier: Decimal = Decimal("1.2")
    frozen_multiplier: Decimal = Decimal("1.3")
    #: Phí thao tác mỗi kiện dễ vỡ, cộng sau phụ phí (không đổi theo giờ/mưa).
    fragile_fee_per_unit: Decimal = Decimal("5000")

    def cargo_multiplier(self, temperature_requirement: str) -> Decimal:
        if temperature_requirement == "FROZEN":
            return self.frozen_multiplier
        if temperature_requirement == "CHILLED":
            return self.chilled_multiplier
        return Decimal("1")

    def is_peak_hour(self, hour: int) -> bool:
        return any(start <= hour <= end for start, end in self.peak_windows)

    def demand_surcharge(self, demand_ratio: Optional[float]) -> Decimal:
        """Phụ phí của bậc cao nhất mà tỉ lệ cầu/cung đạt tới; không rõ tỉ lệ thì 0."""
        return _tier_surcharge(self.demand_tiers, demand_ratio)

    def rain_surcharge(self, rain_mm_per_hour: Optional[float]) -> Decimal:
        """Phụ phí của bậc mưa cao nhất mà cường độ mưa đạt tới; không rõ thì 0."""
        return _tier_surcharge(self.rain_tiers, rain_mm_per_hour)

    def to_dict(self) -> dict:
        return {
            "baseFare": int(self.base_fare),
            "ratePerKm": int(self.rate_per_km),
            "expressMultiplier": float(self.express_multiplier),
            "peakHourMultiplier": float(self.peak_hour_multiplier),
            "peakWindows": [
                {"startHour": start, "endHour": end} for start, end in self.peak_windows
            ],
            "demandTiers": [
                {"minDemandRatio": float(threshold), "surcharge": float(rate)}
                for threshold, rate in self.demand_tiers
            ],
            "maxSurgeMultiplier": float(self.max_surge_multiplier),
            "rainTiers": [
                {"minMmPerHour": float(threshold), "surcharge": float(rate)}
                for threshold, rate in self.rain_tiers
            ],
            "chilledMultiplier": float(self.chilled_multiplier),
            "frozenMultiplier": float(self.frozen_multiplier),
            "fragileFeePerUnit": int(self.fragile_fee_per_unit),
        }


def _tier_surcharge(tiers: Tuple[SurchargeTier, ...], value: Optional[float]) -> Decimal:
    if value is None:
        return Decimal("0")
    measured = Decimal(str(value))
    surcharge = Decimal("0")
    for threshold, rate in tiers:
        if measured >= threshold:
            surcharge = rate
    return surcharge


DEFAULT_BASE_FARE = "10000"
DEFAULT_RATE_PER_KM = "2000"
DEFAULT_EXPRESS_MULTIPLIER = "1.5"
DEFAULT_PEAK_HOUR_MULTIPLIER = "1.5"
DEFAULT_PEAK_WINDOWS = "7-9,17-19"
# Tỉ lệ = (đơn chờ + 2 × đơn đang thiếu tài xế) / (tài xế online + 1) trong
# bán kính quanh điểm lấy (xem dispatcher-service DemandService). ≥1: cứ mỗi
# tài xế có ít nhất một đơn đang chờ.
DEFAULT_DEMAND_TIERS = "1:0.1,2:0.2,3:0.3"
DEFAULT_MAX_SURGE_MULTIPLIER = "2"
# Cường độ mưa (mm/h) theo cách chia thường dùng của khí tượng: mưa nhỏ < 2,5,
# mưa vừa 2,5–7,6, mưa to > 7,6. Dưới 0,5 mm/h (mưa phùn, lất phất) không thu.
DEFAULT_RAIN_TIERS = "0.5:0.05,2.5:0.1,7.6:0.2"
DEFAULT_CHILLED_MULTIPLIER = "1.2"
DEFAULT_FROZEN_MULTIPLIER = "1.3"
DEFAULT_FRAGILE_FEE_PER_UNIT = "5000"


def load_pricing_config(env: Optional[dict] = None) -> PricingConfig:
    """Dựng bảng giá từ biến môi trường.
    """
    source = os.environ if env is None else env

    return PricingConfig(
        base_fare=_read_amount(source, "PRICING_BASE_FARE", DEFAULT_BASE_FARE),
        rate_per_km=_read_amount(source, "PRICING_RATE_PER_KM", DEFAULT_RATE_PER_KM),
        express_multiplier=_read_multiplier(
            source, "PRICING_EXPRESS_MULTIPLIER", DEFAULT_EXPRESS_MULTIPLIER
        ),
        peak_hour_multiplier=_read_multiplier(
            source, "PRICING_PEAK_HOUR_MULTIPLIER", DEFAULT_PEAK_HOUR_MULTIPLIER
        ),
        peak_windows=_read_peak_windows(
            source, "PRICING_PEAK_WINDOWS", DEFAULT_PEAK_WINDOWS
        ),
        demand_tiers=_read_tiers(
            source, "PRICING_DEMAND_TIERS", DEFAULT_DEMAND_TIERS, "tỉ lệ"
        ),
        max_surge_multiplier=_read_max_surge(
            source, "PRICING_MAX_SURGE_MULTIPLIER", DEFAULT_MAX_SURGE_MULTIPLIER
        ),
        rain_tiers=_read_tiers(
            source, "PRICING_RAIN_TIERS", DEFAULT_RAIN_TIERS, "mm/h"
        ),
        chilled_multiplier=_read_multiplier(
            source, "PRICING_CHILLED_MULTIPLIER", DEFAULT_CHILLED_MULTIPLIER
        ),
        frozen_multiplier=_read_multiplier(
            source, "PRICING_FROZEN_MULTIPLIER", DEFAULT_FROZEN_MULTIPLIER
        ),
        fragile_fee_per_unit=_read_amount(
            source, "PRICING_FRAGILE_FEE_PER_UNIT", DEFAULT_FRAGILE_FEE_PER_UNIT
        ),
    )


def _read_decimal(source, name: str, default: str) -> Decimal:
    raw = source.get(name)
    text = default if raw is None or not str(raw).strip() else str(raw).strip()
    try:
        return Decimal(text)
    except InvalidOperation as error:
        raise PricingConfigError(
            "{} phải là một số, nhận được {!r}.".format(name, text)
        ) from error


def _read_amount(source, name: str, default: str) -> Decimal:
    value = _read_decimal(source, name, default)
    if value < 0:
        raise PricingConfigError("{} không được âm, nhận được {}.".format(name, value))
    return value


def _read_multiplier(source, name: str, default: str) -> Decimal:
    value = _read_decimal(source, name, default)
    if value <= 0:
        raise PricingConfigError(
            "{} phải lớn hơn 0, nhận được {}. Hệ số 0 làm mọi đơn về giá 0.".format(
                name, value
            )
        )
    return value


def _read_peak_windows(source, name: str, default: str) -> Tuple[PeakWindow, ...]:
    """Đọc chuỗi dạng ``"7-9,17-19"`` thành các cặp giờ.

    Chuỗi rỗng là hợp lệ và có nghĩa là **không có giờ cao điểm** — đó là cách
    tắt phụ phí giờ cao điểm mà không phải đặt hệ số về 1.
    """
    raw = source.get(name)
    text = default if raw is None else str(raw).strip()
    if not text:
        return ()

    windows = []
    for chunk in text.split(","):
        part = chunk.strip()
        if not part:
            continue
        pieces = part.split("-")
        if len(pieces) != 2:
            raise PricingConfigError(
                "{} phải theo dạng 'giờ bắt đầu-giờ kết thúc', ví dụ '7-9,17-19'. "
                "Không đọc được đoạn {!r}.".format(name, part)
            )
        start, end = (_read_hour(name, piece) for piece in pieces)
        if start > end:
            raise PricingConfigError(
                "{}: khung {!r} có giờ bắt đầu lớn hơn giờ kết thúc. Khung qua nửa "
                "đêm phải tách làm hai, ví dụ '22-23,0-1'.".format(name, part)
            )
        windows.append((start, end))

    return tuple(windows)


def _read_tiers(source, name: str, default: str, unit: str) -> Tuple[SurchargeTier, ...]:
    """Đọc chuỗi dạng ``"1:0.1,2:0.2"`` thành các bậc (ngưỡng, phụ phí).

    Chuỗi rỗng là hợp lệ và có nghĩa là **tắt phụ phí đó**. Ngưỡng phải tăng
    dần và phụ phí không được giảm khi ngưỡng tăng — cầu cao hơn / mưa to hơn
    mà giá thấp hơn là cấu hình gõ nhầm.
    """
    raw = source.get(name)
    text = default if raw is None else str(raw).strip()
    if not text:
        return ()

    tiers = []
    for chunk in text.split(","):
        part = chunk.strip()
        if not part:
            continue
        pieces = part.split(":")
        if len(pieces) != 2:
            raise PricingConfigError(
                "{} phải theo dạng '{}:phụ phí', ví dụ '1:0.1,2:0.2'. "
                "Không đọc được đoạn {!r}.".format(name, unit, part)
            )
        try:
            threshold, rate = (Decimal(piece.strip()) for piece in pieces)
        except InvalidOperation as error:
            raise PricingConfigError(
                "{}: đoạn {!r} phải là hai số.".format(name, part)
            ) from error
        if threshold <= 0 or rate < 0:
            raise PricingConfigError(
                "{}: ngưỡng phải > 0 và phụ phí không âm, nhận được {!r}.".format(name, part)
            )
        if tiers and (threshold <= tiers[-1][0] or rate < tiers[-1][1]):
            raise PricingConfigError(
                "{}: các bậc phải có ngưỡng tăng dần và phụ phí không giảm, "
                "đoạn {!r} sai thứ tự.".format(name, part)
            )
        tiers.append((threshold, rate))

    return tuple(tiers)


def _read_max_surge(source, name: str, default: str) -> Decimal:
    value = _read_decimal(source, name, default)
    if value < 1:
        raise PricingConfigError(
            "{} phải ≥ 1, nhận được {}. Trần dưới 1 làm giá giờ cao điểm rẻ hơn giờ thường.".format(
                name, value
            )
        )
    return value


def _read_hour(name: str, text: str) -> int:
    try:
        hour = int(text.strip())
    except ValueError as error:
        raise PricingConfigError(
            "{}: {!r} không phải là giờ hợp lệ.".format(name, text)
        ) from error
    if not 0 <= hour <= 23:
        raise PricingConfigError(
            "{}: giờ phải nằm trong khoảng 0..23, nhận được {}.".format(name, hour)
        )
    return hour
