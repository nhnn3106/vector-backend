import os
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.api import routes
from app.models.schemas import Location, RouteRequest
from app.services.osrm_service import OsrmService
from main import app


class AsyncClientContext:
    def __init__(self, response):
        self.client = MagicMock()
        self.client.get = AsyncMock(return_value=response)

    async def __aenter__(self):
        return self.client

    async def __aexit__(self, exc_type, exc, traceback):
        return False


class EtaRoutingTests(unittest.IsolatedAsyncioTestCase):
    async def test_osrm_route_returns_one_duration_per_leg(self):
        response = MagicMock()
        response.raise_for_status.return_value = None
        response.json.return_value = {
            "code": "Ok",
            "routes": [
                {
                    "distance": 4500,
                    "duration": 900,
                    "geometry": {"type": "LineString", "coordinates": []},
                    "legs": [{"duration": 300.4}, {"duration": 599.6}],
                }
            ],
        }

        with patch(
            "app.services.osrm_service.httpx.AsyncClient",
            return_value=AsyncClientContext(response),
        ):
            result = await OsrmService("http://osrm:5000").get_route(
                [(106.6, 10.7), (106.7, 10.8), (106.8, 10.9)]
            )

        self.assertEqual(result["leg_durations_seconds"], [300, 600])

    async def test_eta_endpoint_returns_osrm_leg_durations(self):
        request = RouteRequest(
            locations=[
                Location(longitude=106.6, latitude=10.7),
                Location(longitude=106.7, latitude=10.8),
            ]
        )
        with patch.object(
            routes.osrm_service,
            "get_route",
            AsyncMock(return_value={"leg_durations_seconds": [420]}),
        ):
            result = await routes.calculate_route_durations(request)

        self.assertEqual(result["provider"], "osrm")
        self.assertEqual(result["data"]["durationsSeconds"], [420])

    async def test_eta_endpoint_never_calls_external_mapbox_on_osrm_failure(self):
        request = RouteRequest(
            locations=[
                Location(longitude=106.6, latitude=10.7),
                Location(longitude=106.7, latitude=10.8),
            ]
        )
        mapbox_mock = AsyncMock()
        with patch.object(
            routes.osrm_service,
            "get_route",
            AsyncMock(side_effect=RuntimeError("OSRM unavailable")),
        ), patch.object(routes.mapbox_service, "get_route", mapbox_mock):
            with self.assertRaises(HTTPException) as raised:
                await routes.calculate_route_durations(request)

        self.assertEqual(raised.exception.status_code, 503)
        mapbox_mock.assert_not_awaited()


class RouteDurationsInternalApiTests(unittest.TestCase):
    endpoint = "/api/v1/routing/route-durations"
    valid_payload = {
        "locations": [
            {"longitude": 106.6, "latitude": 10.7},
            {"longitude": 106.7, "latitude": 10.8},
        ]
    }

    def request(self, payload=None, headers=None):
        with TestClient(app) as client:
            return client.post(
                self.endpoint,
                json=self.valid_payload if payload is None else payload,
                headers=headers or {},
            )

    def test_rejects_missing_internal_api_key(self):
        with patch.dict(os.environ, {"INTERNAL_API_KEY": "eta-test-key"}):
            response = self.request()

        self.assertEqual(response.status_code, 401)

    def test_rejects_wrong_internal_api_key(self):
        with patch.dict(os.environ, {"INTERNAL_API_KEY": "eta-test-key"}):
            response = self.request(headers={"X-Internal-Api-Key": "wrong-key"})

        self.assertEqual(response.status_code, 403)

    def test_accepts_valid_internal_api_key(self):
        with patch.dict(os.environ, {"INTERNAL_API_KEY": "eta-test-key"}), patch.object(
            routes.osrm_service,
            "get_route",
            AsyncMock(return_value={"leg_durations_seconds": [420]}),
        ):
            response = self.request(headers={"X-Internal-Api-Key": "eta-test-key"})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"]["durationsSeconds"], [420])

    def test_rejects_too_many_locations_and_route_legs(self):
        payload = {
            "locations": [
                {"longitude": 106.6 + index / 10_000, "latitude": 10.7}
                for index in range(101)
            ]
        }
        with patch.dict(os.environ, {"INTERNAL_API_KEY": "eta-test-key"}):
            response = self.request(
                payload,
                {"X-Internal-Api-Key": "eta-test-key"},
            )

        self.assertEqual(response.status_code, 422)

    def test_rejects_invalid_coordinates(self):
        payload = {
            "locations": [
                {"longitude": 181, "latitude": 10.7},
                {"longitude": 106.7, "latitude": 10.8},
            ]
        }
        with patch.dict(os.environ, {"INTERNAL_API_KEY": "eta-test-key"}):
            response = self.request(
                payload,
                {"X-Internal-Api-Key": "eta-test-key"},
            )

        self.assertEqual(response.status_code, 422)


if __name__ == "__main__":
    unittest.main()
