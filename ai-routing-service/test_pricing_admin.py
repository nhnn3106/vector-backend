"""Kiểm bảng giá admin sửa trên web.

    python -m pytest test_pricing_admin.py

Ba điều đáng kiểm nhất:
1. Không bao giờ lưu được một bảng giá sai — cùng luật với biến môi trường,
   cộng thêm giới hạn chống gõ nhầm.
2. Lưu xong thì báo giá mới theo giá mới ngay; khởi động lại vẫn còn.
3. Chỉ SUPER_ADMIN gọi được, và tệp hỏng không làm sập báo giá.
"""

import base64
import copy
import hashlib
import hmac
import json
import logging
import time
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app.api import routes
from app.config.pricing_admin import PricingAdminInputError, parse_admin_config
from app.config.pricing_config import load_pricing_config
from app.services.pricing_override_store import (
    PricingConfigProvider,
    PricingOverrideStore,
    PricingStoreError,
    PricingVersionConflict,
    get_pricing_provider,
)
from app.services.pricing_service import PricingService
from main import app

SECRET = "test-secret-for-pricing-admin-0123456789abcdef"
ADMIN_ID = "11111111-1111-1111-1111-111111111111"
DEFAULTS = load_pricing_config(env={})


def _table(**changes):
    table = copy.deepcopy(DEFAULTS.to_dict())
    table.update(changes)
    return table


def _provider(tmp_path) -> PricingConfigProvider:
    return PricingConfigProvider(DEFAULTS, PricingOverrideStore(tmp_path / "pricing_admin.json"))


def _save(provider, table, version=None, who=ADMIN_ID, name="Quản trị A", reason=None):
    return provider.save(
        parse_admin_config(table),
        changed_by=who,
        changed_by_name=name,
        expected_version=provider.snapshot().version if version is None else version,
        reason=reason,
    )


# ---- 1. kiểm dữ liệu -------------------------------------------------------------


def test_the_default_table_round_trips():
    assert parse_admin_config(DEFAULTS.to_dict()) == DEFAULTS


def test_empty_lists_turn_surcharges_off():
    config = parse_admin_config(_table(peakWindows=[], demandTiers=[], rainTiers=[]))

    assert config.peak_windows == () and config.demand_tiers == () and config.rain_tiers == ()


@pytest.mark.parametrize(
    "changes, field",
    [
        # Đúng các ca test_pricing_config.py từ chối ở biến môi trường.
        ({"ratePerKm": "hai nghìn"}, "ratePerKm"),
        ({"ratePerKm": -1}, "ratePerKm"),
        ({"expressMultiplier": 0}, "expressMultiplier"),
        ({"peakWindows": [{"startHour": 7, "endHour": 25}]}, "peakWindows"),
        ({"peakWindows": [{"startHour": 19, "endHour": 17}]}, "peakWindows"),
        ({"demandTiers": [{"minDemandRatio": 2, "surcharge": 0.2}, {"minDemandRatio": 1, "surcharge": 0.1}]}, "demandTiers"),
        ({"demandTiers": [{"minDemandRatio": 1, "surcharge": 0.2}, {"minDemandRatio": 2, "surcharge": 0.1}]}, "demandTiers"),
        ({"demandTiers": [{"minDemandRatio": 0, "surcharge": 0.1}]}, "demandTiers"),
        ({"maxSurgeMultiplier": 0.9}, "maxSurgeMultiplier"),
        ({"rainTiers": [{"minMmPerHour": 2.5, "surcharge": 0.1}, {"minMmPerHour": 0.5, "surcharge": 0.05}]}, "rainTiers"),
        ({"rainTiers": [{"minMmPerHour": 0.5, "surcharge": -0.05}]}, "rainTiers"),
    ],
)
def test_admin_input_follows_every_env_rule(changes, field):
    with pytest.raises(PricingAdminInputError) as caught:
        parse_admin_config(_table(**changes))

    assert caught.value.field == field
    # Thông báo hiện cho admin dùng nhãn tiếng Việt, không lộ tên biến môi trường.
    assert "PRICING_" not in str(caught.value)


