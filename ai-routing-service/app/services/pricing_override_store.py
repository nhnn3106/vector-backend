"""Bảng giá admin sửa trên web, chồng lên bảng giá mặc định từ biến môi trường.

Thứ tự ưu tiên:

1. Bảng giá admin đã lưu (nếu có và hợp lệ).
2. Bảng giá từ biến môi trường ``PRICING_*`` (xem ``pricing_config.py``) — vẫn
   là mặc định, và vẫn làm service không khởi động được nếu sai.

**Lưu ở đâu.** Một tệp JSON (``PRICING_OVERRIDE_FILE``, mặc định
``<service>/data/pricing_admin.json``) nằm trên docker volume riêng của
ai-routing-service, nên build lại / khởi động lại container không mất. Service
này không có DB nào khác; thêm Postgres hay Redis chỉ để giữ một bảng giá vài
trăm byte là không đáng. Tệp được ghi nguyên khối (ghi tệp tạm rồi
``os.replace``), bảng giá và lịch sử nằm chung một tệp nên không bao giờ lệch
nhau.

**Áp dụng ngay.** Mỗi lần tính giá chỉ ``os.stat`` tệp; tệp đổi (do chính
process này hay một worker khác ghi) thì đọc lại. Không có cache hết hạn theo
thời gian nên không có khoảng "đã lưu mà báo giá vẫn theo giá cũ".

**Không bao giờ làm sập báo giá.** Tệp hỏng hay bảng giá đã lưu không còn hợp
lệ (ví dụ giới hạn kiểm bị siết sau này) thì quay về bảng giá mặc định, ghi log
ERROR và báo lỗi lên trang admin — không ném lỗi ra API báo giá.

**Đổi giá phải hẹn trước.** Admin không sửa thẳng bảng giá đang áp dụng mà tạo
một *lịch thay đổi* (``schedule_change``) có ngày áp dụng sớm nhất là hôm nay
(giờ VN) + ``PRICING_NOTICE_DAYS`` ngày (mặc định 30), để doanh nghiệp và tài xế
được báo trước. Mỗi lúc chỉ có một lịch đang chờ; tạo lịch mới thì lịch cũ bị
huỷ. Tới giờ áp dụng, báo giá dùng ngay bảng giá mới (tính thuần từ tệp, không
chờ ai ghi), rồi job nền (``pricing_change_notices.py``) ghi hẳn vào tệp
(``apply_due``) và phát thông báo các mốc: vừa hẹn, nhắc trước
``PRICING_REMINDER_DAYS`` ngày, đã áp dụng, đã huỷ.

**Đơn đã chốt giá không bị ảnh hưởng.** Service này chỉ tính giá cho lần báo giá
mới. order-service lưu từng báo giá (``pricing_quotes``, giữ 10 phút) và số tiền
trên đơn; tạo đơn bằng ``quoteId`` dùng đúng số đã lưu, không gọi lại đây.
"""

import json
import logging
import os
import tempfile
import threading
import uuid
import copy
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.config.pricing_admin import diff_configs, parse_admin_config
from app.config.pricing_config import PricingConfig, PricingConfigError, load_pricing_config

logger = logging.getLogger(__name__)

OVERRIDE_FILE_ENV = "PRICING_OVERRIDE_FILE"
DEFAULT_OVERRIDE_FILE = Path(__file__).resolve().parents[2] / "data" / "pricing_admin.json"
SCHEMA_VERSION = 1
#: Lịch sử giữ tối đa chừng này lần đổi gần nhất để tệp không phình mãi.
MAX_HISTORY_ENTRIES = 500

ACTION_UPDATE = "UPDATE"
ACTION_RESET = "RESET"
ACTION_SCHEDULE = "SCHEDULE"
ACTION_CANCEL = "CANCEL"

STATUS_SCHEDULED = "SCHEDULED"
STATUS_APPLIED = "APPLIED"
STATUS_CANCELED = "CANCELED"

#: Các mốc gửi thông báo của một lịch thay đổi.
STAGE_SCHEDULED = "SCHEDULED"
STAGE_REMINDER = "REMINDER"
STAGE_APPLIED = "APPLIED"
STAGE_CANCELED = "CANCELED"

