"""Kiểm bảng giá do quản trị viên nhập trên web.

Bảng giá admin gửi lên (dạng JSON giống ``PricingConfig.to_dict()``) được đổi
về đúng chuỗi biến môi trường ``PRICING_*`` rồi đưa qua ``load_pricing_config``.
Nhờ vậy **luật kiểm của web và của biến môi trường là một**: cái gì làm service
không khởi động được thì cũng không lưu được từ web.

Ngoài luật đó, web còn chặn thêm vài giới hạn "gõ nhầm" (``ADMIN_LIMITS``):
biến môi trường do người vận hành sửa tay và đã được review, còn ô nhập trên web
thì một cú gõ thừa số 0 là đổi giá mọi đơn mới ngay lập tức.
"""

from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Mapping, Optional

from app.config.pricing_config import PricingConfig, PricingConfigError, load_pricing_config


class PricingAdminInputError(PricingConfigError):
    """Bảng giá admin nhập không hợp lệ; ``field`` là khoá JSON bị sai (nếu biết)."""

    def __init__(self, message: str, field: Optional[str] = None):
        super().__init__(message)
        self.field = field


#: Khoá JSON → (biến môi trường tương ứng, nhãn tiếng Việt dùng trong thông báo lỗi).
FIELDS: Dict[str, tuple] = {
    "baseFare": ("PRICING_BASE_FARE", "Cước mở cửa"),
    "ratePerKm": ("PRICING_RATE_PER_KM", "Đơn giá mỗi km"),
    "expressMultiplier": ("PRICING_EXPRESS_MULTIPLIER", "Hệ số EXPRESS"),
    "peakHourMultiplier": ("PRICING_PEAK_HOUR_MULTIPLIER", "Hệ số giờ cao điểm"),
    "peakWindows": ("PRICING_PEAK_WINDOWS", "Khung giờ cao điểm"),
    "demandTiers": ("PRICING_DEMAND_TIERS", "Bậc phụ phí cung – cầu"),
    "maxSurgeMultiplier": ("PRICING_MAX_SURGE_MULTIPLIER", "Trần hệ số phụ phí"),
    "rainTiers": ("PRICING_RAIN_TIERS", "Bậc phụ phí mưa"),
}

FIELD_LABELS: Dict[str, str] = {key: label for key, (_, label) in FIELDS.items()}

#: Giới hạn chống gõ nhầm, chỉ áp cho bảng giá sửa từ web (và bảng giá web đã lưu).
ADMIN_LIMITS: Dict[str, Any] = {
    "maxBaseFare": 1_000_000,
    "maxRatePerKm": 100_000,
    "minMultiplier": 1,
    "maxMultiplier": 5,
    "maxTierSurcharge": 2,
    "maxTiers": 10,
    "maxPeakWindows": 6,
}

_TIER_KEYS = {
    "demandTiers": ("minDemandRatio", "surcharge"),
    "rainTiers": ("minMmPerHour", "surcharge"),
}


def parse_admin_config(payload: Any) -> PricingConfig:
    """Đổi JSON admin gửi lên thành ``PricingConfig``; sai thì ném ``PricingAdminInputError``.

    Mọi trường đều bắt buộc. Khác biến môi trường, ô bỏ trống **không** được
    hiểu là "dùng mặc định" — trên web đó gần như chắc chắn là quên nhập.
    """
    if not isinstance(payload, Mapping):
        raise PricingAdminInputError("Bảng giá phải là một đối tượng JSON.")

    unknown = sorted(set(payload) - set(FIELDS))
    if unknown:
        raise PricingAdminInputError(
            "Trường không hợp lệ: {}.".format(", ".join(map(str, unknown))), unknown[0]
        )
    missing = [key for key in FIELDS if key not in payload]
    if missing:
        raise PricingAdminInputError(
            "Thiếu {}.".format(", ".join(FIELD_LABELS[key] for key in missing)), missing[0]
        )

    env = {
        "PRICING_BASE_FARE": _number_text(payload["baseFare"], "baseFare"),
        "PRICING_RATE_PER_KM": _number_text(payload["ratePerKm"], "ratePerKm"),
        "PRICING_EXPRESS_MULTIPLIER": _number_text(
            payload["expressMultiplier"], "expressMultiplier"
        ),
        "PRICING_PEAK_HOUR_MULTIPLIER": _number_text(
            payload["peakHourMultiplier"], "peakHourMultiplier"
        ),
        "PRICING_PEAK_WINDOWS": _peak_windows_text(payload["peakWindows"]),
        "PRICING_DEMAND_TIERS": _tiers_text(payload["demandTiers"], "demandTiers"),
        "PRICING_MAX_SURGE_MULTIPLIER": _number_text(
            payload["maxSurgeMultiplier"], "maxSurgeMultiplier"
        ),
        "PRICING_RAIN_TIERS": _tiers_text(payload["rainTiers"], "rainTiers"),
    }

    try:
        config = load_pricing_config(env=env)
    except PricingConfigError as error:
        raise _relabel(error) from error

    check_admin_bounds(config)
    return config


