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

    def is_peak_hour(self, hour: int) -> bool:
        return any(start <= hour <= end for start, end in self.peak_windows)

    def to_dict(self) -> dict:
        return {
            "baseFare": int(self.base_fare),
            "ratePerKm": int(self.rate_per_km),
            "expressMultiplier": float(self.express_multiplier),
            "peakHourMultiplier": float(self.peak_hour_multiplier),
            "peakWindows": [
                {"startHour": start, "endHour": end} for start, end in self.peak_windows
            ],
        }


DEFAULT_BASE_FARE = "10000"
DEFAULT_RATE_PER_KM = "2000"
DEFAULT_EXPRESS_MULTIPLIER = "1.5"
DEFAULT_PEAK_HOUR_MULTIPLIER = "1.5"
DEFAULT_PEAK_WINDOWS = "7-9,17-19"


def load_pricing_config(env: Optional[dict] = None) -> PricingConfig:
    """Dựng bảng giá từ biến môi trường.

    Nhận ``env`` để test khỏi phải đụng vào ``os.environ`` thật.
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
