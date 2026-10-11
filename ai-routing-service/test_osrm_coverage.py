"""OSRM gắn toạ độ ngoài bản đồ vào con đường gần nhất mà không báo lỗi.

    python test_osrm_coverage.py
"""

import asyncio
from unittest.mock import patch

from app.services.osrm_service import (
    OsrmOutOfCoverageError,
    OsrmService,
    assert_waypoints_snapped,
)


class _Response:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self._payload


class _Client:
    def __init__(self, payload):
        self._payload = payload

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def get(self, url, params=None):
        return _Response(self._payload)


def _route_payload(snap_meters):
    return {
        "code": "Ok",
        "routes": [{"distance": 22500, "duration": 1380, "geometry": {}, "legs": [{"duration": 1380}]}],
        "waypoints": [{"distance": 3.2}, {"distance": snap_meters}],
    }


def _get_route(payload):
    with patch("app.services.osrm_service.httpx.AsyncClient", lambda **kw: _Client(payload)):
        return asyncio.run(
            OsrmService(base_url="http://osrm", max_snap_meters=500).get_route(
                [(106.6587, 10.7724), (108.0378, 12.6667)]
            )
        )


def test_a_point_snapped_hundreds_of_km_away_is_rejected():
    # Buôn Ma Thuột kéo về mép bắc TP.HCM: ~220km.
    try:
        _get_route(_route_payload(220_000))
    except OsrmOutOfCoverageError:
        return
    raise AssertionError("Phải từ chối tuyến có điểm bị gắn xa 220km")


def test_a_normal_snap_inside_the_city_is_accepted():
    route = _get_route(_route_payload(35))
    assert route["distance_km"] == 22.5


def test_matrix_rejects_out_of_coverage_sources():
    try:
        assert_waypoints_snapped([{"distance": 10}, {"distance": 5_000}], 500)
    except OsrmOutOfCoverageError:
        return
    raise AssertionError("Phải từ chối điểm bị gắn xa 5km")


def _run():
    tests = [value for name, value in sorted(globals().items()) if name.startswith("test_")]
    for test in tests:
        test()
        print("ok  {}".format(test.__name__))
    print("\n{} passed".format(len(tests)))


if __name__ == "__main__":
    _run()
