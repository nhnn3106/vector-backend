"""Phát thông báo đổi bảng giá và tự áp dụng lịch thay đổi khi tới hạn.

Job nền chạy trong process ai-routing (một worker uvicorn), mỗi
``PRICING_JOB_INTERVAL_SECONDS`` giây (mặc định 60) và ngay sau mỗi lần admin hẹn /
huỷ lịch:

1. ``provider.apply_due()`` — lịch đã tới giờ thì ghi hẳn thành bảng giá đang
   áp dụng (báo giá thì đã theo giá mới ngay từ đúng giờ, xem
   ``PricingConfigProvider._load_with_state``).
2. Phát event ``pricing.change.notice`` lên exchange ``vector.events`` cho mọi
   mốc chưa phát (vừa hẹn, nhắc trước, đã áp dụng, đã huỷ). Phát xong mới đánh
   dấu đã gửi, nên RabbitMQ lỗi thì lần chạy sau gửi lại; bên nhận chống trùng
   bằng ``eventId`` (= mã lịch + mốc).

order-service nghe event này, chọn người nhận (DN không khoá, tài xế đã duyệt)
và soạn nội dung theo hạng của từng người — service này không biết hạng.
"""

import json
import logging
import os
import threading
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional

from app.config.pricing_admin import parse_admin_config
from app.config.pricing_config import PricingConfig, PricingConfigError
from app.services.pricing_override_store import PricingConfigProvider, PricingStoreError
from app.services.pricing_service import PricingService

logger = logging.getLogger(__name__)

EXCHANGE = "vector.events"
ROUTING_KEY = "pricing.change.notice"
JOB_INTERVAL_ENV = "PRICING_JOB_INTERVAL_SECONDS"

#: Tuyến mẫu đưa vào thông báo (8 km — cùng ví dụ với trang admin).
NOTICE_SAMPLES: List[Dict[str, Any]] = [
    {"label": "Tuyến 8 km, STANDARD, giờ thường (11h)", "distanceKm": 8, "serviceType": "STANDARD", "hour": 11},
    {"label": "Tuyến 8 km, STANDARD, giờ cao điểm (18h)", "distanceKm": 8, "serviceType": "STANDARD", "hour": 18},
    {"label": "Tuyến 8 km, EXPRESS, giờ thường (11h)", "distanceKm": 8, "serviceType": "EXPRESS", "hour": 11},
]


def sample_price(config: PricingConfig, sample: Dict[str, Any]) -> int:
    """Phí ship của một tuyến mẫu (không mưa, không phụ phí cung – cầu)."""
    at = datetime(2026, 1, 5, sample["hour"], 0, tzinfo=PricingService.LOCAL_TIMEZONE)
    estimate = PricingService(config=config).estimate_price(
        distance_km=sample["distanceKm"],
        duration_minutes=0,
        service_type=sample["serviceType"],
        demand_ratio=None,
        rain_mm_per_hour=None,
        now=at,
    )
    return int(estimate.estimated_price)


def _config_of(table: Optional[Dict[str, Any]], fallback: PricingConfig) -> PricingConfig:
    if table is None:
        return fallback
    try:
        return parse_admin_config(table)
    except PricingConfigError:
        return fallback


def build_notice(record: Dict[str, Any], stage: str, defaults: PricingConfig) -> Dict[str, Any]:
    """Event gửi order-service cho một mốc của một lịch thay đổi."""
    before = _config_of(record.get("before"), defaults)
    after = _config_of(record.get("after"), defaults)
    return {
        "eventId": "{}:{}".format(record["id"], stage),
        "stage": stage,
        "scheduleId": record["id"],
        "action": record.get("action"),
        "effectiveAt": record.get("effectiveAt"),
        "createdAt": record.get("createdAt"),
        "reason": record.get("reason"),
        "cancelReason": record.get("cancelReason"),
        "replacedBy": record.get("replacedBy"),
        "changes": record.get("changes") or [],
        "before": record.get("before"),
        "after": record.get("after"),
        "samples": [
            {
                "label": sample["label"],
                "distanceKm": sample["distanceKm"],
                "serviceType": sample["serviceType"],
                "hour": sample["hour"],
                "before": sample_price(before, sample),
                "after": sample_price(after, sample),
            }
            for sample in NOTICE_SAMPLES
        ],
    }


