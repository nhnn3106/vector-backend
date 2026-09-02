"""Kiểm bảng giá cấu hình được.

Chạy độc lập, không cần fastapi hay server:

    python test_pricing_config.py

Phần đáng kiểm là **chặn cấu hình sai**. Một biến gõ nhầm mà service vẫn chạy
nghĩa là mọi đơn bị tính sai giá trong im lặng.
"""

from decimal import Decimal

from app.config.pricing_config import (
    PricingConfig,
    PricingConfigError,
    load_pricing_config,
)
from app.services.pricing_service import PricingService


def test_defaults_match_the_previous_hardcoded_table():
    config = load_pricing_config(env={})

    assert config.base_fare == Decimal("10000")
    assert config.rate_per_km == Decimal("2000")
    assert config.express_multiplier == Decimal("1.5")
    assert config.peak_hour_multiplier == Decimal("1.5")
    assert config.peak_windows == ((7, 9), (17, 19))


def test_environment_overrides_every_number():
    config = load_pricing_config(env={
        "PRICING_BASE_FARE": "15000",
        "PRICING_RATE_PER_KM": "2500",
        "PRICING_EXPRESS_MULTIPLIER": "2",
        "PRICING_PEAK_HOUR_MULTIPLIER": "1.2",
        "PRICING_PEAK_WINDOWS": "6-8, 16-20",
    })

    assert config.rate_per_km == Decimal("2500")
    assert config.express_multiplier == Decimal("2")
    assert config.peak_windows == ((6, 8), (16, 20))
    assert config.is_peak_hour(16) is True
    assert config.is_peak_hour(9) is False


def test_an_empty_peak_window_list_turns_the_surcharge_off():
    config = load_pricing_config(env={"PRICING_PEAK_WINDOWS": ""})

    assert config.peak_windows == ()
    assert all(config.is_peak_hour(hour) is False for hour in range(24))


def test_a_blank_value_falls_back_to_the_default():
    # Biến đặt rỗng trong docker-compose là chuyện thường; đừng để nó thành 0 đ.
    config = load_pricing_config(env={"PRICING_RATE_PER_KM": "   "})

    assert config.rate_per_km == Decimal("2000")


def test_invalid_configuration_is_rejected():
    bad_inputs = [
        ({"PRICING_RATE_PER_KM": "hai nghìn"}, "không phải số"),
        ({"PRICING_RATE_PER_KM": "-1"}, "đơn giá âm"),
        ({"PRICING_EXPRESS_MULTIPLIER": "0"}, "hệ số 0 làm mọi đơn về 0 đ"),
        ({"PRICING_PEAK_WINDOWS": "7:9"}, "sai dấu phân cách"),
        ({"PRICING_PEAK_WINDOWS": "7-25"}, "giờ ngoài 0..23"),
        ({"PRICING_PEAK_WINDOWS": "19-17"}, "khung ngược đầu"),
    ]

    for env, reason in bad_inputs:
        try:
            load_pricing_config(env=env)
        except PricingConfigError:
            continue
        raise AssertionError("Phải từ chối cấu hình: {} ({!r})".format(reason, env))


def test_quote_uses_the_configured_table():
    config = PricingConfig(
        base_fare=Decimal("20000"),
        rate_per_km=Decimal("3000"),
        express_multiplier=Decimal("2"),
        peak_hour_multiplier=Decimal("1.5"),
        peak_windows=(),  # tắt giờ cao điểm để kết quả không phụ thuộc lúc chạy test
    )
    service = PricingService(config=config)

    estimate = service.estimate_price(distance_km=10, duration_minutes=30)

    # 20.000 mở cửa + 10 km × 3.000 = 50.000, không phụ phí.
    assert estimate.base_fare == 20000
    assert estimate.distance_fee == 30000
    assert estimate.estimated_price == 50000
    assert estimate.surge_fee == 0
    assert estimate.is_peak_time is False

    express = service.estimate_price(
        distance_km=10, duration_minutes=30, service_type="EXPRESS"
    )
    assert express.estimated_price == 100000
    assert express.service_multiplier == 2.0


def test_caller_can_still_override_the_base_fare_per_order():
    config = PricingConfig(
        base_fare=Decimal("20000"),
        rate_per_km=Decimal("3000"),
        express_multiplier=Decimal("1.5"),
        peak_hour_multiplier=Decimal("1.5"),
        peak_windows=(),
    )
    service = PricingService(config=config)

    estimate = service.estimate_price(
        distance_km=10, duration_minutes=30, base_price=5000
    )

    assert estimate.base_fare == 5000
    assert estimate.estimated_price == 35000


def _run():
    tests = [value for name, value in sorted(globals().items()) if name.startswith("test_")]
    for test in tests:
        test()
        print("ok  {}".format(test.__name__))
    print("\n{} passed".format(len(tests)))


if __name__ == "__main__":
    _run()
