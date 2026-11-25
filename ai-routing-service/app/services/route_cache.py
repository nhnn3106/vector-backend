"""Bộ nhớ đệm Redis cho quãng đường/thời gian của báo giá.

Kiểm thử tải lần 4 (11/11/2026): báo giá p95 17 s vì mỗi lần báo giá đều hỏi OSRM
trong lúc OSRM bị bài toán VRP chiếm CPU. Doanh nghiệp thường báo giá lại nhiều lần
cùng một cặp địa chỉ (sổ địa chỉ, đổi kiện hàng, đổi dịch vụ), nên nhớ kết quả tuyến
theo cặp toạ độ. Chỉ nhớ quãng đường + thời gian — KHÔNG nhớ giá: giá còn tuỳ giờ cao
điểm, cung – cầu, mưa và bảng giá hiện hành, vẫn tính lại mỗi lần.

Redis tắt/lỗi/chưa cài thư viện thì luôn hỏi OSRM như trước.

Kiểm thử tải 24/11/2026 (giữ 2 EC2): khoá làm tròn 4 chữ số (~11 m) để các địa chỉ
sát nhau dùng chung kết quả; TTL mặc định 30 phút vì quãng đường hầu như không đổi.
Quãng đường ƯỚC TÍNH (OSRM chậm, xem routes.quote_pricing) chỉ nhớ ngắn
(QUOTE_ESTIMATE_CACHE_TTL_SEC) để lượt sau lấy lại được số OSRM thật.
"""
import json
import logging
import os
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

try:  # redis-py có sẵn asyncio; thiếu thư viện thì tắt cache.
    import redis.asyncio as redis_asyncio
except ImportError:  # pragma: no cover - phụ thuộc môi trường
    redis_asyncio = None

KEY_PREFIX = "pricing:route:v2:"


def _env_seconds(name: str, default: int) -> int:
    try:
        return max(0, int(os.getenv(name, str(default))))
    except ValueError:
        return default


def _ttl_seconds() -> int:
    return _env_seconds("QUOTE_ROUTE_CACHE_TTL_SEC", 1800)


def _estimate_ttl_seconds() -> int:
    return _env_seconds("QUOTE_ESTIMATE_CACHE_TTL_SEC", 60)


def route_key(coordinates: List[Tuple[float, float]]) -> str:
    """Khoá theo toạ độ làm tròn 4 chữ số (~11 m): cùng địa chỉ hoặc sát nhau là trúng."""
    return KEY_PREFIX + ";".join(f"{lon:.4f},{lat:.4f}" for lon, lat in coordinates)


class RouteSummaryCache:
    def __init__(
        self,
        client: Any = None,
        ttl_seconds: Optional[int] = None,
        estimate_ttl_seconds: Optional[int] = None,
    ):
        self.ttl_seconds = _ttl_seconds() if ttl_seconds is None else ttl_seconds
        self.estimate_ttl_seconds = (
            _estimate_ttl_seconds() if estimate_ttl_seconds is None else estimate_ttl_seconds
        )
        self._client = client if client is not None else self._client_from_env()

    @staticmethod
    def _client_from_env():
        host = os.getenv("REDIS_HOST")
        if not host or redis_asyncio is None:
            return None
        return redis_asyncio.Redis(
            host=host,
            port=int(os.getenv("REDIS_PORT", "6379")),
            password=os.getenv("REDIS_PASSWORD") or None,
            socket_timeout=0.3,
            socket_connect_timeout=0.3,
        )

    @property
    def enabled(self) -> bool:
        return self._client is not None and self.ttl_seconds > 0

    async def get_or_load(
        self,
        coordinates: List[Tuple[float, float]],
        load: Callable[[], Awaitable[Dict[str, Any]]],
    ) -> Dict[str, Any]:
        if not self.enabled:
            return await load()
        key = route_key(coordinates)
        try:
            cached = await self._client.get(key)
            if cached:
                data = json.loads(cached)
                if "distance_km" in data and "duration_minutes" in data:
                    # Số ước tính lấy từ cache vẫn là ước tính.
                    if data.get("source") != "estimate":
                        data["source"] = "cache"
                    return data
        except Exception as error:  # noqa: BLE001 - Redis lỗi không được chặn báo giá
            logger.warning("Quote route cache read failed: %s", error)
            return await load()

        route = await load()
        estimated = route.get("source") == "estimate"
        ttl = self.estimate_ttl_seconds if estimated else self.ttl_seconds
        if ttl <= 0:
            return route
        summary = {
            "distance_km": route["distance_km"],
            "duration_minutes": route["duration_minutes"],
        }
        if estimated:
            summary["source"] = "estimate"
        try:
            await self._client.set(key, json.dumps(summary), ex=ttl)
        except Exception as error:  # noqa: BLE001
            logger.warning("Quote route cache write failed: %s", error)
        return route
