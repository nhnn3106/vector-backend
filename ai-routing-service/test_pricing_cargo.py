"""Phụ phí hàng lạnh / dễ vỡ (PLAN_XeChuyenDung_HangDacThu.md, Phase 3).

    python -m pytest -q test_pricing_cargo.py
"""

from datetime import datetime
from decimal import Decimal

import pytest

from app.config.pricing_config import PricingConfigError, load_pricing_config
from app.services.pricing_service import PricingService

# 18h là giờ cao điểm theo khung mặc định 7-9, 17-19.
PEAK = datetime(2026, 10, 3, 18, 0, tzinfo=PricingService.LOCAL_TIMEZONE)
OFF_PEAK = datetime(2026, 10, 3, 13, 0, tzinfo=PricingService.LOCAL_TIMEZONE)


def service():
    return PricingService(config=load_pricing_config(env={}))


def test_defaults_and_env_overrides():
    config = load_pricing_config(env={})
    assert (config.chilled_multiplier, config.frozen_multiplier, config.fragile_fee_per_unit) == (
        Decimal("1.2"), Decimal("1.3"), Decimal("5000"))
    config = load_pricing_config(env={
        "PRICING_CHILLED_MULTIPLIER": "1.1",
        "PRICING_FROZEN_MULTIPLIER": "1.5",
        "PRICING_FRAGILE_FEE_PER_UNIT": "8000",
    })
    assert (config.chilled_multiplier, config.frozen_multiplier, config.fragile_fee_per_unit) == (
        Decimal("1.1"), Decimal("1.5"), Decimal("8000"))


def test_invalid_cargo_configuration_is_rejected():
    for env in ({"PRICING_FROZEN_MULTIPLIER": "0"}, {"PRICING_FRAGILE_FEE_PER_UNIT": "-1"}):
        with pytest.raises(PricingConfigError):
            load_pricing_config(env=env)


def test_plan_example_frozen_fragile_at_peak():
    # Ví dụ trong plan: 40.000 × 1,3 = 52.000 → × 1,5 cao điểm = 78.000 → + 5.000 dễ vỡ = 83.000.
    estimate = service().estimate_price(
        distance_km=15, duration_minutes=30, now=PEAK,
        temperature_requirement="FROZEN", fragile_units=1,
    )
    assert estimate.estimated_price == 83000
    assert estimate.cargo_multiplier == 1.3
    assert estimate.cargo_fee == 12000          # 52.000 − 40.000, trước phụ phí
    assert estimate.fragile_fee == 5000
    assert estimate.surge_fee == 26000          # 78.000 − 52.000: phí dễ vỡ không bị tính là surge
    assert estimate.peak_fee == 26000
    # Các dòng chi tiết cộng đúng ra tổng: gốc + hàng lạnh + phụ phí + dễ vỡ.
    assert 40000 + estimate.cargo_fee + estimate.surge_fee + estimate.fragile_fee == estimate.estimated_price


def test_ordinary_cargo_price_is_unchanged():
    ordinary = service().estimate_price(distance_km=15, duration_minutes=30, now=PEAK)
    assert ordinary.estimated_price == 60000
    assert (ordinary.cargo_fee, ordinary.fragile_fee, ordinary.cargo_multiplier) == (0, 0, 1.0)


def test_express_and_frozen_multiply():
    estimate = service().estimate_price(
        distance_km=15, duration_minutes=30, now=PEAK,
        service_type="EXPRESS", temperature_requirement="FROZEN", fragile_units=1,
    )
    # 40.000 × 1,5 × 1,3 = 78.000 → × 1,5 = 117.000 → + 5.000 = 122.000.
    assert estimate.estimated_price == 122000


def test_chilled_off_peak_and_several_fragile_units():
    estimate = service().estimate_price(
        distance_km=15, duration_minutes=30, now=OFF_PEAK,
        temperature_requirement="CHILLED", fragile_units=3,
    )
    # 40.000 × 1,2 = 48.000, không phụ phí; + 3 × 5.000.
    assert estimate.estimated_price == 63000
    assert estimate.cargo_fee == 8000
    assert estimate.fragile_fee == 15000


def test_surge_cap_does_not_cut_the_cargo_multiplier():
    # Cao điểm 0,5 + cung–cầu 0,3 + mưa 0,2 = 2,0 (đúng trần 2). Hệ số hàng nằm ngoài trần.
    estimate = service().estimate_price(
        distance_km=15, duration_minutes=30, now=PEAK, demand_ratio=5, rain_mm_per_hour=10,
        temperature_requirement="FROZEN",
    )
    assert estimate.surge_multiplier == 2.0
    assert estimate.estimated_price == 104000   # 40.000 × 1,3 × 2
