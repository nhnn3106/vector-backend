"""Explicit offline contract/API selection; never run broad provider discovery."""
import json
import unittest
from unittest.mock import AsyncMock, patch

from pydantic import ValidationError
from fastapi.testclient import TestClient
from app.models.vrp_schemas import OptimizeVrpRequest, OptimizeVrpResponse
from app.services import vrp_service as vrp
from test_vrp_provenance import request, solution


class ProvenanceContractTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        provider_guard = patch("httpx.AsyncClient.send", side_effect=AssertionError("UNAPPROVED_PROVIDER_CALL"))
        guard_mock = provider_guard.start()
        self.addCleanup(provider_guard.stop)
        self.addCleanup(guard_mock.assert_not_called)
        # The fallback heuristic asks OSRM for its matrix; offline, OSRM is "down"
        # so it degrades to haversine without touching the network.
        osrm_down = patch("app.services.vrp_service.OsrmService.get_distance_matrix",
                          side_effect=ConnectionError("OSRM offline in unit tests"))
        osrm_down.start()
        self.addCleanup(osrm_down.stop)

    async def test_fixed_legacy_golden_values(self):
        golden = solution().model_dump(mode="json")
        plan = golden["manifests"][0]
        plan.update(plateNumber="PRIVATE", totalDistanceKm=15.61, estimatedMinutes=41.2)
        plan["stops"][0]["address"] = "private"
        plan["stops"][1]["address"] = "Delivery"
        # The fallback now reports the schedule (travel + 5 min service) like OR-Tools.
        plan["stops"][0]["etaMin"] = 5.0
        plan["stops"][1]["etaMin"] = 41.0
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            actual = (await vrp.VrpService().optimize_routes(request())).model_dump(mode="json")
        actual.pop("provenance")
        self.assertEqual(actual, golden)

    async def test_legacy_constructors_and_serialization(self):
        legacy = solution()
        self.assertNotIn("provenance", legacy.model_dump())
        self.assertNotIn("provenance", json.loads(legacy.model_dump_json()))
        self.assertIn("plateNumber", legacy.model_dump()["manifests"][0])
        self.assertIsNone(legacy.model_dump()["manifests"][0]["plateNumber"])
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            service = vrp.VrpService()
            r = request()
            expected = service._solve_with_heuristic(r.orders, r.vehicles).model_dump(mode="json")
            actual = (await service.optimize_routes(request())).model_dump(mode="json")
        actual.pop("provenance")
        self.assertEqual(actual, expected)

    async def test_solver_plan_parity(self):
        expected = solution().model_dump(mode="json")
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", new=AsyncMock(return_value=solution())), patch.object(vrp.VrpService, "_packing_rejects", return_value={}):
            actual = (await vrp.VrpService().optimize_routes(request())).model_dump(mode="json")
        actual.pop("provenance")
        self.assertEqual(actual, expected)

    async def test_client_assertions_are_not_accepted_as_metadata(self):
        raw = request().model_dump()
        raw.update(provenance={"quality": "VERIFIED"}, verified=True, executionId="client-id")
        raw["orders"][0]["shipmentUnitId"] = "malformed-unit-id"
        parsed = OptimizeVrpRequest.model_validate(raw)
        self.assertEqual(vrp._input_fingerprint(parsed), vrp._input_fingerprint(request()))
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            p = (await vrp.VrpService().optimize_routes(parsed)).provenance
        self.assertNotEqual(str(p.executionId), "client-id")
        self.assertNotEqual(p.quality, "VERIFIED")
        self.assertEqual(p.coverage.physicalUnitCoverage, "UNKNOWN")

    async def test_metadata_is_bounded_strict_and_private(self):
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            p = (await vrp.VrpService().optimize_routes(request())).provenance
        payload = p.model_dump(mode="json")
        for field in ["lat", "lng", "address", "plateNumber", "credential", "exception"]:
            self.assertNotIn(field, payload)
        text = p.model_dump_json()
        self.assertNotIn("PRIVATE", text)
        self.assertNotIn("private", text)
        with self.assertRaises(ValidationError):
            type(p).model_validate({**payload, "secret": "PII"})
        with self.assertRaises(ValidationError):
            type(p).model_validate({**payload, "reasonCodes": ["arbitrary exception"]})
        with self.assertRaises(ValidationError):
            type(p).model_validate({**payload, "reasonCodes": ["NO_PLANS"] * 19})
        with self.assertRaises(ValidationError):
            type(p).model_validate({**payload, "quality": "VERIFIED"})

    async def test_fingerprint_is_canonical_and_input_sensitive(self):
        raw = request().model_dump()
        rearranged = dict(reversed(list(raw.items())))
        self.assertEqual(vrp._input_fingerprint(request()), vrp._input_fingerprint(OptimizeVrpRequest.model_validate(rearranged)))
        changed = request(); changed.orders[0].weightKg = 2
        self.assertNotEqual(vrp._input_fingerprint(request()), vrp._input_fingerprint(changed))

    async def test_default_inputs_remain_incomplete(self):
        raw = request().model_dump()
        del raw["orders"][0]["weightKg"]
        parsed = OptimizeVrpRequest.model_validate(raw)
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            p = (await vrp.VrpService().optimize_routes(parsed)).provenance
        self.assertFalse(p.inputsComplete)
        self.assertIn("INPUT_INCOMPLETE", p.reasonCodes)

    async def test_http_legacy_error_and_provenance_error(self):
        from main import app
        from app.api import routes
        client = TestClient(app)
        with patch.object(routes.vrp_service, "optimize_routes", new=AsyncMock(side_effect=RuntimeError("legacy"))):
            response = client.post("/api/v1/routing/optimize-vrp", json=request().model_dump(mode="json"))
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json(), {"detail": "VRP optimization failed: legacy"})
        error = RuntimeError("preserved")
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False), patch.object(vrp.VrpService, "_solve_with_heuristic", side_effect=error):
            try:
                await vrp.VrpService().optimize_routes(request())
            except RuntimeError:
                pass
        with patch.object(routes.vrp_service, "optimize_routes", new=AsyncMock(side_effect=error)):
            response = client.post("/api/v1/routing/optimize-vrp", json=request().model_dump(mode="json"))
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json()["detail"], "VRP optimization failed: preserved")
        self.assertEqual(response.json()["provenance"]["quality"], "FAILED")
        self.assertNotIn("preserved", json.dumps(response.json()["provenance"]))

    async def test_http_response_and_auth_behavior_unchanged(self):
        from main import app
        from app.api import routes
        client = TestClient(app)
        with patch.object(routes.vrp_service, "optimize_routes", new=AsyncMock(return_value=solution())):
            response = client.post("/api/v1/routing/optimize-vrp", json=request().model_dump(mode="json"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), solution().model_dump(mode="json"))


if __name__ == "__main__":
    unittest.main()
