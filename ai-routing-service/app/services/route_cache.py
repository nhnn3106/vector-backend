"""Bộ nhớ đệm Redis cho quãng đường/thời gian của báo giá.

Kiểm thử tải lần 4 (11/11/2026): báo giá p95 17 s vì mỗi lần báo giá đều hỏi OSRM
trong lúc OSRM bị bài toán VRP chiếm CPU. Doanh nghiệp thường báo giá lại nhiều lần
cùng một cặp địa chỉ (sổ địa chỉ, đổi kiện hàng, đổi dịch vụ), nên nhớ kết quả tuyến
theo cặp toạ độ. Chỉ nhớ quãng đường + thời gian — KHÔNG nhớ giá: giá còn tuỳ giờ cao
điểm, cung – cầu, mưa và bảng giá hiện hành, vẫn tính lại mỗi lần.

Redis tắt/lỗi/chưa cài thư viện thì luôn hỏi OSRM như trước.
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

KEY_PREFIX = "pricing:route:v1:"


def _ttl_seconds() -> int:
    try:
        return max(0, int(os.getenv("QUOTE_ROUTE_CACHE_TTL_SEC", "600")))
    except ValueError:
        return 600


def route_key(coordinates: List[Tuple[float, float]]) -> str:
    """Khoá theo toạ độ làm tròn 5 chữ số (~1 m): cùng địa chỉ là trúng."""
    return KEY_PREFIX + ";".join(f"{lon:.5f},{lat:.5f}" for lon, lat in coordinates)


class RouteSummaryCache:
    def __init__(self, client: Any = None, ttl_seconds: Optional[int] = None):
        self.ttl_seconds = _ttl_seconds() if ttl_seconds is None else ttl_seconds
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
                    return data
        except Exception as error:  # noqa: BLE001 - Redis lỗi không được chặn báo giá
            logger.warning("Quote route cache read failed: %s", error)
            return await load()

        route = await load()
        summary = {
            "distance_km": route["distance_km"],
            "duration_minutes": route["duration_minutes"],
        }
        try:
            await self._client.set(key, json.dumps(summary), ex=self.ttl_seconds)
        except Exception as error:  # noqa: BLE001
            logger.warning("Quote route cache write failed: %s", error)
        return route
