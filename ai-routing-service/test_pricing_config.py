"""Kiểm bảng giá cấu hình được.

Chạy độc lập, không cần fastapi hay server:

    python test_pricing_config.py

Phần đáng kiểm là **chặn cấu hình sai**. Một biến gõ nhầm mà service vẫn chạy
nghĩa là mọi đơn bị tính sai giá trong im lặng.
"""

from datetime import datetime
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
    assert config.demand_tiers == (
        (Decimal("1"), Decimal("0.1")),
        (Decimal("2"), Decimal("0.2")),
        (Decimal("3"), Decimal("0.3")),
    )
    assert config.max_surge_multiplier == Decimal("2")
    assert config.rain_tiers == (
        (Decimal("0.5"), Decimal("0.05")),
        (Decimal("2.5"), Decimal("0.1")),
        (Decimal("7.6"), Decimal("0.2")),
    )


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
        ({"PRICING_DEMAND_TIERS": "1-0.1"}, "sai dấu phân cách bậc"),
        ({"PRICING_DEMAND_TIERS": "2:0.2,1:0.1"}, "ngưỡng giảm dần"),
        ({"PRICING_DEMAND_TIERS": "1:0.2,2:0.1"}, "cầu cao hơn mà phụ phí thấp hơn"),
        ({"PRICING_DEMAND_TIERS": "0:0.1"}, "ngưỡng 0"),
        ({"PRICING_MAX_SURGE_MULTIPLIER": "0.9"}, "trần dưới 1"),
        ({"PRICING_RAIN_TIERS": "2.5:0.1,0.5:0.05"}, "bậc mưa ngược thứ tự"),
        ({"PRICING_RAIN_TIERS": "0.5:-0.05"}, "phụ phí mưa âm"),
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


_TZ = PricingService.LOCAL_TIMEZONE
_OFF_PEAK = datetime(2026, 9, 29, 11, 0, tzinfo=_TZ)
_PEAK = datetime(2026, 9, 29, 18, 0, tzinfo=_TZ)


def _default_service() -> PricingService:
    return PricingService(config=load_pricing_config(env={}))


def test_demand_tiers_pick_the_highest_threshold_reached():
    config = load_pricing_config(env={})

    assert config.demand_surcharge(None) == Decimal("0")
    assert config.demand_surcharge(0.99) == Decimal("0")
    assert config.demand_surcharge(1) == Decimal("0.1")
    assert config.demand_surcharge(2.5) == Decimal("0.2")
    assert config.demand_surcharge(10) == Decimal("0.3")


def test_without_demand_data_the_old_prices_are_unchanged():
    service = _default_service()

    # 8 km: 10.000 + 16.000 = 26.000 — y như báo cáo tuần.
    assert service.estimate_price(8, 0, now=_OFF_PEAK).estimated_price == 26000
    peak = service.estimate_price(8, 0, now=_PEAK)
    assert peak.estimated_price == 39000
    assert peak.peak_fee == 13000 and peak.demand_fee == 0
    express = service.estimate_price(8, 0, service_type="EXPRESS", now=_PEAK)
    assert express.estimated_price == 59000


def test_demand_surcharge_is_added_not_multiplied():
    service = _default_service()

    # Ngoài giờ cao điểm, tỉ lệ 2,4 → +20%: 26.000 × 1,2 = 31.200 → 31.000.
    busy = service.estimate_price(8, 0, demand_ratio=2.4, now=_OFF_PEAK)
    assert busy.surge_multiplier == 1.2
    assert busy.estimated_price == 31000
    assert busy.peak_fee == 0 and busy.demand_fee == 5000
    assert busy.demand_surcharge_rate == 0.2

    # Cao điểm + tỉ lệ 1,5: 1 + 0,5 + 0,1 = 1,6 (không phải 1,5 × 1,1 = 1,65).
    both = service.estimate_price(8, 0, demand_ratio=1.5, now=_PEAK)
    assert both.surge_multiplier == 1.6
    assert both.estimated_price == 42000  # 26.000 × 1,6 = 41.600
    assert both.peak_fee == 13000
    assert both.demand_fee == 3000
    assert both.surge_fee == both.peak_fee + both.demand_fee


