"""Phụ phí mưa lấy dữ liệu Open-Meteo — kiểm quy đổi mm/h, cache và lỗi.

    python test_weather_service.py
"""

import asyncio
from datetime import datetime

from app.services.weather_service import WeatherService


class _Response:
    def __init__(self, payload, status=200):
        self._payload = payload
        self.status = status

    def raise_for_status(self):
        if self.status >= 400:
            raise RuntimeError("HTTP {}".format(self.status))

    def json(self):
        return self._payload


class _Client:
    def __init__(self, handler, calls):
        self._handler = handler
        self._calls = calls

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def get(self, url, params=None):
        self._calls.append(params)
        return self._handler(params)


def _service(handler, clock=lambda: 0.0):
    calls = []
    service = WeatherService(base_url="http://meteo", client_factory=lambda: _Client(handler, calls), clock=clock)
    return service, calls


def test_fifteen_minute_sum_is_converted_to_mm_per_hour():
    service, _ = _service(lambda p: _Response({"current": {"precipitation": 1.2, "interval": 900}}))

    assert asyncio.run(service.rain_mm_per_hour(10.77, 106.66)) == 4.8


def test_the_wettest_end_of_the_route_counts():
    def handler(params):
        wet = params["latitude"] > 10.8
        return _Response({"current": {"precipitation": 2.0 if wet else 0.0, "interval": 900}})

    service, _ = _service(handler)
    assert asyncio.run(service.max_rain_mm_per_hour([(10.77, 106.66), (10.97, 106.49)])) == 8.0


def test_nearby_quotes_share_one_cached_call():
    service, calls = _service(lambda p: _Response({"current": {"precipitation": 0.0, "interval": 900}}))

    asyncio.run(service.rain_mm_per_hour(10.771, 106.661))
    asyncio.run(service.rain_mm_per_hour(10.772, 106.662))
    assert len(calls) == 1


def test_an_outage_means_unknown_not_zero_and_is_retried_soon():
    now = [0.0]
    service, calls = _service(lambda p: _Response({}, status=503), clock=lambda: now[0])

    assert asyncio.run(service.rain_mm_per_hour(10.77, 106.66)) is None
    assert asyncio.run(service.max_rain_mm_per_hour([(10.77, 106.66)])) is None
    now[0] = 61.0
    asyncio.run(service.rain_mm_per_hour(10.77, 106.66))
    assert len(calls) == 2


def test_rain_window_takes_the_heaviest_15_minutes():
    seen = {}

    def handler(params):
        seen.update(params)
        return _Response({"minutely_15": {"time": ["a", "b", "c"], "precipitation": [0.0, 1.9, 0.3]}})

    service, _ = _service(handler)
    value = asyncio.run(service.max_rain_between(
        10.77, 106.66, datetime(2026, 9, 29, 9, 0), datetime(2026, 9, 29, 10, 0)))

    assert value == 7.6  # 1,9mm / 15 phút = mưa to
    assert seen["start_minutely_15"] == "2026-09-29T09:00" and seen["timezone"] == "GMT"


def test_rain_window_without_data_is_unknown():
    service, _ = _service(lambda p: _Response({"minutely_15": {"precipitation": [None, None]}}))

    assert asyncio.run(service.max_rain_between(
        10.77, 106.66, datetime(2026, 9, 29, 9, 0), datetime(2026, 9, 29, 10, 0))) is None


def _run():
    tests = [value for name, value in sorted(globals().items()) if name.startswith("test_")]
    for test in tests:
        test()
        print("ok  {}".format(test.__name__))
    print("\n{} passed".format(len(tests)))


if __name__ == "__main__":
    _run()