class RabbitPublisher:
    """Phát JSON lên ``vector.events``; mỗi lần một kết nối (event hiếm, không cần giữ kết nối)."""

    def __init__(self, env: Optional[dict] = None):
        source = os.environ if env is None else env
        self.host = (source.get("RABBITMQ_HOST") or "").strip()
        self.port = int(source.get("RABBITMQ_PORT") or 5672)
        self.username = source.get("RABBITMQ_USERNAME") or "guest"
        self.password = source.get("RABBITMQ_PASSWORD") or "guest"

    @property
    def enabled(self) -> bool:
        return bool(self.host)

    def publish(self, routing_key: str, payload: Dict[str, Any]) -> None:
        import pika  # nhập muộn: test không cần RabbitMQ

        parameters = pika.ConnectionParameters(
            host=self.host,
            port=self.port,
            credentials=pika.PlainCredentials(self.username, self.password),
            connection_attempts=1,
            socket_timeout=5,
            blocked_connection_timeout=5,
        )
        connection = pika.BlockingConnection(parameters)
        try:
            channel = connection.channel()
            channel.exchange_declare(exchange=EXCHANGE, exchange_type="topic", durable=True)
            channel.basic_publish(
                exchange=EXCHANGE,
                routing_key=routing_key,
                body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                properties=pika.BasicProperties(
                    content_type="application/json", delivery_mode=2, message_id=payload.get("eventId")
                ),
            )
        finally:
            connection.close()


class PricingChangeJob:
    """Áp dụng lịch tới hạn + phát thông báo còn nợ. ``run_once`` an toàn khi gọi lặp."""

    def __init__(
        self,
        provider: PricingConfigProvider,
        publish: Optional[Callable[[str, Dict[str, Any]], None]] = None,
        interval_seconds: Optional[float] = None,
    ):
        self.provider = provider
        if publish is None:
            publisher = RabbitPublisher()
            publish = publisher.publish if publisher.enabled else None
        self._publish = publish
        self.interval = interval_seconds or float(os.environ.get(JOB_INTERVAL_ENV) or 60)
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._run_lock = threading.Lock()
        self._thread: Optional[threading.Thread] = None
        self._warned_disabled = False

    def run_once(self) -> int:
        """Một lượt; trả về số thông báo đã phát."""
        with self._run_lock:
            try:
                self.provider.apply_due()
            except PricingStoreError as error:
                logger.error("[PRICING] Không áp dụng được lịch tới hạn: %s", error)
            sent = 0
            for record, stage in self.provider.pending_notices():
                if self._publish is None:
                    if not self._warned_disabled:
                        logger.warning("[PRICING] Chưa cấu hình RABBITMQ_HOST: thông báo đổi giá đang chờ, chưa gửi.")
                        self._warned_disabled = True
                    break
                try:
                    self._publish(ROUTING_KEY, build_notice(record, stage, self.provider.defaults))
                except Exception as error:  # noqa: BLE001 — lỗi mạng/broker: lần sau gửi lại
                    logger.warning("[PRICING] Phát thông báo %s/%s lỗi, sẽ thử lại: %s", record["id"], stage, error)
                    break
                self.provider.mark_notice_sent(record["id"], stage)
                sent += 1
                logger.info("[PRICING] Đã phát thông báo %s cho lịch %s.", stage, record["id"])
            return sent

    def trigger(self) -> None:
        """Chạy sớm lượt kế tiếp (sau khi admin hẹn/huỷ lịch)."""
        self._wake.set()

    def start(self) -> None:
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="pricing-change-job", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.run_once()
            except Exception:  # noqa: BLE001 — job nền không được chết
                logger.exception("[PRICING] Lượt job đổi bảng giá lỗi.")
            self._wake.wait(self.interval)
            self._wake.clear()


_job: Optional[PricingChangeJob] = None
_job_lock = threading.Lock()


def get_pricing_job() -> Optional[PricingChangeJob]:
    return _job


def start_pricing_job(provider: PricingConfigProvider) -> PricingChangeJob:
    global _job
    with _job_lock:
        if _job is None:
            _job = PricingChangeJob(provider)
            _job.start()
        return _job