@pytest.mark.parametrize(
    "changes, field",
    [
        ({"baseFare": 10000.5}, "baseFare"),                      # tiền phải là đồng nguyên
        ({"baseFare": 20_000_000}, "baseFare"),                   # gõ thừa số 0
        ({"ratePerKm": 200_000}, "ratePerKm"),
        ({"baseFare": 0, "ratePerKm": 0}, "ratePerKm"),           # mọi đơn miễn phí
        ({"expressMultiplier": 0.8}, "expressMultiplier"),        # EXPRESS rẻ hơn thường
        ({"peakHourMultiplier": 0.9}, "peakHourMultiplier"),
        ({"peakHourMultiplier": 6}, "peakHourMultiplier"),
        ({"maxSurgeMultiplier": 10}, "maxSurgeMultiplier"),
        ({"peakWindows": [{"startHour": 7, "endHour": 9}, {"startHour": 9, "endHour": 10}]}, "peakWindows"),
        ({"peakWindows": [{"startHour": h, "endHour": h} for h in range(0, 14, 2)]}, "peakWindows"),
        ({"rainTiers": [{"minMmPerHour": 1, "surcharge": 3}]}, "rainTiers"),
        ({"demandTiers": [{"minDemandRatio": i, "surcharge": 0.1} for i in range(1, 12)]}, "demandTiers"),
    ],
)
def test_admin_bounds_catch_typos(changes, field):
    with pytest.raises(PricingAdminInputError) as caught:
        parse_admin_config(_table(**changes))

    assert caught.value.field == field


@pytest.mark.parametrize(
    "table, field",
    [
        ({k: v for k, v in DEFAULTS.to_dict().items() if k != "baseFare"}, "baseFare"),
        (_table(unknownField=1), "unknownField"),
        (_table(baseFare=True), "baseFare"),
        (_table(baseFare=None), "baseFare"),
        # Bỏ trống ở biến môi trường = dùng mặc định; ở web phải là lỗi.
        (_table(ratePerKm="  "), "ratePerKm"),
        (_table(ratePerKm="NaN"), "ratePerKm"),
        (_table(ratePerKm=float("inf")), "ratePerKm"),
        (_table(peakWindows="7-9"), "peakWindows"),
        (_table(peakWindows=[{"startHour": "7", "endHour": 9}]), "peakWindows"),
        (_table(peakWindows=[{"startHour": 7.5, "endHour": 9}]), "peakWindows"),
        (_table(peakWindows=[{"startHour": -1, "endHour": 9}]), "peakWindows"),
        (_table(demandTiers=[{"minDemandRatio": 1, "surcharge": 0.1, "x": 1}]), "demandTiers"),
        # Không cho chuỗi chèn thêm bậc qua dấu phân cách của định dạng biến môi trường.
        (_table(demandTiers=[{"minDemandRatio": "1:0.1,2", "surcharge": 0.2}]), "demandTiers"),
    ],
)
def test_malformed_input_is_rejected(table, field):
    with pytest.raises(PricingAdminInputError) as caught:
        parse_admin_config(table)

    assert caught.value.field == field


def test_a_non_object_is_rejected():
    with pytest.raises(PricingAdminInputError):
        parse_admin_config([1, 2, 3])


# ---- 2. lưu, áp dụng, khởi động lại ---------------------------------------------------


def test_saving_applies_to_the_next_quote_immediately(tmp_path):
    provider = _provider(tmp_path)
    service = PricingService(provider=provider)
    assert service.estimate_price(10, 0, service_type="STANDARD").base_fare == 10000

    _save(provider, _table(baseFare=20000, ratePerKm=3000, peakWindows=[]))

    estimate = service.estimate_price(10, 0)
    assert estimate.estimated_price == 50000  # 20.000 + 10 × 3.000, không cao điểm


def test_the_saved_table_survives_a_restart(tmp_path):
    _save(_provider(tmp_path), _table(baseFare=15000), reason="Tăng giá xăng")

    restarted = _provider(tmp_path)
    snapshot = restarted.snapshot()
    assert snapshot.overridden is True
    assert snapshot.effective.base_fare == Decimal("15000")
    assert snapshot.version == 1
    assert snapshot.updated_by == ADMIN_ID and snapshot.updated_by_name == "Quản trị A"


def test_a_change_by_another_worker_is_picked_up_without_restart(tmp_path):
    worker_a, worker_b = _provider(tmp_path), _provider(tmp_path)
    assert worker_b.current() == DEFAULTS

    _save(worker_a, _table(ratePerKm=2500))

    assert worker_b.current().rate_per_km == Decimal("2500")