def test_combined_surcharge_is_capped():
    service = PricingService(config=load_pricing_config(env={
        "PRICING_MAX_SURGE_MULTIPLIER": "1.7",
    }))

    # 1 + 0,5 + 0,3 = 1,8 → chạm trần 1,7; phần cung – cầu thực thu chỉ còn 0,2.
    capped = service.estimate_price(8, 0, demand_ratio=5, now=_PEAK)
    assert capped.surge_multiplier == 1.7
    assert capped.estimated_price == 44000  # 26.000 × 1,7 = 44.200
    assert abs(capped.demand_surcharge_rate - 0.2) < 1e-9


def test_empty_demand_tiers_turn_the_surcharge_off():
    service = PricingService(config=load_pricing_config(env={"PRICING_DEMAND_TIERS": ""}))

    estimate = service.estimate_price(8, 0, demand_ratio=50, now=_OFF_PEAK)
    assert estimate.estimated_price == 26000
    assert estimate.demand_fee == 0


def test_rain_tiers_follow_rain_intensity():
    config = load_pricing_config(env={})

    assert config.rain_surcharge(None) == Decimal("0")
    assert config.rain_surcharge(0.2) == Decimal("0")      # mưa phùn: không thu
    assert config.rain_surcharge(1.0) == Decimal("0.05")   # mưa nhỏ
    assert config.rain_surcharge(4.0) == Decimal("0.1")    # mưa vừa
    assert config.rain_surcharge(20) == Decimal("0.2")     # mưa to


def test_rain_is_added_between_peak_and_demand():
    service = _default_service()

    # Ngoài cao điểm, mưa vừa 4 mm/h: 26.000 × 1,1 = 28.600 → 29.000.
    rain = service.estimate_price(8, 0, rain_mm_per_hour=4, now=_OFF_PEAK)
    assert rain.estimated_price == 29000
    assert rain.rain_fee == 3000 and rain.peak_fee == 0 and rain.demand_fee == 0
    assert abs(rain.rain_surcharge_rate - 0.1) < 1e-9

    # Cao điểm + mưa vừa + tỉ lệ cầu/cung 2: 1 + 0,5 + 0,1 + 0,2 = 1,8.
    all_three = service.estimate_price(8, 0, demand_ratio=2, rain_mm_per_hour=4, now=_PEAK)
    assert all_three.surge_multiplier == 1.8
    assert all_three.estimated_price == 47000   # 26.000 × 1,8 = 46.800
    assert all_three.peak_fee == 13000          # 39.000 − 26.000
    assert all_three.rain_fee == 3000           # 42.000 (41.600) − 39.000
    assert all_three.demand_fee == 5000         # 47.000 − 42.000
    assert all_three.surge_fee == all_three.peak_fee + all_three.rain_fee + all_three.demand_fee


def test_the_cap_cuts_the_later_surcharges_first():
    service = PricingService(config=load_pricing_config(env={"PRICING_MAX_SURGE_MULTIPLIER": "1.6"}))

    # 1 + 0,5 (cao điểm) + 0,2 (mưa to) + 0,3 (cầu/cung 5) = 2,0 → trần 1,6.
    capped = service.estimate_price(8, 0, demand_ratio=5, rain_mm_per_hour=20, now=_PEAK)
    assert capped.surge_multiplier == 1.6
    assert abs(capped.rain_surcharge_rate - 0.1) < 1e-9   # mưa chỉ còn +10%
    assert capped.demand_surcharge_rate == 0.0             # cung – cầu bị cắt hết
    assert capped.demand_fee == 0


def _run():
    tests = [value for name, value in sorted(globals().items()) if name.startswith("test_")]
    for test in tests:
        test()
        print("ok  {}".format(test.__name__))
    print("\n{} passed".format(len(tests)))


if __name__ == "__main__":
    _run()
