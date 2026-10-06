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

**Đơn đã chốt giá không bị ảnh hưởng.** Service này chỉ tính giá cho lần báo giá
mới. order-service lưu từng báo giá (``pricing_quotes``, giữ 10 phút) và số tiền
trên đơn; tạo đơn bằng ``quoteId`` dùng đúng số đã lưu, không gọi lại đây.
"""

import json
import logging
import os
import tempfile
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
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


class PricingStoreError(RuntimeError):
    """Không đọc/ghi được tệp bảng giá."""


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
    return {"schemaVersion": SCHEMA_VERSION, "version": 0, "override": None, "history": []}


def _utc_now_iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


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


class PricingConfigProvider:
    """Trả về bảng giá đang áp dụng cho mỗi lần báo giá."""

    def __init__(
        self,
        defaults: PricingConfig,
        store: PricingOverrideStore,
        clock: Optional[Callable[[], datetime]] = None,
    ):
        self.defaults = defaults
        self.store = store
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
        return cls(defaults, PricingOverrideStore(path))

    # ---- đọc -----------------------------------------------------------------

    def current(self) -> PricingConfig:
        return self.snapshot().effective

    def snapshot(self) -> PricingSnapshot:
        signature = self.store.signature()
        with self._lock:
            if self._snapshot is None or signature != self._signature:
                self._snapshot = self._load()
                self._signature = signature
            return self._snapshot

    def history(self, limit: int = 50) -> List[Dict[str, Any]]:
        """Các lần đổi gần nhất, mới nhất trước."""
        entries = self.store.read().get("history", [])
        return list(reversed(entries[-limit:])) if limit > 0 else []

    def _load(self) -> PricingSnapshot:
        snapshot, _ = self._load_with_state()
        return snapshot

    def _load_with_state(self) -> Tuple[PricingSnapshot, Optional[Dict[str, Any]]]:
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


_default_provider: Optional[PricingConfigProvider] = None
_default_provider_lock = threading.Lock()


def get_pricing_provider() -> PricingConfigProvider:
    """Provider dùng chung cho cả API báo giá lẫn API quản trị (một process = một provider)."""
    global _default_provider
    with _default_provider_lock:
        if _default_provider is None:
            _default_provider = PricingConfigProvider.from_environment()
        return _default_provider
