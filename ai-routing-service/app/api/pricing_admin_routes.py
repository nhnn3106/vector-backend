"""API quản trị bảng giá cước — chỉ SUPER_ADMIN (xem ``admin_auth.py``).

Gateway chuyển mọi đường dẫn chứa ``/pricing`` sang service này, nên
``/api/v1/pricing/admin/*`` không cần sửa gateway.

- ``GET  /pricing/admin/config``        bảng giá đang áp dụng + mặc định + ai sửa lần cuối
- ``PUT  /pricing/admin/config``        lưu bảng giá mới (áp dụng ngay cho báo giá mới)
- ``POST /pricing/admin/config/reset``  quay về bảng giá mặc định (biến môi trường)
- ``GET  /pricing/admin/history``       lịch sử thay đổi (ai, lúc nào, cũ → mới)
- ``POST /pricing/admin/preview``       giá mẫu theo bảng giá hiện tại và bảng giá đang nháp

Lỗi kiểm dữ liệu trả 400 với ``detail = {"message", "field"}``; lưu chồng lên
thay đổi của người khác trả 409. Không bao giờ lưu một bảng giá không hợp lệ.
"""

import logging
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query

from app.api.admin_auth import AdminIdentity, require_super_admin
from app.config.pricing_admin import ADMIN_LIMITS, PricingAdminInputError, parse_admin_config
from app.config.pricing_config import PricingConfig, PricingConfigError
from app.services.pricing_override_store import (
    PricingConfigProvider,
    PricingSnapshot,
    PricingStoreError,
    PricingVersionConflict,
    get_pricing_provider,
)
from app.services.pricing_service import PricingService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/pricing/admin")

MAX_REASON_LENGTH = 200
MAX_PREVIEW_SAMPLES = 20
MAX_HISTORY_LIMIT = 200

#: Mẫu mặc định = đúng các ví dụ trong báo cáo (mục 4.2.1): tuyến 8 km.
DEFAULT_PREVIEW_SAMPLES: List[Dict[str, Any]] = [
    {"distanceKm": 8, "serviceType": "STANDARD", "hour": 11, "rainMmPerHour": None, "demandRatio": None},
    {"distanceKm": 8, "serviceType": "STANDARD", "hour": 18, "rainMmPerHour": None, "demandRatio": None},
    {"distanceKm": 8, "serviceType": "EXPRESS", "hour": 18, "rainMmPerHour": None, "demandRatio": None},
    {"distanceKm": 8, "serviceType": "STANDARD", "hour": 18, "rainMmPerHour": 4, "demandRatio": 2},
]


# ---- helpers ------------------------------------------------------------------


def _bad_request(message: str, field: Optional[str] = None) -> HTTPException:
    return HTTPException(status_code=400, detail={"message": message, "field": field})


def _parse_config_or_400(payload: Any) -> PricingConfig:
    try:
        return parse_admin_config(payload)
    except PricingAdminInputError as error:
        raise _bad_request(str(error), error.field) from error
    except PricingConfigError as error:  # phòng xa: mọi lỗi cấu hình đều là 400
        raise _bad_request(str(error)) from error


def _expected_version(payload: Dict[str, Any]) -> int:
    value = payload.get("expectedVersion")
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise _bad_request(
            "Thiếu expectedVersion (phiên bản bảng giá lúc mở trang).", "expectedVersion"
        )
    return value


def _reason(payload: Dict[str, Any]) -> Optional[str]:
    value = payload.get("reason")
    if value is None:
        return None
    if not isinstance(value, str):
        raise _bad_request("Lý do thay đổi phải là chuỗi.", "reason")
    value = value.strip()
    if len(value) > MAX_REASON_LENGTH:
        raise _bad_request(
            "Lý do thay đổi tối đa {} ký tự.".format(MAX_REASON_LENGTH), "reason"
        )
    return value or None


def _config_view(snapshot: PricingSnapshot) -> Dict[str, Any]:
    return {
        "effective": snapshot.effective.to_dict(),
        "defaults": snapshot.defaults.to_dict(),
        "overridden": snapshot.overridden,
        "version": snapshot.version,
        "updatedBy": snapshot.updated_by,
        "updatedByName": snapshot.updated_by_name,
        "updatedAt": snapshot.updated_at,
        "overrideError": snapshot.override_error,
        "limits": ADMIN_LIMITS,
    }


def _store_unavailable(error: PricingStoreError) -> HTTPException:
    logger.error("[PRICING] Không lưu được bảng giá: %s", error)
    return HTTPException(
        status_code=503,
        detail="Không lưu được bảng giá (lỗi ghi tệp trên server). Bảng giá đang áp dụng không đổi.",
    )


def _number(value: Any, field: str, label: str, low: float, high: float, optional: bool) -> Optional[float]:
    if value is None and optional:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        raise _bad_request("{} phải là số trong khoảng {}–{}.".format(label, low, high), field)
    return float(value)


def _parse_sample(sample: Any) -> Dict[str, Any]:
    if not isinstance(sample, dict):
        raise _bad_request("Mỗi mẫu xem trước phải là một đối tượng.", "samples")
    service_type = sample.get("serviceType", "STANDARD")
    if service_type not in ("STANDARD", "EXPRESS"):
        raise _bad_request("serviceType phải là STANDARD hoặc EXPRESS.", "samples")
    hour = sample.get("hour", 11)
    if isinstance(hour, bool) or not isinstance(hour, int) or not 0 <= hour <= 23:
        raise _bad_request("Giờ báo giá phải là số nguyên 0..23.", "samples")
    return {
        "distanceKm": _number(sample.get("distanceKm"), "samples", "Quãng đường (km)", 0, 1000, False),
        "serviceType": service_type,
        "hour": hour,
        "rainMmPerHour": _number(sample.get("rainMmPerHour"), "samples", "Lượng mưa (mm/h)", 0, 500, True),
        "demandRatio": _number(sample.get("demandRatio"), "samples", "Tỉ lệ cầu/cung", 0, 100, True),
    }