def test_reset_goes_back_to_env_defaults_and_is_recorded(tmp_path):
    provider = _provider(tmp_path)
    _save(provider, _table(baseFare=12000))

    snapshot, changed = provider.reset(
        changed_by=ADMIN_ID, changed_by_name=None, expected_version=1, reason="Hết khuyến mãi"
    )

    assert changed is True
    assert snapshot.overridden is False and snapshot.effective == DEFAULTS
    assert snapshot.version == 2
    assert _provider(tmp_path).current() == DEFAULTS
    latest = provider.history()[0]
    assert latest["action"] == "RESET" and latest["reason"] == "Hết khuyến mãi"
    assert latest["before"]["baseFare"] == 12000 and latest["after"]["baseFare"] == 10000


def test_reset_without_an_override_changes_nothing(tmp_path):
    provider = _provider(tmp_path)

    snapshot, changed = provider.reset(changed_by=ADMIN_ID, changed_by_name=None, expected_version=0)

    assert changed is False and snapshot.version == 0
    assert not (tmp_path / "pricing_admin.json").exists()


def test_history_records_who_when_and_old_to_new(tmp_path):
    provider = _provider(tmp_path)
    _save(provider, _table(baseFare=12000), name="An")
    _save(provider, _table(baseFare=12000, expressMultiplier=2), name="Bình", reason="EXPRESS lỗ")

    history = provider.history()

    assert [entry["id"] for entry in history] == [2, 1]  # mới nhất trước
    latest = history[0]
    assert latest["action"] == "UPDATE"
    assert latest["changedBy"] == ADMIN_ID and latest["changedByName"] == "Bình"
    assert latest["changedAt"].endswith("Z")
    assert latest["reason"] == "EXPRESS lỗ"
    assert latest["changes"] == [
        {"field": "expressMultiplier", "label": "Hệ số EXPRESS", "before": 1.5, "after": 2.0}
    ]
    assert history[1]["before"]["baseFare"] == 10000 and history[1]["after"]["baseFare"] == 12000


def test_a_stale_version_is_rejected_and_nothing_is_written(tmp_path):
    provider = _provider(tmp_path)
    _save(provider, _table(baseFare=12000))

    with pytest.raises(PricingVersionConflict):
        _save(provider, _table(baseFare=13000), version=0)

    assert provider.current().base_fare == Decimal("12000")
    assert len(provider.history()) == 1


def test_saving_the_same_table_is_a_no_op(tmp_path):
    provider = _provider(tmp_path)

    snapshot, changed = _save(provider, DEFAULTS.to_dict())

    assert changed is False and snapshot.version == 0
    assert not (tmp_path / "pricing_admin.json").exists()


def test_a_failed_write_keeps_the_current_table(tmp_path, monkeypatch):
    provider = _provider(tmp_path)

    def broken_write(state):
        raise PricingStoreError("đĩa đầy")

    monkeypatch.setattr(provider.store, "write", broken_write)
    with pytest.raises(PricingStoreError):
        _save(provider, _table(baseFare=99000))

    assert provider.current() == DEFAULTS
    assert provider.snapshot().version == 0


# ---- 3. tệp hỏng không làm sập báo giá ------------------------------------------------


def test_a_corrupt_file_falls_back_to_defaults_and_logs_loudly(tmp_path, caplog):
    path = tmp_path / "pricing_admin.json"
    path.write_text("{ không phải json", encoding="utf-8")
    provider = _provider(tmp_path)

    with caplog.at_level(logging.ERROR):
        assert provider.current() == DEFAULTS
    assert any("KHÔNG đọc được" in record.getMessage() for record in caplog.records)
    assert provider.snapshot().override_error
    assert PricingService(provider=provider).estimate_price(8, 0).base_fare == 10000

    # Lưu mới vẫn được; tệp hỏng được cất lại chứ không bị ghi đè mất.
    _save(provider, _table(baseFare=11000))
    assert provider.current().base_fare == Decimal("11000")
    assert list(tmp_path.glob("pricing_admin.json.corrupt-*"))


def test_an_invalid_stored_table_falls_back_to_defaults(tmp_path, caplog):
    path = tmp_path / "pricing_admin.json"
    path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "version": 3,
                "override": {"config": _table(expressMultiplier=0), "updatedBy": ADMIN_ID},
                "history": [],
            }
        ),
        encoding="utf-8",
    )
    provider = _provider(tmp_path)

    with caplog.at_level(logging.ERROR):
        snapshot = provider.snapshot()

    assert snapshot.effective == DEFAULTS and snapshot.overridden is False
    assert "Hệ số EXPRESS" in snapshot.override_error
    assert any("KHÔNG hợp lệ" in record.getMessage() for record in caplog.records)
    # Khôi phục mặc định xoá được bảng giá hỏng.
    _, changed = provider.reset(changed_by=ADMIN_ID, changed_by_name=None, expected_version=3)
    assert changed is True and provider.snapshot().override_error is None


