"""Kiểm lịch đổi bảng giá (báo trước 30 ngày) và job phát thông báo.

    python -m pytest test_pricing_schedule.py

Điều đáng kiểm nhất:
1. Không có cách đổi giá trước ngày đã báo; tới đúng giờ thì báo giá đổi ngay.
2. Mỗi mốc (vừa hẹn, nhắc trước 7 ngày, đã áp dụng, đã huỷ) phát đúng một lần;
   RabbitMQ lỗi thì lần sau phát lại, không mất.
"""

import copy
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app.config.pricing_admin import parse_admin_config
from app.config.pricing_config import load_pricing_config
from app.services.pricing_change_notices import PricingChangeJob, build_notice
from app.services.pricing_override_store import (
    VN_TIMEZONE,
    PricingConfigProvider,
    PricingOverrideStore,
    PricingScheduleError,
)

DEFAULTS = load_pricing_config(env={})
ADMIN_ID = "11111111-1111-1111-1111-111111111111"
#: 10:00 giờ VN ngày 14/10/2026.
START = datetime(2026, 10, 14, 3, 0, tzinfo=timezone.utc)


class Clock:
    def __init__(self, now: datetime):
        self.now = now

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **delta):
        self.now += timedelta(**delta)


def _table(**changes):
    table = copy.deepcopy(DEFAULTS.to_dict())
    table.update(changes)
    return table


@pytest.fixture
def clock():
    return Clock(START)


@pytest.fixture
def provider(tmp_path, clock):
    return PricingConfigProvider(DEFAULTS, PricingOverrideStore(tmp_path / "pricing_admin.json"), clock=clock)


def _vn_midnight(day: int, month: int = 11, year: int = 2026) -> datetime:
    return datetime(year, month, day, 0, 0, tzinfo=VN_TIMEZONE)


def _schedule(provider, effective_at, table=None, reset=False, reason="Tăng giá nhiên liệu"):
    return provider.schedule_change(
        None if reset else parse_admin_config(table or _table(ratePerKm=3000)),
        effective_at,
        changed_by=ADMIN_ID,
        changed_by_name="Quản trị A",
        expected_version=provider.snapshot().version,
        reason=reason,
    )


def test_minimum_effective_date_is_midnight_vn_thirty_days_later(provider):
    assert provider.minimum_effective_at() == _vn_midnight(13)  # 14/10 + 30 ngày


def test_a_change_earlier_than_thirty_days_is_rejected(provider):
    with pytest.raises(PricingScheduleError) as error:
        _schedule(provider, _vn_midnight(12))
    assert error.value.field == "effectiveAt"
    assert "13/11/2026" in str(error.value)
    assert provider.snapshot().version == 0


def test_price_stays_until_the_effective_moment_then_switches(provider, clock):
    snapshot, record = _schedule(provider, _vn_midnight(13))

    assert snapshot.effective == DEFAULTS
    assert snapshot.pending["id"] == record["id"]

    clock.now = _vn_midnight(13) - timedelta(seconds=1)
    assert provider.current().rate_per_km == DEFAULTS.rate_per_km

    clock.now = _vn_midnight(13)
    # Chưa ai ghi tệp, báo giá vẫn theo bảng giá mới ngay.
    assert provider.current().rate_per_km == Decimal("3000")
    assert provider.snapshot().pending is None


def test_apply_due_persists_the_schedule_and_records_history(provider, clock, tmp_path):
    _, record = _schedule(provider, _vn_midnight(13))
    assert provider.apply_due() is None  # chưa tới giờ

    clock.now = _vn_midnight(13) + timedelta(minutes=1)
    applied = provider.apply_due()

    assert applied["id"] == record["id"] and applied["status"] == "APPLIED"
    assert provider.apply_due() is None  # lần hai không làm gì
    restarted = PricingConfigProvider(DEFAULTS, PricingOverrideStore(tmp_path / "pricing_admin.json"), clock=clock)
    assert restarted.current().rate_per_km == Decimal("3000")
    assert restarted.snapshot().overridden is True
    history = restarted.history()
    assert [entry["action"] for entry in history] == ["UPDATE", "SCHEDULE"]
    assert history[0]["scheduleId"] == record["id"]
    assert history[0]["reason"] == "Tăng giá nhiên liệu"


def test_a_new_schedule_replaces_the_pending_one(provider):
    _, first = _schedule(provider, _vn_midnight(13))
    _, second = _schedule(provider, _vn_midnight(20), table=_table(ratePerKm=2500))

    schedules = {entry["id"]: entry for entry in provider.schedules()}
    assert schedules[first["id"]]["status"] == "CANCELED"
    assert schedules[first["id"]]["replacedBy"] == second["id"]
    assert "20/11/2026" in schedules[first["id"]]["cancelReason"]
    assert second["replaces"] == first["id"]
    assert provider.snapshot().pending["id"] == second["id"]


