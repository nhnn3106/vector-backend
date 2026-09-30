"""Cường độ mưa hiện tại cho phụ phí trời mưa.

Nguồn: Open-Meteo (miễn phí, không cần key). ``current=precipitation`` trả
lượng mưa (mm) cộng dồn trong ``interval`` giây vừa qua (thường 900 = 15 phút),
nên đổi ra mm/h bằng ``lượng × 3600 / interval``.

Mọi lỗi (timeout, mất mạng, dữ liệu lạ) trả về ``None`` = "không biết": báo giá
khi đó không có phụ phí mưa chứ không được chặn doanh nghiệp đặt đơn.
"""

import asyncio
import logging
import os
import time
from datetime import datetime
from typing import Dict, Iterable, Optional, Tuple

import httpx

logger = logging.getLogger(__name__)

DEFAULT_OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
#: Ô cache ~5,5km: mưa nhiệt đới cục bộ nhưng không tới mức từng con phố.
CELL_DEG = 0.05
#: Open-Meteo cập nhật 15 phút/lần; giữ 10 phút là đủ tươi và không gọi dồn dập.
CACHE_SECONDS = 600
TIMEOUT_SECONDS = 2.0


class WeatherService:
    def __init__(self, base_url: Optional[str] = None, client_factory=None, clock=time.monotonic):
        self.base_url = base_url or os.getenv("OPEN_METEO_URL", DEFAULT_OPEN_METEO_URL)
        self._client_factory = client_factory or (lambda: httpx.AsyncClient(timeout=TIMEOUT_SECONDS))
        self._clock = clock
        self._cache: Dict[Tuple[int, int], Tuple[float, Optional[float]]] = {}

    async def max_rain_mm_per_hour(self, points: Iterable[Tuple[float, float]]) -> Optional[float]:
        """Cường độ mưa lớn nhất trong các điểm (lat, lng); None nếu không điểm nào có dữ liệu.

        Lấy điểm mưa to nhất vì mưa ở đầu nào của tuyến cũng làm tài xế chạy chậm
        và vất vả hơn.
        """
        values = await asyncio.gather(*(self.rain_mm_per_hour(lat, lng) for lat, lng in points))
        known = [value for value in values if value is not None]
        return max(known) if known else None

    async def rain_mm_per_hour(self, lat: float, lng: float) -> Optional[float]:
        key = (round(lat / CELL_DEG), round(lng / CELL_DEG))
        now = self._clock()
        cached = self._cache.get(key)
        if cached and cached[0] > now:
            return cached[1]

        value = await self._fetch(key[0] * CELL_DEG, key[1] * CELL_DEG)
        # Lỗi cũng cache nhưng ngắn hơn, để Open-Meteo sập không làm mỗi báo giá
        # phải chờ đủ timeout.
        ttl = CACHE_SECONDS if value is not None else 60
        self._cache[key] = (now + ttl, value)
        return value

    async def _fetch(self, lat: float, lng: float) -> Optional[float]:
        params = {
            "latitude": round(lat, 4),
            "longitude": round(lng, 4),
            "current": "precipitation",
            "timezone": "Asia/Ho_Chi_Minh",
        }
        try:
            async with self._client_factory() as client:
                response = await client.get(self.base_url, params=params)
                response.raise_for_status()
                current = response.json().get("current") or {}
            precipitation = current.get("precipitation")
            interval = current.get("interval") or 900
            if precipitation is None or precipitation < 0 or interval <= 0:
                return None
            return round(float(precipitation) * 3600.0 / float(interval), 2)
        except Exception as error:  # noqa: BLE001 - mọi lỗi thời tiết đều bỏ qua phụ phí
            logger.warning("Không lấy được dữ liệu mưa từ Open-Meteo, bỏ phụ phí mưa: %s", error)
            return None

    async def max_rain_between(
        self, lat: float, lng: float, start_utc: datetime, end_utc: datetime
    ) -> Optional[float]:
        """Cường độ mưa lớn nhất (mm/h) tại một điểm trong khoảng [start, end] (UTC).

        Dùng dữ liệu 15 phút/lần của Open-Meteo, có cả quá khứ gần, nên tra lại
        được đúng lúc tài xế đang giao kể cả khi sự kiện tới trễ. Mỗi mốc là tổng
        lượng mưa 15 phút trước đó, nhân 4 ra mm/h. None = không có dữ liệu.
        """
        params = {
            "latitude": round(lat, 4),
            "longitude": round(lng, 4),
            "minutely_15": "precipitation",
            "timezone": "GMT",
            "start_minutely_15": start_utc.strftime("%Y-%m-%dT%H:%M"),
            "end_minutely_15": end_utc.strftime("%Y-%m-%dT%H:%M"),
        }
        try:
            async with self._client_factory() as client:
                response = await client.get(self.base_url, params=params)
                response.raise_for_status()
                series = (response.json().get("minutely_15") or {}).get("precipitation") or []
            values = [float(v) for v in series if v is not None and v >= 0]
            if not values:
                return None
            return round(max(values) * 4.0, 2)
        except Exception as error:  # noqa: BLE001
            logger.warning("Không lấy được lịch sử mưa từ Open-Meteo: %s", error)
            return None