NOTICE_DAYS_ENV = "PRICING_NOTICE_DAYS"
REMINDER_DAYS_ENV = "PRICING_REMINDER_DAYS"
DEFAULT_NOTICE_DAYS = 30
DEFAULT_REMINDER_DAYS = 7
MAX_SCHEDULE_ENTRIES = 100
#: Ngày áp dụng tính theo giờ Việt Nam (00:00 VN).
VN_TIMEZONE = timezone(timedelta(hours=7), name="Asia/Ho_Chi_Minh")


class PricingStoreError(RuntimeError):
    """Không đọc/ghi được tệp bảng giá."""


class PricingScheduleError(ValueError):
    """Lịch thay đổi không hợp lệ (ngày quá sớm, không có gì thay đổi, lịch không tồn tại…)."""

    def __init__(self, message: str, field: Optional[str] = None):
        super().__init__(message)
        self.field = field


class PricingVersionConflict(RuntimeError):
    """Bảng giá đã bị đổi kể từ lúc admin mở trang (hai người sửa cùng lúc)."""

    def __init__(self, expected: int, actual: int):
        super().__init__(
            "Bảng giá vừa được thay đổi bởi người khác (phiên bản {} → {}). "
            "Tải lại trang để xem bảng giá mới nhất trước khi sửa.".format(expected, actual)
        )
        self.expected = expected
        self.actual = actual


def _empty_state() -> Dict[str, Any]:
    return {"schemaVersion": SCHEMA_VERSION, "version": 0, "override": None, "history": [], "schedules": []}


def _utc_now_iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_instant(value: Any) -> Optional[datetime]:
    """ISO-8601 có múi giờ → datetime; sai/thiếu múi giờ → None."""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def _days_from_env(source, name: str, default: int) -> int:
    raw = (source.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise PricingConfigError("{} phải là số nguyên ngày, nhận được {!r}.".format(name, raw)) from error
    if value < 0:
        raise PricingConfigError("{} không được âm.".format(name))
    return value


class PricingOverrideStore:
    """Đọc/ghi tệp JSON chứa bảng giá admin và lịch sử thay đổi."""

    def __init__(self, path):
        self.path = Path(path)

    def signature(self) -> Optional[Tuple]:
        """Dấu vết rẻ để biết tệp đã đổi chưa; None = chưa có tệp."""
        try:
            stat = os.stat(self.path)
        except FileNotFoundError:
            return None
        except OSError as error:
            return ("unreadable", str(error))
        return (stat.st_ino, stat.st_mtime_ns, stat.st_size)

    def read(self) -> Dict[str, Any]:
        try:
            text = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return _empty_state()
        except OSError as error:
            raise PricingStoreError("Không đọc được {}: {}".format(self.path, error)) from error
        try:
            state = json.loads(text)
        except ValueError as error:
            raise PricingStoreError("Tệp {} không phải JSON hợp lệ: {}".format(self.path, error)) from error
        if (
            not isinstance(state, dict)
            or isinstance(state.get("version"), bool)
            or not isinstance(state.get("version"), int)
            or not isinstance(state.get("history", []), list)
            or not (state.get("override") is None or isinstance(state.get("override"), dict))
        ):
            raise PricingStoreError("Tệp {} sai cấu trúc.".format(self.path))
        state.setdefault("history", [])
        if not isinstance(state.setdefault("schedules", []), list):
            raise PricingStoreError("Tệp {} sai cấu trúc (schedules).".format(self.path))
        return state

    def write(self, state: Dict[str, Any]) -> None:
        """Ghi nguyên khối: hoặc tệp cũ, hoặc tệp mới — không bao giờ nửa vời."""
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd, temp_path = tempfile.mkstemp(
                prefix=".{}.".format(self.path.name), suffix=".tmp", dir=str(self.path.parent)
            )
        except OSError as error:
            raise PricingStoreError("Không tạo được tệp tạm cạnh {}: {}".format(self.path, error)) from error
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(state, handle, ensure_ascii=False, indent=2)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, self.path)
        except OSError as error:
            try:
                os.unlink(temp_path)
            except OSError:
                pass
            raise PricingStoreError("Không ghi được {}: {}".format(self.path, error)) from error

    def quarantine(self, now: datetime) -> Optional[Path]:
        """Đổi tên tệp hỏng sang ``*.corrupt-<thời điểm>`` để không ghi đè mất dấu vết."""
        target = self.path.with_name(
            "{}.corrupt-{}".format(self.path.name, now.strftime("%Y%m%dT%H%M%S"))
        )
        try:
            os.replace(self.path, target)
        except FileNotFoundError:
            return None
        except OSError as error:
            raise PricingStoreError("Không cất được tệp hỏng {}: {}".format(self.path, error)) from error
        return target


