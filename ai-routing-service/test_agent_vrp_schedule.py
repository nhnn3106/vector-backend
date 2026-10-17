"""Real OR-Tools solve, offline OSRM matrix; no provider or business writes."""
import unittest
from unittest.mock import patch

from app.models.vrp_schemas import OptimizeVrpRequest
from app.services.osrm_service import OsrmService
from app.services.vrp_service import VrpOptimizationService, ORTOOLS_AVAILABLE


@unittest.skipUnless(ORTOOLS_AVAILABLE, "OR-Tools required")
class AgentVrpScheduleTests(unittest.IsolatedAsyncioTestCase):
    async def test_returns_solver_schedule_with_existing_windows_and_physical_parcel(self):
        request = OptimizeVrpRequest.model_validate({
            "orders": [{"orderId": "physical-unit", "weightKg": 10, "volumeCbm": .006,
                        "lengthCm": 30, "widthCm": 20, "heightCm": 10,
                        "pickup": {"lat": 10, "lng": 106}, "delivery": {"lat": 11, "lng": 107},
                        "pickupTimeWindow": {"startMin": 10, "endMin": 30},
                        "deliveryTimeWindow": {"startMin": 20, "endMin": 80}}],
            "vehicles": [{"vehicleId": "vehicle", "driverId": "driver", "maxWeightKg": 100,
                          "maxVolumeCbm": 2, "boxLengthM": 2, "boxWidthM": 1, "boxHeightM": 1,
                          "currentLocation": {"lat": 10, "lng": 106}, "currentWeightKg": 0,
                          "currentVolumeCbm": 0, "pendingStops": [],
                          "shiftTimeWindow": {"startMin": 0, "endMin": 100}}],
        })
        async def matrix(points):
            size = len(points)
            return {"distances_km": [[0 if i == j else 1 for j in range(size)] for i in range(size)],
                    "durations_min": [[0 if i == j else 5 for j in range(size)] for i in range(size)]}

        with patch.object(OsrmService, "get_distance_matrix", side_effect=matrix), \
                patch("httpx.AsyncClient.send", side_effect=AssertionError("NETWORK_FORBIDDEN")):
            result = await VrpOptimizationService().optimize_routes(request)
        self.assertTrue(result.success)
        self.assertEqual(result.provenance.solver.engine, "ORTOOLS")
        self.assertEqual(result.provenance.finalPacking, "PASS")
        self.assertEqual(result.provenance.matrix.durationSource, "OSRM")
        self.assertEqual(len(result.manifests), 1)
        pickup, delivery = result.manifests[0].stops
        self.assertEqual((pickup.type, delivery.type), ("PICKUP", "DELIVERY"))
        self.assertGreaterEqual(pickup.etaMin, 10)
        self.assertLessEqual(pickup.etaMin, 30)
        self.assertGreaterEqual(delivery.etaMin, 20)
        self.assertLessEqual(delivery.etaMin, 80)
        self.assertGreaterEqual(delivery.etaMin, pickup.etaMin)
        self.assertNotEqual(result.provenance.quality, "VERIFIED")


if __name__ == "__main__":
    unittest.main()