# ---- 4. HTTP + phân quyền ---------------------------------------------------------------


def _token(roles=("SUPER_ADMIN",), secret=SECRET, alg="HS256", exp_offset=600, **extra):
    def encode(data):
        return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()

    header = encode({"alg": alg, "typ": "JWT"})
    claims = {"sub": ADMIN_ID, "roles": list(roles), "exp": int(time.time()) + exp_offset}
    claims.update(extra)
    payload = encode(claims)
    digest = {"HS256": hashlib.sha256, "HS512": hashlib.sha512}.get(alg, hashlib.sha256)
    signature = hmac.new(secret.encode(), "{}.{}".format(header, payload).encode(), digest).digest()
    return "{}.{}.{}".format(header, payload, base64.urlsafe_b64encode(signature).rstrip(b"=").decode())


def _auth(token=None, **kwargs):
    return {"Authorization": "Bearer " + (token or _token(**kwargs))}


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("JWT_SECRET", SECRET)
    provider = _provider(tmp_path)
    app.dependency_overrides[get_pricing_provider] = lambda: provider
    monkeypatch.setattr(routes, "pricing_service", PricingService(provider=provider))
    try:
        yield TestClient(app), provider
    finally:
        app.dependency_overrides.pop(get_pricing_provider, None)


ADMIN_CALLS = [
    ("get", "/api/v1/pricing/admin/config", None),
    ("put", "/api/v1/pricing/admin/config", {"config": DEFAULTS.to_dict(), "expectedVersion": 0}),
    ("post", "/api/v1/pricing/admin/config/reset", {"expectedVersion": 0}),
    ("get", "/api/v1/pricing/admin/history", None),
    ("post", "/api/v1/pricing/admin/preview", {}),
]


@pytest.mark.parametrize("method, url, body", ADMIN_CALLS)
def test_only_super_admin_can_call_the_admin_api(api, method, url, body):
    client, _ = api

    def call(headers=None):
        kwargs = {"headers": headers or {}}
        if body is not None:
            kwargs["json"] = body
        return getattr(client, method)(url, **kwargs).status_code

    assert call() == 401
    assert call({"Authorization": "Bearer khong-phai-jwt"}) == 401
    assert call(_auth(secret="sai-secret")) == 401
    assert call(_auth(exp_offset=-10)) == 401
    assert call(_auth(alg="none")) == 401
    assert call(_auth(roles=("BUSINESS",))) == 403
    assert call(_auth(roles=("DISPATCHER",))) == 403
    assert call(_auth(roles=("DRIVER",))) == 403
    assert call(_auth(roles=("SUPER_ADMIN",))) == 200
    assert call(_auth(roles=("ROLE_SUPER_ADMIN",), alg="HS512")) == 200


def test_missing_jwt_secret_fails_closed(api, monkeypatch):
    client, _ = api
    monkeypatch.delenv("JWT_SECRET")

    response = client.get("/api/v1/pricing/admin/config", headers=_auth())

    assert response.status_code == 503


def test_get_shows_effective_defaults_and_origin(api):
    client, _ = api

    data = client.get("/api/v1/pricing/admin/config", headers=_auth()).json()["data"]

    assert data["effective"] == data["defaults"] == DEFAULTS.to_dict()
    assert data["overridden"] is False and data["version"] == 0
    assert data["overrideError"] is None
    assert data["limits"]["maxBaseFare"] == 1_000_000