def check_admin_bounds(config: PricingConfig) -> None:
    """Giới hạn chống gõ nhầm; xem ``ADMIN_LIMITS``."""
    limits = ADMIN_LIMITS

    for key, value, maximum in (
        ("baseFare", config.base_fare, limits["maxBaseFare"]),
        ("ratePerKm", config.rate_per_km, limits["maxRatePerKm"]),
    ):
        if value != value.to_integral_value():
            raise PricingAdminInputError(
                "{} phải là số đồng nguyên, nhận được {}.".format(FIELD_LABELS[key], value), key
            )
        if value > maximum:
            raise PricingAdminInputError(
                "{} tối đa {}, nhận được {}. Kiểm tra lại có gõ thừa số 0 không.".format(
                    FIELD_LABELS[key], _vnd(maximum), _vnd(value)
                ),
                key,
            )
    if config.base_fare == 0 and config.rate_per_km == 0:
        raise PricingAdminInputError(
            "Cước mở cửa và đơn giá mỗi km không được cùng bằng 0: mọi đơn sẽ miễn phí.",
            "ratePerKm",
        )

    low, high = Decimal(limits["minMultiplier"]), Decimal(limits["maxMultiplier"])
    for key, value in (
        ("expressMultiplier", config.express_multiplier),
        ("peakHourMultiplier", config.peak_hour_multiplier),
        ("maxSurgeMultiplier", config.max_surge_multiplier),
    ):
        if value < low:
            raise PricingAdminInputError(
                "{} phải ≥ {}, nhận được {}. Hệ số dưới 1 làm giá EXPRESS/cao điểm rẻ hơn "
                "giá thường.".format(FIELD_LABELS[key], low, value),
                key,
            )
        if value > high:
            raise PricingAdminInputError(
                "{} tối đa {}, nhận được {}. Kiểm tra lại có gõ nhầm không.".format(
                    FIELD_LABELS[key], high, value
                ),
                key,
            )

    if len(config.peak_windows) > limits["maxPeakWindows"]:
        raise PricingAdminInputError(
            "Tối đa {} khung giờ cao điểm.".format(limits["maxPeakWindows"]), "peakWindows"
        )
    ordered = sorted(config.peak_windows)
    for previous, window in zip(ordered, ordered[1:]):
        if window[0] <= previous[1]:
            raise PricingAdminInputError(
                "Khung giờ cao điểm {}–{}h và {}–{}h bị chồng nhau.".format(
                    previous[0], previous[1], window[0], window[1]
                ),
                "peakWindows",
            )

    max_surcharge = Decimal(limits["maxTierSurcharge"])
    for key, tiers in (("demandTiers", config.demand_tiers), ("rainTiers", config.rain_tiers)):
        if len(tiers) > limits["maxTiers"]:
            raise PricingAdminInputError(
                "{}: tối đa {} bậc.".format(FIELD_LABELS[key], limits["maxTiers"]), key
            )
        for threshold, rate in tiers:
            if rate > max_surcharge:
                raise PricingAdminInputError(
                    "{}: phụ phí mỗi bậc tối đa +{} (tức +{}%), bậc ngưỡng {} đang là +{}.".format(
                        FIELD_LABELS[key], max_surcharge, int(max_surcharge * 100), threshold, rate
                    ),
                    key,
                )