@dataclass(frozen=True)
class PricingSnapshot:
    """Bảng giá đang áp dụng và nguồn gốc của nó."""

    effective: PricingConfig
    defaults: PricingConfig
    #: True = bảng giá admin đã lưu đang được áp dụng.
    overridden: bool
    #: Số lần đã đổi (0 = chưa từng đổi); dùng để chặn hai người sửa đè nhau.
    version: int
    updated_by: Optional[str] = None
    updated_by_name: Optional[str] = None
    updated_at: Optional[str] = None
    #: Có giá trị khi bảng giá admin đã lưu không dùng được (đang tạm dùng mặc định).
    override_error: Optional[str] = None
    #: Lịch thay đổi đang chờ (bản sao thô từ tệp), None nếu không có.
    pending: Optional[Dict[str, Any]] = None
    #: Lúc bảng giá đang áp dụng sẽ tự đổi (= ngày áp dụng của lịch đang chờ).
    switch_at: Optional[datetime] = None


class PricingConfigProvider:
    """Trả về bảng giá đang áp dụng cho mỗi lần báo giá."""

    def __init__(
        self,
        defaults: PricingConfig,
        store: PricingOverrideStore,
        clock: Optional[Callable[[], datetime]] = None,
        notice_days: int = DEFAULT_NOTICE_DAYS,
        reminder_days: int = DEFAULT_REMINDER_DAYS,
    ):
        self.defaults = defaults
        self.store = store
        self.notice_days = notice_days
        self.reminder_days = reminder_days
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._lock = threading.RLock()
        self._signature: Any = object()  # khác mọi giá trị thật → lần đầu luôn đọc
        self._snapshot: Optional[PricingSnapshot] = None

    @classmethod
    def from_environment(cls, env: Optional[dict] = None) -> "PricingConfigProvider":
        """Bảng giá mặc định đọc từ biến môi trường — sai thì ném lỗi như trước giờ."""
        source = os.environ if env is None else env
        defaults = load_pricing_config(env=env)
        path = (source.get(OVERRIDE_FILE_ENV) or "").strip() or DEFAULT_OVERRIDE_FILE
        return cls(
            defaults,
            PricingOverrideStore(path),
            notice_days=_days_from_env(source, NOTICE_DAYS_ENV, DEFAULT_NOTICE_DAYS),
            reminder_days=_days_from_env(source, REMINDER_DAYS_ENV, DEFAULT_REMINDER_DAYS),
        )

    def now(self) -> datetime:
        return self._clock()

    # ---- đọc -----------------------------------------------------------------

    def current(self) -> PricingConfig:
        return self.snapshot().effective

    def snapshot(self) -> PricingSnapshot:
        signature = self.store.signature()
        with self._lock:
            cached = self._snapshot
            if (
                cached is None
                or signature != self._signature
                or (cached.switch_at is not None and self._clock() >= cached.switch_at)
            ):
                self._snapshot = self._load()
                self._signature = signature
            return self._snapshot

    def schedules(self, limit: int = 50) -> List[Dict[str, Any]]:
        """Các lịch thay đổi gần nhất, mới nhất trước."""
        entries = self.store.read().get("schedules", [])
        return list(reversed(entries[-limit:])) if limit > 0 else []

    def minimum_effective_at(self) -> datetime:
        """Ngày áp dụng sớm nhất được phép: 00:00 (giờ VN) hôm nay + ``notice_days`` ngày."""
        today = self._clock().astimezone(VN_TIMEZONE).replace(hour=0, minute=0, second=0, microsecond=0)
        return today + timedelta(days=self.notice_days)

    def history(self, limit: int = 50) -> List[Dict[str, Any]]:
        """Các lần đổi gần nhất, mới nhất trước."""
        entries = self.store.read().get("history", [])
        return list(reversed(entries[-limit:])) if limit > 0 else []

    def _load(self) -> PricingSnapshot:
        snapshot, _ = self._load_with_state()
        return snapshot

    def _load_with_state(self) -> Tuple[PricingSnapshot, Optional[Dict[str, Any]]]:
        """Như ``_load_base`` nhưng tính cả lịch đang chờ: tới giờ thì dùng luôn bảng giá mới."""
        snapshot, state = self._load_base()
        if state is None:
            return snapshot, state
        scheduled = _scheduled(state)
        if scheduled is None:
            return snapshot, state
        effective_at = parse_instant(scheduled.get("effectiveAt"))
        if effective_at is None:
            logger.error("[PRICING] Lịch thay đổi %s có ngày áp dụng hỏng, bỏ qua.", scheduled.get("id"))
            return snapshot, state
        if self._clock() < effective_at:
            return replace(snapshot, pending=copy.deepcopy(scheduled), switch_at=effective_at), state
        # Đã tới giờ nhưng job nền chưa ghi: báo giá vẫn theo bảng giá mới ngay.
        try:
            due = parse_admin_config(scheduled["config"]) if scheduled.get("config") is not None else self.defaults
        except PricingConfigError as error:
            logger.error("[PRICING] Lịch thay đổi %s không hợp lệ, giữ bảng giá cũ: %s", scheduled.get("id"), error)
            return snapshot, state
        return (
            replace(
                snapshot,
                effective=due,
                overridden=scheduled.get("config") is not None,
                updated_by=scheduled.get("createdBy"),
                updated_by_name=scheduled.get("createdByName"),
                updated_at=scheduled.get("effectiveAt"),
                override_error=None,
            ),
            state,
        )

    def _load_base(self) -> Tuple[PricingSnapshot, Optional[Dict[str, Any]]]:
        """Đọc tệp; trả về (snapshot, state thô) — state None nghĩa là tệp hỏng."""
        try:
            state = self.store.read()
        except PricingStoreError as error:
            logger.error(
                "[PRICING] KHÔNG đọc được bảng giá admin, đang dùng bảng giá mặc định "
                "(biến môi trường) cho mọi báo giá mới: %s",
                error,
            )
            return (
                PricingSnapshot(
                    effective=self.defaults,
                    defaults=self.defaults,
                    overridden=False,
                    version=0,
                    override_error="Không đọc được tệp bảng giá đã lưu ({}). "
                    "Đang tạm dùng bảng giá mặc định.".format(error),
                ),
                None,
            )

        override = state.get("override")
        version = state["version"]
        if override is None:
            return (
                PricingSnapshot(
                    effective=self.defaults, defaults=self.defaults, overridden=False, version=version
                ),
                state,
            )

        meta = {
            "updated_by": override.get("updatedBy"),
            "updated_by_name": override.get("updatedByName"),
            "updated_at": override.get("updatedAt"),
        }
        try:
            config = parse_admin_config(override.get("config"))
        except PricingConfigError as error:
            logger.error(
                "[PRICING] Bảng giá admin đã lưu (phiên bản %s) KHÔNG hợp lệ, đang dùng bảng giá "
                "mặc định (biến môi trường) cho mọi báo giá mới: %s",
                version,
                error,
            )
            return (
                PricingSnapshot(
                    effective=self.defaults,
                    defaults=self.defaults,
                    overridden=False,
                    version=version,
                    override_error="Bảng giá đã lưu không hợp lệ: {} Đang tạm dùng bảng giá "
                    "mặc định.".format(error),
                    **meta,
                ),
                state,
            )
        return (
            PricingSnapshot(
                effective=config, defaults=self.defaults, overridden=True, version=version, **meta
            ),
            state,
        )

    # ---- ghi -----------------------------------------------------------------

    def save(
        self,
        config: PricingConfig,
        *,
        changed_by: str,
        changed_by_name: Optional[str],
        expected_version: int,
        reason: Optional[str] = None,
    ) -> Tuple[PricingSnapshot, bool]:
        """Lưu bảng giá mới; trả về (snapshot mới, có thay đổi hay không).

        ``config`` phải đã qua ``parse_admin_config`` — hàm này không kiểm lại.
        """
        with self._lock:
            current, state = self._load_with_state()
            self._check_version(current, expected_version)
            if current.override_error is None and config == current.effective:
                return self._remember(current), False

            now = self._clock()
            stored = config.to_dict()
            # Bảng giá trong bộ nhớ phải đúng là bảng giá một worker khác sẽ đọc ra từ tệp.
            effective = parse_admin_config(stored)
            override = {
                "config": stored,
                "updatedBy": changed_by,
                "updatedByName": changed_by_name,
                "updatedAt": _utc_now_iso(now),
            }
            new_state = self._next_state(
                state, current, ACTION_UPDATE, effective, override, changed_by, changed_by_name, reason, now
            )
            self._persist(new_state, state is None, now)
            return self._remember(
                PricingSnapshot(
                    effective=effective,
                    defaults=self.defaults,
                    overridden=True,
                    version=new_state["version"],
                    updated_by=changed_by,
                    updated_by_name=changed_by_name,
                    updated_at=override["updatedAt"],
                )
            ), True

    def reset(
        self,
        *,
        changed_by: str,
        changed_by_name: Optional[str],
        expected_version: int,
        reason: Optional[str] = None,
    ) -> Tuple[PricingSnapshot, bool]:
        """Bỏ bảng giá admin, quay về bảng giá mặc định từ biến môi trường."""
        with self._lock:
            current, state = self._load_with_state()
            self._check_version(current, expected_version)
            if not current.overridden and current.override_error is None:
                return self._remember(current), False

            now = self._clock()
            new_state = self._next_state(
                state, current, ACTION_RESET, self.defaults, None, changed_by, changed_by_name, reason, now
            )
            self._persist(new_state, state is None, now)
            return self._remember(
                PricingSnapshot(
                    effective=self.defaults,
                    defaults=self.defaults,
                    overridden=False,
                    version=new_state["version"],
                )
            ), True

    # ---- lịch thay đổi --------------------------------------------------------

    def schedule_change(
        self,
        config: Optional[PricingConfig],
        effective_at: datetime,
        *,
        changed_by: str,
        changed_by_name: Optional[str],
        expected_version: int,
        reason: str,
    ) -> Tuple[PricingSnapshot, Dict[str, Any]]:
        """Hẹn đổi sang ``config`` (None = về mặc định) từ ``effective_at``.

        Lịch đang chờ (nếu có) bị huỷ và thay bằng lịch này. ``config`` phải đã
        qua ``parse_admin_config``.
        """
        if effective_at.tzinfo is None:
            raise PricingScheduleError("Ngày áp dụng phải có múi giờ.", "effectiveAt")
        with self._lock:
            current, state = self._load_with_state()
            self._check_version(current, expected_version)
            now = self._clock()
            minimum = self.minimum_effective_at()
            if effective_at < minimum or effective_at <= now:
                raise PricingScheduleError(
                    "Ngày áp dụng sớm nhất là {} (báo trước {} ngày).".format(
                        max(minimum, now).astimezone(VN_TIMEZONE).strftime("%d/%m/%Y"), self.notice_days
                    ),
                    "effectiveAt",
                )
            after = self.defaults if config is None else parse_admin_config(config.to_dict())
            if current.override_error is None and after == current.effective:
                raise PricingScheduleError("Bảng giá mới giống hệt bảng giá đang áp dụng, không có gì để đổi.")

            state_for_write = copy.deepcopy(state) if state is not None else _empty_state()
            schedules = state_for_write.setdefault("schedules", [])
            new_id = str(uuid.uuid4())
            stamp = _utc_now_iso(now)
            replaced = _scheduled(state_for_write)
            if replaced is not None:
                replaced.update(
                    status=STATUS_CANCELED,
                    canceledAt=stamp,
                    canceledBy=changed_by,
                    canceledByName=changed_by_name,
                    cancelReason="Thay bằng thay đổi mới hẹn ngày {}.".format(
                        effective_at.astimezone(VN_TIMEZONE).strftime("%d/%m/%Y")
                    ),
                    replacedBy=new_id,
                )
            before_dict, after_dict = current.effective.to_dict(), after.to_dict()
            record = {
                "id": new_id,
                "action": ACTION_RESET if config is None else ACTION_UPDATE,
                "config": None if config is None else after_dict,
                "before": before_dict,
                "after": after_dict,
                "changes": diff_configs(before_dict, after_dict),
                "effectiveAt": _utc_now_iso(effective_at),
                "status": STATUS_SCHEDULED,
                "reason": reason,
                "createdBy": changed_by,
                "createdByName": changed_by_name,
                "createdAt": stamp,
                "replaces": replaced["id"] if replaced is not None else None,
                "notices": {},
            }
            schedules.append(record)
            state_for_write["schedules"] = schedules[-MAX_SCHEDULE_ENTRIES:]
            self._append_event(state_for_write, current, ACTION_SCHEDULE, before_dict, after_dict,
                               changed_by, changed_by_name, reason, now, scheduleId=new_id,
                               effectiveAt=record["effectiveAt"])
            self._persist(state_for_write, state is None, now)
            self._snapshot = None
            return self.snapshot(), copy.deepcopy(record)

    def cancel_schedule(
        self,
        schedule_id: str,
        *,
        changed_by: str,
        changed_by_name: Optional[str],
        expected_version: int,
        reason: str,
    ) -> Tuple[PricingSnapshot, Dict[str, Any]]:
        """Huỷ lịch đang chờ (chưa tới giờ áp dụng)."""
        with self._lock:
            current, state = self._load_with_state()
            self._check_version(current, expected_version)
            if state is None:
                raise PricingScheduleError("Không đọc được tệp bảng giá.")
            state_for_write = copy.deepcopy(state)
            record = _scheduled(state_for_write)
            if record is None or record.get("id") != schedule_id:
                raise PricingScheduleError("Không có lịch thay đổi đang chờ với mã này.", "scheduleId")
            now = self._clock()
            effective_at = parse_instant(record.get("effectiveAt"))
            if effective_at is not None and now >= effective_at:
                raise PricingScheduleError("Lịch này đã tới giờ áp dụng, không huỷ được nữa.", "scheduleId")
            record.update(
                status=STATUS_CANCELED,
                canceledAt=_utc_now_iso(now),
                canceledBy=changed_by,
                canceledByName=changed_by_name,
                cancelReason=reason,
            )
            self._append_event(state_for_write, current, ACTION_CANCEL, record.get("before"), record.get("after"),
                               changed_by, changed_by_name, reason, now, scheduleId=schedule_id,
                               effectiveAt=record.get("effectiveAt"))
            self._persist(state_for_write, False, now)
            self._snapshot = None
            return self.snapshot(), copy.deepcopy(record)

    def apply_due(self) -> Optional[Dict[str, Any]]:
        """Ghi hẳn lịch đã tới giờ thành bảng giá đang áp dụng; trả về lịch vừa áp dụng."""
        with self._lock:
            current, state = self._load_base()
            if state is None:
                return None
            record = _scheduled(state)
            if record is None:
                return None
            effective_at = parse_instant(record.get("effectiveAt"))
            now = self._clock()
            if effective_at is None or now < effective_at:
                return None
            state_for_write = copy.deepcopy(state)
            record = _scheduled(state_for_write)
            config = record.get("config")
            try:
                after = parse_admin_config(config) if config is not None else self.defaults
            except PricingConfigError as error:
                logger.error("[PRICING] Lịch %s không hợp lệ, huỷ thay vì áp dụng: %s", record["id"], error)
                record.update(status=STATUS_CANCELED, canceledAt=_utc_now_iso(now),
                              cancelReason="Bảng giá đã hẹn không còn hợp lệ: {}".format(error))
                self._persist(state_for_write, False, now)
                self._snapshot = None
                return None
            override = None if config is None else {
                "config": after.to_dict(),
                "updatedBy": record.get("createdBy"),
                "updatedByName": record.get("createdByName"),
                "updatedAt": record.get("effectiveAt"),
            }
            action = ACTION_RESET if config is None else ACTION_UPDATE
            record.update(status=STATUS_APPLIED, appliedAt=_utc_now_iso(now))
            new_state = self._next_state(
                state_for_write, current, action, after, override,
                record.get("createdBy"), record.get("createdByName"), record.get("reason"), now,
            )
            new_state["history"][-1]["scheduleId"] = record["id"]
            self._persist(new_state, False, now)
            self._snapshot = None
            logger.warning("[PRICING] Đã áp dụng lịch thay đổi %s → phiên bản %s.", record["id"], new_state["version"])
            return copy.deepcopy(record)

    def pending_notices(self) -> List[Tuple[Dict[str, Any], str]]:
        """Các (lịch, mốc) cần phát thông báo mà chưa phát, theo thứ tự nên gửi."""
        try:
            state = self.store.read()
        except PricingStoreError:
            return []
        now = self._clock()
        reminder = timedelta(days=self.reminder_days)
        result: List[Tuple[Dict[str, Any], str]] = []
        for record in state.get("schedules", []):
            notices = record.get("notices") or {}
            status = record.get("status")
            announced = STAGE_SCHEDULED in notices
            if status == STATUS_CANCELED and not announced:
                continue  # chưa ai được báo lịch này thì cũng không cần báo huỷ
            if not announced:
                result.append((copy.deepcopy(record), STAGE_SCHEDULED))
            effective_at = parse_instant(record.get("effectiveAt"))
            created_at = parse_instant(record.get("createdAt"))
            if (
                status == STATUS_SCHEDULED
                and STAGE_REMINDER not in notices
                and self.reminder_days > 0
                and effective_at is not None
                and created_at is not None
                and effective_at - created_at > reminder
                and effective_at - reminder <= now < effective_at
            ):
                result.append((copy.deepcopy(record), STAGE_REMINDER))
            if status == STATUS_APPLIED and STAGE_APPLIED not in notices:
                result.append((copy.deepcopy(record), STAGE_APPLIED))
            if status == STATUS_CANCELED and STAGE_CANCELED not in notices:
                result.append((copy.deepcopy(record), STAGE_CANCELED))
        return result

    def mark_notice_sent(self, schedule_id: str, stage: str) -> None:
        """Ghi lại đã phát mốc ``stage``; không tăng phiên bản (không đụng tới bảng giá)."""
        with self._lock:
            state = self.store.read()
            for record in state.get("schedules", []):
                if record.get("id") == schedule_id:
                    record.setdefault("notices", {})[stage] = _utc_now_iso(self._clock())
                    self.store.write(state)
                    self._snapshot = None
                    return

    @staticmethod
    def _append_event(state, current, action, before, after, changed_by, changed_by_name, reason, now, **extra):
        """Ghi một dòng lịch sử cho thao tác không đổi bảng giá đang áp dụng (hẹn / huỷ)."""
        version = current.version + 1
        history = state.setdefault("history", [])
        entry = {
            "id": version,
            "action": action,
            "changedBy": changed_by,
            "changedByName": changed_by_name,
            "changedAt": _utc_now_iso(now),
            "reason": reason,
            "before": before,
            "after": after,
            "changes": diff_configs(before or {}, after or {}),
        }
        entry.update(extra)
        history.append(entry)
        state["history"] = history[-MAX_HISTORY_ENTRIES:]
        state["version"] = version
        state["schemaVersion"] = SCHEMA_VERSION

    @staticmethod
    def _check_version(current: PricingSnapshot, expected_version: int) -> None:
        if expected_version != current.version:
            raise PricingVersionConflict(expected_version, current.version)

    @staticmethod
    def _next_state(
        state: Optional[Dict[str, Any]],
        current: PricingSnapshot,
        action: str,
        after: PricingConfig,
        override: Optional[Dict[str, Any]],
        changed_by: str,
        changed_by_name: Optional[str],
        reason: Optional[str],
        now: datetime,
    ) -> Dict[str, Any]:
        history = list((state or {}).get("history", []))
        version = current.version + 1
        before_dict, after_dict = current.effective.to_dict(), after.to_dict()
        history.append(
            {
                "id": version,
                "action": action,
                "changedBy": changed_by,
                "changedByName": changed_by_name,
                "changedAt": _utc_now_iso(now),
                "reason": reason,
                "before": before_dict,
                "after": after_dict,
                "changes": diff_configs(before_dict, after_dict),
            }
        )
        return {
            "schemaVersion": SCHEMA_VERSION,
            "version": version,
            "override": override,
            "history": history[-MAX_HISTORY_ENTRIES:],
            "schedules": list((state or {}).get("schedules", [])),
        }

    def _persist(self, new_state: Dict[str, Any], existing_is_corrupt: bool, now: datetime) -> None:
        if existing_is_corrupt:
            moved_to = self.store.quarantine(now)
            if moved_to is not None:
                logger.error("[PRICING] Đã cất tệp bảng giá hỏng sang %s trước khi ghi mới.", moved_to)
        self.store.write(new_state)

    def _remember(self, snapshot: PricingSnapshot) -> PricingSnapshot:
        self._snapshot = snapshot
        self._signature = self.store.signature()
        return snapshot


def _scheduled(state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Lịch đang chờ (trạng thái SCHEDULED) trong state — tham chiếu thật, không phải bản sao."""
    for record in reversed(state.get("schedules", [])):
        if isinstance(record, dict) and record.get("status") == STATUS_SCHEDULED:
            return record
    return None


_default_provider: Optional[PricingConfigProvider] = None
_default_provider_lock = threading.Lock()


def get_pricing_provider() -> PricingConfigProvider:
    """Provider dùng chung cho cả API báo giá lẫn API quản trị (một process = một provider)."""
    global _default_provider
    with _default_provider_lock:
        if _default_provider is None:
            _default_provider = PricingConfigProvider.from_environment()
        return _default_provider