def test_put_applies_to_new_quotes_immediately(api):
    client, _ = api
    table = _table(baseFare=20000, ratePerKm=3000, peakWindows=[])

    response = client.put(
        "/api/v1/pricing/admin/config",
        headers=_auth(display_name="Nguyễn Quản Trị"),
        json={"config": table, "expectedVersion": 0, "reason": "  Điều chỉnh quý 4  "},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["changed"] is True
    assert body["data"]["overridden"] is True and body["data"]["version"] == 1
    assert body["data"]["updatedByName"] == "Nguyễn Quản Trị"
    estimate = client.post(
        "/api/v1/pricing/estimate", json={"distance_km": 10, "duration_minutes": 20}
    ).json()
    assert estimate["estimated_price"] == 50000
    assert client.get("/api/v1/pricing/config").json()["data"]["baseFare"] == 20000

    history = client.get("/api/v1/pricing/admin/history", headers=_auth()).json()["data"]
    assert history[0]["reason"] == "Điều chỉnh quý 4"
    assert history[0]["changedByName"] == "Nguyễn Quản Trị"


def test_an_invalid_put_is_400_and_never_persisted(api, tmp_path):
    client, provider = api

    response = client.put(
        "/api/v1/pricing/admin/config",
        headers=_auth(),
        json={"config": _table(expressMultiplier=0), "expectedVersion": 0},
    )

    assert response.status_code == 400
    assert response.json()["detail"]["field"] == "expressMultiplier"
    assert "Hệ số EXPRESS" in response.json()["detail"]["message"]
    assert not (tmp_path / "pricing_admin.json").exists()
    assert provider.current() == DEFAULTS


@pytest.mark.parametrize(
    "body",
    [
        {"config": DEFAULTS.to_dict()},                                  # thiếu expectedVersion
        {"config": DEFAULTS.to_dict(), "expectedVersion": "0"},
        {"config": DEFAULTS.to_dict(), "expectedVersion": 0, "reason": "x" * 201},
        {"expectedVersion": 0},                                          # thiếu config
    ],
)
def test_a_put_without_required_fields_is_400(api, body):
    client, _ = api

    assert client.put("/api/v1/pricing/admin/config", headers=_auth(), json=body).status_code == 400


def test_a_put_on_a_stale_version_is_409(api):
    client, provider = api
    _save(provider, _table(baseFare=12000))

    response = client.put(
        "/api/v1/pricing/admin/config",
        headers=_auth(),
        json={"config": _table(baseFare=13000), "expectedVersion": 0},
    )

    assert response.status_code == 409
    assert provider.current().base_fare == Decimal("12000")


def test_reset_endpoint_restores_defaults(api):
    client, provider = api
    _save(provider, _table(baseFare=12000))

    response = client.post(
        "/api/v1/pricing/admin/config/reset", headers=_auth(), json={"expectedVersion": 1}
    )

    assert response.status_code == 200
    assert response.json()["changed"] is True
    assert response.json()["data"]["effective"] == DEFAULTS.to_dict()
    assert provider.current() == DEFAULTS


def test_preview_compares_current_and_proposed_without_saving(api, tmp_path):
    client, provider = api

    response = client.post(
        "/api/v1/pricing/admin/preview",
        headers=_auth(),
        json={"config": _table(baseFare=20000)},
    )

    assert response.status_code == 200
    rows = response.json()["data"]["rows"]
    # Mẫu mặc định = ví dụ của báo cáo tuần: 8 km lúc 11h, 18h, EXPRESS 18h, 18h mưa + thiếu xe.
    assert [row["current"]["shippingFee"] for row in rows] == [26000, 39000, 59000, 47000]
    # Cước mở cửa 20.000: 36.000 lúc 11h, 54.000 lúc 18h (36.000 × 1,5).
    assert rows[0]["proposed"]["shippingFee"] == 36000 and rows[0]["difference"] == 10000
    assert rows[1]["proposed"]["shippingFee"] == 54000
    assert rows[1]["current"]["isPeakTime"] is True
    assert provider.snapshot().version == 0
    assert not (tmp_path / "pricing_admin.json").exists()


def test_preview_rejects_an_invalid_proposal_like_save_does(api):
    client, _ = api

    response = client.post(
        "/api/v1/pricing/admin/preview",
        headers=_auth(),
        json={"config": _table(maxSurgeMultiplier=0.5)},
    )

    assert response.status_code == 400
    assert response.json()["detail"]["field"] == "maxSurgeMultiplier"


def test_preview_accepts_custom_samples(api):
    client, _ = api

    response = client.post(
        "/api/v1/pricing/admin/preview",
        headers=_auth(),
        json={"samples": [{"distanceKm": 15, "serviceType": "EXPRESS", "hour": 11}]},
    )

    row = response.json()["data"]["rows"][0]
    # (10.000 + 15 × 2.000) × 1,5 = 60.000; không gửi config thì không có cột đề xuất.
    assert row["current"]["shippingFee"] == 60000
    assert row["proposed"] is None and row["difference"] is None


@pytest.mark.parametrize(
    "sample",
    [
        {"distanceKm": -1},
        {"distanceKm": 5, "hour": 24},
        {"distanceKm": 5, "serviceType": "SAME_DAY"},
        {"distanceKm": 5, "rainMmPerHour": -2},
    ],
)
def test_preview_rejects_bad_samples(api, sample):
    client, _ = api

    response = client.post(
        "/api/v1/pricing/admin/preview", headers=_auth(), json={"samples": [sample]}
    )

    assert response.status_code == 400