def _price(config: PricingConfig, sample: Dict[str, Any]) -> Dict[str, Any]:
    service = PricingService(config=config)
    # Ngày cố định, chỉ giờ là quan trọng (giờ Việt Nam, như lúc báo giá thật).
    at = datetime(2026, 1, 5, sample["hour"], 0, tzinfo=PricingService.LOCAL_TIMEZONE)
    estimate = service.estimate_price(
        distance_km=sample["distanceKm"],
        duration_minutes=0,
        service_type=sample["serviceType"],
        demand_ratio=sample["demandRatio"],
        rain_mm_per_hour=sample["rainMmPerHour"],
        now=at,
    )
    return {
        "shippingFee": estimate.estimated_price,
        "baseFare": estimate.base_fare,
        "distanceFee": estimate.distance_fee,
        "serviceMultiplier": estimate.service_multiplier,
        "surgeMultiplier": estimate.surge_multiplier,
        "isPeakTime": estimate.is_peak_time,
        "peakFee": estimate.peak_fee,
        "rainFee": estimate.rain_fee,
        "demandFee": estimate.demand_fee,
    }


# ---- endpoints ----------------------------------------------------------------


@router.get("/config")
def get_admin_pricing_config(
    _: AdminIdentity = Depends(require_super_admin),
    provider: PricingConfigProvider = Depends(get_pricing_provider),
):
    return {"success": True, "data": _config_view(provider.snapshot())}


@router.put("/config")
def update_admin_pricing_config(
    payload: Dict[str, Any] = Body(...),
    admin: AdminIdentity = Depends(require_super_admin),
    provider: PricingConfigProvider = Depends(get_pricing_provider),
):
    config = _parse_config_or_400(payload.get("config"))
    expected_version = _expected_version(payload)
    reason = _reason(payload)
    try:
        snapshot, changed = provider.save(
            config,
            changed_by=admin.user_id,
            changed_by_name=admin.display_name,
            expected_version=expected_version,
            reason=reason,
        )
    except PricingVersionConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except PricingStoreError as error:
        raise _store_unavailable(error) from error
    if changed:
        logger.warning(
            "[PRICING] %s (%s) đã đổi bảng giá → phiên bản %s: %s",
            admin.display_name or "?", admin.user_id, snapshot.version, snapshot.effective.to_dict(),
        )
    return {"success": True, "changed": changed, "data": _config_view(snapshot)}


@router.post("/config/reset")
def reset_admin_pricing_config(
    payload: Dict[str, Any] = Body(...),
    admin: AdminIdentity = Depends(require_super_admin),
    provider: PricingConfigProvider = Depends(get_pricing_provider),
):
    expected_version = _expected_version(payload)
    reason = _reason(payload)
    try:
        snapshot, changed = provider.reset(
            changed_by=admin.user_id,
            changed_by_name=admin.display_name,
            expected_version=expected_version,
            reason=reason,
        )
    except PricingVersionConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except PricingStoreError as error:
        raise _store_unavailable(error) from error
    if changed:
        logger.warning(
            "[PRICING] %s (%s) đã khôi phục bảng giá mặc định → phiên bản %s",
            admin.display_name or "?", admin.user_id, snapshot.version,
        )
    return {"success": True, "changed": changed, "data": _config_view(snapshot)}


@router.get("/history")
def get_admin_pricing_history(
    limit: int = Query(default=50, ge=1, le=MAX_HISTORY_LIMIT),
    _: AdminIdentity = Depends(require_super_admin),
    provider: PricingConfigProvider = Depends(get_pricing_provider),
):
    try:
        entries = provider.history(limit)
    except PricingStoreError as error:
        logger.error("[PRICING] Không đọc được lịch sử bảng giá: %s", error)
        raise HTTPException(
            status_code=503, detail="Không đọc được lịch sử bảng giá (tệp trên server bị lỗi)."
        ) from error
    return {"success": True, "data": entries}


@router.post("/preview")
def preview_admin_pricing(
    payload: Optional[Dict[str, Any]] = Body(default=None),
    _: AdminIdentity = Depends(require_super_admin),
    provider: PricingConfigProvider = Depends(get_pricing_provider),
):
    """Giá mẫu theo bảng giá đang áp dụng và (nếu gửi ``config``) bảng giá đề xuất.

    Không lưu gì. Bảng giá đề xuất sai thì trả 400 y như khi lưu, nên trang admin
    dùng luôn endpoint này để báo lỗi trong lúc đang nhập.
    """
    payload = payload or {}
    proposed_payload = payload.get("config")
    proposed = None if proposed_payload is None else _parse_config_or_400(proposed_payload)

    raw_samples = payload.get("samples")
    if raw_samples is None:
        raw_samples = DEFAULT_PREVIEW_SAMPLES
    if not isinstance(raw_samples, list) or not 1 <= len(raw_samples) <= MAX_PREVIEW_SAMPLES:
        raise _bad_request(
            "samples phải là danh sách 1–{} mẫu.".format(MAX_PREVIEW_SAMPLES), "samples"
        )
    samples = [_parse_sample(sample) for sample in raw_samples]

    current = provider.current()
    rows = []
    for sample in samples:
        before = _price(current, sample)
        after = _price(proposed, sample) if proposed is not None else None
        rows.append(
            {
                "sample": sample,
                "current": before,
                "proposed": after,
                "difference": None if after is None else after["shippingFee"] - before["shippingFee"],
            }
        )
    return {"success": True, "data": {"rows": rows}}
