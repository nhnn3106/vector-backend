"""Bộ nhớ đệm quãng đường/thời gian của báo giá (kiểm thử tải 11/11/2026)."""
import asyncio
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.services.route_cache import RouteSummaryCache, route_key


class FakeRedis:
    def __init__(self, fail=False):
        self.store = {}
        self.fail = fail
        self.set_calls = []

    async def get(self, key):
        if self.fail:
            raise ConnectionError("redis down")
        return self.store.get(key)

    async def set(self, key, value, ex=None):
        if self.fail:
            raise ConnectionError("redis down")
        self.set_calls.append((key, ex))
        self.store[key] = value


COORDS = [(106.700001, 10.770001), (106.650002, 10.800003)]


def test_second_quote_for_same_addresses_skips_osrm():
    redis = FakeRedis()
    cache = RouteSummaryCache(client=redis, ttl_seconds=600)
    load = AsyncMock(return_value={"distance_km": 7.5, "duration_minutes": 21.0, "geometry": None})

    first = asyncio.run(cache.get_or_load(COORDS, load))
    second = asyncio.run(cache.get_or_load(COORDS, load))

    assert load.await_count == 1
    assert first["distance_km"] == second["distance_km"] == 7.5
    assert second == {"distance_km": 7.5, "duration_minutes": 21.0}
    assert redis.set_calls == [(route_key(COORDS), 600)]


def test_key_depends_on_both_points_and_direction():
    assert route_key(COORDS) != route_key(list(reversed(COORDS)))
    assert route_key(COORDS) != route_key([COORDS[0], (106.65101, 10.800003)])
    # Sai khác dưới ~1 m vẫn là cùng địa chỉ.
    assert route_key(COORDS) == route_key([(106.7000012, 10.7700011), (106.6500018, 10.8000029)])


def test_redis_failure_or_disabled_always_asks_osrm():
    load = AsyncMock(return_value={"distance_km": 3.0, "duration_minutes": 9.0})
    for cache in (
        RouteSummaryCache(client=FakeRedis(fail=True), ttl_seconds=600),
        RouteSummaryCache(client=FakeRedis(), ttl_seconds=0),
    ):
        asyncio.run(cache.get_or_load(COORDS, load))
        asyncio.run(cache.get_or_load(COORDS, load))
    assert load.await_count == 4


def test_quote_endpoint_uses_cache_and_still_recomputes_price():
    from main import app
    from app.api import routes

    redis = FakeRedis()
    osrm = AsyncMock(return_value={"distance_km": 10.0, "duration_minutes": 30.0, "geometry": None})
    body = {
        "locations": [
            {"longitude": COORDS[0][0], "latitude": COORDS[0][1]},
            {"longitude": COORDS[1][0], "latitude": COORDS[1][1]},
        ],
        "service_type": "STANDARD",
    }
    with patch.object(routes, "quote_route_cache", RouteSummaryCache(client=redis, ttl_seconds=600)), \
            patch.object(routes.osrm_service, "get_route", osrm), \
            patch.object(routes.weather_service, "max_rain_mm_per_hour", AsyncMock(return_value=None)):
        client = TestClient(app)
        first = client.post("/api/v1/pricing/quote", json=body)
        second = client.post("/api/v1/pricing/quote", json={**body, "service_type": "EXPRESS"})

    assert first.status_code == second.status_code == 200
    assert osrm.await_count == 1
    assert osrm.await_args.kwargs == {"include_geometry": False}
    assert first.json()["data"]["distanceKm"] == second.json()["data"]["distanceKm"] == 10.0
    # Giá vẫn tính lại theo dịch vụ, không lấy từ cache.
    assert second.json()["data"]["shippingFee"] > first.json()["data"]["shippingFee"]