def diff_configs(before: Mapping[str, Any], after: Mapping[str, Any]) -> List[Dict[str, Any]]:
    """Các trường khác nhau giữa hai ``PricingConfig.to_dict()`` — dùng cho lịch sử thay đổi."""
    return [
        {"field": key, "label": FIELD_LABELS[key], "before": before.get(key), "after": after.get(key)}
        for key in FIELDS
        if before.get(key) != after.get(key)
    ]


def _relabel(error: PricingConfigError) -> PricingAdminInputError:
    """Thông báo của bộ đọc biến môi trường nhắc tên biến; trên web thay bằng nhãn dễ hiểu."""
    message = str(error)
    field = None
    # Tên dài thay trước để PRICING_PEAK_HOUR_MULTIPLIER không bị khớp nhầm một phần.
    for key, (env_name, label) in sorted(FIELDS.items(), key=lambda item: -len(item[1][0])):
        if env_name in message:
            message = message.replace(env_name, label)
            field = field or key
    return PricingAdminInputError(message, field)


def _vnd(amount) -> str:
    """1000000 → '1.000.000đ' (cách viết tiền Việt Nam)."""
    return "{:,}đ".format(int(amount)).replace(",", ".")


def _number_text(value: Any, key: str) -> str:
    """Một số (hoặc chuỗi số) → chuỗi thập phân thuần, không để lọt dấu phân cách bậc."""
    label = FIELD_LABELS.get(key, key)
    if isinstance(value, bool) or value is None:
        raise PricingAdminInputError("{} phải là một số.".format(label), key)
    if isinstance(value, (int, float)):
        text = str(value)
    elif isinstance(value, str) and value.strip():
        text = value.strip()
    else:
        raise PricingAdminInputError("{} phải là một số.".format(label), key)
    try:
        number = Decimal(text)
    except InvalidOperation as error:
        raise PricingAdminInputError(
            "{} phải là một số, nhận được {!r}.".format(label, value), key
        ) from error
    if not number.is_finite():
        raise PricingAdminInputError("{} phải là số hữu hạn.".format(label), key)
    return format(number, "f")


def _hour_text(value: Any) -> str:
    label = FIELD_LABELS["peakWindows"]
    if isinstance(value, bool) or not isinstance(value, int):
        raise PricingAdminInputError(
            "{}: giờ phải là số nguyên 0..23, nhận được {!r}.".format(label, value), "peakWindows"
        )
    if not 0 <= value <= 23:
        raise PricingAdminInputError(
            "{}: giờ phải nằm trong khoảng 0..23, nhận được {}.".format(label, value),
            "peakWindows",
        )
    return str(value)


def _peak_windows_text(windows: Any) -> str:
    if not isinstance(windows, list):
        raise PricingAdminInputError(
            "{} phải là một danh sách.".format(FIELD_LABELS["peakWindows"]), "peakWindows"
        )
    parts = []
    for window in windows:
        if not isinstance(window, Mapping) or set(window) != {"startHour", "endHour"}:
            raise PricingAdminInputError(
                "{}: mỗi khung cần đúng hai trường startHour và endHour.".format(
                    FIELD_LABELS["peakWindows"]
                ),
                "peakWindows",
            )
        parts.append("{}-{}".format(_hour_text(window["startHour"]), _hour_text(window["endHour"])))
    return ",".join(parts)


def _tiers_text(tiers: Any, key: str) -> str:
    label = FIELD_LABELS[key]
    threshold_key, rate_key = _TIER_KEYS[key]
    if not isinstance(tiers, list):
        raise PricingAdminInputError("{} phải là một danh sách.".format(label), key)
    parts = []
    for tier in tiers:
        if not isinstance(tier, Mapping) or set(tier) != {threshold_key, rate_key}:
            raise PricingAdminInputError(
                "{}: mỗi bậc cần đúng hai trường {} và {}.".format(label, threshold_key, rate_key),
                key,
            )
        parts.append(
            "{}:{}".format(_number_text(tier[threshold_key], key), _number_text(tier[rate_key], key))
        )
    return ",".join(parts)