def test_reset_schedule_goes_back_to_defaults(provider, clock):
    provider.save(
        parse_admin_config(_table(baseFare=12000)),
        changed_by=ADMIN_ID, changed_by_name=None, expected_version=0,
    )
    _, record = _schedule(provider, _vn_midnight(13), reset=True)

    assert record["action"] == "RESET" and record["config"] is None
    clock.now = _vn_midnight(13)
    provider.apply_due()
    assert provider.current() == DEFAULTS
    assert provider.snapshot().overridden is False


def test_cancel_only_before_the_effective_moment(provider, clock):
    _, record = _schedule(provider, _vn_midnight(13))
    clock.now = _vn_midnight(13)

    with pytest.raises(PricingScheduleError):
        provider.cancel_schedule(
            record["id"], changed_by=ADMIN_ID, changed_by_name=None,
            expected_version=provider.snapshot().version, reason="Muộn rồi",
        )


# ---- thông báo -------------------------------------------------------------------


class Broker:
    def __init__(self):
        self.messages = []
        self.fail = False

    def __call__(self, routing_key, payload):
        if self.fail:
            raise ConnectionError("broker down")
        self.messages.append((routing_key, payload))

    def stages(self):
        return [payload["stage"] for _, payload in self.messages]


def test_each_stage_is_announced_once_in_order(provider, clock):
    broker = Broker()
    job = PricingChangeJob(provider, publish=broker, interval_seconds=60)
    _, record = _schedule(provider, _vn_midnight(13))

    assert job.run_once() == 1
    assert job.run_once() == 0
    routing_key, payload = broker.messages[0]
    assert routing_key == "pricing.change.notice"
    assert payload["eventId"] == "{}:SCHEDULED".format(record["id"])
    assert payload["changes"][0]["field"] == "ratePerKm"
    assert payload["reason"] == "Tăng giá nhiên liệu"
    assert payload["samples"][0]["before"] == 26000 and payload["samples"][0]["after"] == 34000

    clock.now = _vn_midnight(6) - timedelta(minutes=1)  # 7 ngày + 1 phút trước
    assert job.run_once() == 0
    clock.now = _vn_midnight(6)  # đúng 7 ngày trước
    assert job.run_once() == 1
    clock.now = _vn_midnight(13)
    assert job.run_once() == 1  # áp dụng + báo đã áp dụng trong cùng lượt
    assert provider.current().rate_per_km == Decimal("3000")
    assert job.run_once() == 0
    assert broker.stages() == ["SCHEDULED", "REMINDER", "APPLIED"]


def test_cancel_after_announcement_sends_a_cancel_notice(provider):
    broker = Broker()
    job = PricingChangeJob(provider, publish=broker, interval_seconds=60)
    _, record = _schedule(provider, _vn_midnight(13))
    job.run_once()

    provider.cancel_schedule(
        record["id"], changed_by=ADMIN_ID, changed_by_name=None,
        expected_version=provider.snapshot().version, reason="Nhập nhầm đơn giá",
    )
    job.run_once()

    assert broker.stages() == ["SCHEDULED", "CANCELED"]
    assert broker.messages[1][1]["cancelReason"] == "Nhập nhầm đơn giá"


def test_a_schedule_canceled_before_any_announcement_is_silent(provider):
    broker = Broker()
    broker.fail = True
    job = PricingChangeJob(provider, publish=broker, interval_seconds=60)
    _, record = _schedule(provider, _vn_midnight(13))
    job.run_once()  # broker lỗi: chưa ai được báo

    provider.cancel_schedule(
        record["id"], changed_by=ADMIN_ID, changed_by_name=None,
        expected_version=provider.snapshot().version, reason="Bỏ",
    )
    broker.fail = False
    job.run_once()

    assert broker.messages == []


def test_a_failed_publish_is_retried_later(provider):
    broker = Broker()
    broker.fail = True
    job = PricingChangeJob(provider, publish=broker, interval_seconds=60)
    _schedule(provider, _vn_midnight(13))

    assert job.run_once() == 0
    broker.fail = False
    assert job.run_once() == 1
    assert broker.stages() == ["SCHEDULED"]


def test_no_reminder_when_the_notice_period_is_shorter_than_the_reminder(tmp_path, clock):
    provider = PricingConfigProvider(
        DEFAULTS, PricingOverrideStore(tmp_path / "p.json"), clock=clock, notice_days=0, reminder_days=7
    )
    broker = Broker()
    job = PricingChangeJob(provider, publish=broker, interval_seconds=60)
    _schedule(provider, START + timedelta(minutes=5))

    job.run_once()
    clock.advance(minutes=5)
    job.run_once()

    assert broker.stages() == ["SCHEDULED", "APPLIED"]


def test_notice_samples_follow_the_before_and_after_tables():
    record = {
        "id": "abc",
        "action": "UPDATE",
        "before": DEFAULTS.to_dict(),
        "after": _table(baseFare=20000),
        "changes": [],
        "effectiveAt": "2026-11-13T00:00:00+07:00",
    }

    notice = build_notice(record, "SCHEDULED", DEFAULTS)

    assert [(row["before"], row["after"]) for row in notice["samples"]] == [
        (26000, 36000), (39000, 54000), (39000, 54000),
    ]
