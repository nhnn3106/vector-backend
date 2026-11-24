"""Offline provenance tests. Provider/solver seams are mocked; no network calls."""
import asyncio
import unittest
from unittest.mock import patch

from app.models.vrp_schemas import OptimizeVrpRequest, OptimizeVrpResponse, ManifestPlanResponse
from app.services import vrp_service as vrp


def request():
    return OptimizeVrpRequest.model_validate({
        "orders": [{"orderId": "unit-routing-id", "weightKg": 1, "volumeCbm": .001,
                    "lengthCm": 10, "widthCm": 10, "heightCm": 10,
                    "pickup": {"lat": 10, "lng": 106, "address": "private"},
                    "delivery": {"lat": 10.1, "lng": 106.1}}],
        "vehicles": [{"vehicleId": "vehicle", "driverId": "driver", "plateNumber": "PRIVATE",
                      "maxWeightKg": 100, "maxVolumeCbm": 1, "boxLengthM": 1, "boxWidthM": 1,
                      "boxHeightM": 1, "currentWeightKg": 0, "currentVolumeCbm": 0, "currentLocation": {"lat": 10, "lng": 106}}],
    })


def solution():
    return OptimizeVrpResponse(success=True, totalManifests=1, unassignedOrders=[], manifests=[
        ManifestPlanResponse(vehicleId="vehicle", driverId="driver", totalWeightKg=1, totalVolumeCbm=.001,
                             weightUtilizationPercent=1, volumeUtilizationPercent=.1, totalDistanceKm=1,
                             estimatedMinutes=12, orderIds=["unit-routing-id"], stops=[
                                 {"sequence": 1, "orderId": "unit-routing-id", "type": "PICKUP", "lat": 10, "lng": 106},
                                 {"sequence": 2, "orderId": "unit-routing-id", "type": "DELIVERY", "lat": 10.1, "lng": 106.1},
                             ])])


class ProvenanceTests(unittest.IsolatedAsyncioTestCase):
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

    async def test_all_missing_matrix_durations_are_speed_estimates(self):
        p = (await self.solve(matrix={"distances_km": [[0, 1], [1, 0]], "durations_min": []})).provenance
        self.assertEqual(p.matrix.durationSource, "SPEED_ESTIMATE")
        self.assertEqual(p.matrix.distanceSource, "OSRM")
        self.assertFalse(p.matrix.complete)

    async def test_missing_distance_cells_are_not_verified(self):
        p = (await self.solve(matrix={"distances_km": [[0, 9999], [1, 0]], "durations_min": [[0, 9999], [2, 0]]})).provenance
        self.assertEqual(p.matrix.distanceSource, "MIXED")
        self.assertIn("MATRIX_INCOMPLETE", p.reasonCodes)
        self.assertNotEqual(p.quality, "VERIFIED")

    async def test_split_pair_between_different_vehicles(self):
        r = request(); r.vehicles.append(r.vehicles[0].model_copy(update={"vehicleId": "other", "driverId": "other-driver"}))
        result = solution(); first = result.manifests[0]; second = first.model_copy(deep=True)
        second.vehicleId = "other"; second.driverId = "other-driver"
        first.stops = first.stops[:1]; second.stops = second.stops[1:]
        result.manifests.append(second); result.totalManifests = 2
        self.assertEqual(vrp._coverage(r, result)["status"], "INVALID")

    async def test_unassigned_ids_are_checked(self):
        for ids in [["foreign"], ["unit-routing-id", "unit-routing-id"]]:
            with self.subTest(ids=ids):
                result = OptimizeVrpResponse(success=True, totalManifests=0, manifests=[], unassignedOrders=ids)
                self.assertEqual(vrp._coverage(request(), result)["status"], "INVALID")

    async def test_pending_stop_id_loss_is_recorded(self):
        from app.models.vrp_schemas import ManifestStopInput
        r = request(); r.vehicles[0].pendingStops = [ManifestStopInput(sequence=1, stopId="existing-stop", orderId="pending", type="DELIVERY", lat=10, lng=106)]
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            output = await vrp.VrpService().optimize_routes(r)
        self.assertEqual(output.provenance.coverage.pendingStopsPreserved, "NO")
        self.assertEqual(output.provenance.quality, "FAILED")

    async def test_matrix_fallback_records_haversine_and_speed(self):
        async def solver(*args):
            vrp._observe_matrix_fallback()
            vrp._observe_packing("vehicle", {"is_feasible": True})
            return solution()
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", side_effect=solver), patch.object(vrp.VrpService, "_packing_rejects", return_value={}):
            p = (await vrp.VrpService().optimize_routes(request())).provenance
        self.assertEqual(p.matrix.distanceSource, "HAVERSINE")
        self.assertEqual(p.matrix.durationSource, "SPEED_ESTIMATE")
        self.assertFalse(p.matrix.complete)
        self.assertEqual(p.quality, "DEGRADED")

    async def test_missing_input_accounting_is_unknown_without_output_repair(self):
        r = request(); r.orders.append(r.orders[0].model_copy(update={"orderId": "missing"}))
        async def solver(*args):
            return solution()
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", side_effect=solver), patch.object(vrp.VrpService, "_packing_rejects", return_value={}):
            out = await vrp.VrpService().optimize_routes(r)
        self.assertEqual(out.provenance.coverage.status, "PARTIAL")
        self.assertEqual(out.provenance.quality, "UNKNOWN")
        self.assertEqual(out.unassignedOrders, [])

    async def test_invalid_metrics_are_failed(self):
        result = solution(); result.manifests[0].totalDistanceKm = float("nan")
        output = await self.solve(result)
        self.assertEqual(output.provenance.quality, "FAILED")
        self.assertIn("METRICS_INVALID", output.provenance.reasonCodes)

    async def test_heuristic_packing_rejection_is_observed_not_repaired(self):
        # Lần gọi đầu là phép lọc từng kiện của nhánh tham lam (kiện vừa thùng);
        # lần sau là kiểm xếp cả chuyến — đó mới là chỗ bị từ chối cần ghi nhận.
        evaluations = [{"warnings": [], "is_feasible": True},
                       {"warnings": ["legacy warning"], "is_feasible": False}]
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False), patch.object(vrp.BinPackingService, "evaluate_packing", side_effect=evaluations):
            output = await vrp.VrpService().optimize_routes(request())
        self.assertEqual(output.provenance.finalPacking, "FAIL")
        self.assertEqual(output.provenance.quality, "FAILED")
        self.assertEqual(output.manifests[0].packingWarnings, ["legacy warning"])

    async def test_unknown_instrumentation_does_not_imply_verification(self):
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", return_value=solution()), patch.object(vrp.VrpService, "_packing_rejects", return_value={}):
            p = (await vrp.VrpService().optimize_routes(request())).provenance
        self.assertEqual(p.returnedMetrics.distanceSource, "UNKNOWN")
        self.assertEqual(p.finalPacking, "UNKNOWN")
        self.assertEqual(p.quality, "UNKNOWN")

    async def test_pending_identity_overlap_is_unknown(self):
        from app.models.vrp_schemas import ManifestStopInput
        r = request(); r.vehicles[0].pendingStops = [ManifestStopInput(sequence=1, orderId="unit-routing-id", type="DELIVERY", lat=10.1, lng=106.1)]
        coverage = vrp._coverage(r, solution())
        self.assertEqual(coverage["status"], "UNKNOWN")
        self.assertEqual(coverage["pendingStopsPreserved"], "UNKNOWN")

    async def test_completed_repair_clears_final_rejection(self):
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", return_value=solution()), patch.object(vrp.VrpService, "_packing_rejects", side_effect=[{"vehicle": ["unit-routing-id"]}, {}]) as rejects:
            p = (await vrp.VrpService().optimize_routes(request())).provenance
        self.assertEqual(rejects.call_count, 2)
        self.assertNotEqual(p.finalPacking, "FAIL")
        self.assertNotIn("PACKING_REPAIR_LIMIT", p.reasonCodes)
    async def solve(self, result=None, matrix=None, rejected=None):
        async def solver(*args):
            vrp._observe_matrix(matrix or {"distances_km": [[0, 1], [1, 0]], "durations_min": [[0, 2], [2, 0]]}, 2, [])
            trace = vrp._execution_trace.get()
            trace["metric_distance"] = trace["matrix"]["distanceSource"]
            vrp._observe_packing("vehicle", {"is_feasible": True})
            return result or solution()
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", side_effect=solver), patch.object(vrp.VrpService, "_packing_rejects", return_value=rejected or {}):
            return await vrp.VrpService().optimize_routes(request())

    async def test_ortools_osrm_is_degraded_due_returned_estimated_time(self):
        p = (await self.solve()).provenance
        self.assertEqual(p.solver.engine, "ORTOOLS")
        self.assertEqual(p.solver.outcome, "SOLUTION")
        self.assertEqual(p.matrix.durationSource, "OSRM")
        self.assertEqual(p.returnedMetrics.durationSource, "SPEED_PLUS_HANDLING_ESTIMATE")
        self.assertEqual(p.quality, "DEGRADED")
        self.assertEqual(p.coverage.physicalUnitCoverage, "UNKNOWN")

    async def test_partial_matrix_and_speed_estimate(self):
        p = (await self.solve(matrix={"distances_km": [[0, 1], [1, 0]], "durations_min": [[0, None], [2, 0]]})).provenance
        self.assertFalse(p.matrix.complete)
        self.assertEqual(p.matrix.durationSource, "MIXED")
        self.assertIn("MATRIX_INCOMPLETE", p.reasonCodes)

    async def test_heuristic_unavailable(self):
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            p = (await vrp.VrpService().optimize_routes(request())).provenance
        self.assertEqual(p.solver.engine, "HEURISTIC")
        self.assertEqual(p.returnedMetrics.distanceSource, "HAVERSINE")
        self.assertIn("ORTOOLS_UNAVAILABLE", p.reasonCodes)

    async def test_no_solution_and_solver_exception(self):
        for side_effect, reason in [(None, "NO_SOLUTION"), (RuntimeError("private exception"), "SOLVER_ERROR")]:
            with self.subTest(reason=reason), patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", side_effect=side_effect, return_value=None):
                p = (await vrp.VrpService().optimize_routes(request())).provenance
                self.assertIn(reason, p.reasonCodes)
                self.assertEqual(p.solver.engine, "HEURISTIC")
                self.assertNotIn("private exception", p.model_dump_json())

    async def test_repair_limit_marks_failed_without_changing_plan(self):
        result = await self.solve(rejected={"vehicle": ["unit-routing-id"]})
        self.assertEqual(result.provenance.finalPacking, "FAIL")
        self.assertEqual(result.provenance.quality, "FAILED")
        self.assertIn("PACKING_REPAIR_LIMIT", result.provenance.reasonCodes)
        self.assertEqual(result.manifests[0].orderIds, ["unit-routing-id"])

    async def test_invalid_coverage_cases(self):
        for kind in ["missing", "duplicate", "reversed", "split", "overlap", "driver", "foreign", "sequence"]:
            result = solution()
            with self.subTest(kind=kind):
                if kind == "missing": result.manifests[0].stops.pop()
                if kind == "duplicate": result.manifests[0].stops.append(result.manifests[0].stops[0])
                if kind == "reversed": result.manifests[0].stops.reverse()
                if kind == "split": result.manifests.append(result.manifests[0].model_copy(deep=True))
                if kind == "overlap": result.unassignedOrders.append("unit-routing-id")
                if kind == "driver": result.manifests[0].driverId = "wrong"
                if kind == "foreign": result.manifests[0].orderIds.append("foreign")
                if kind == "sequence": result.manifests[0].stops[0].sequence = 9
                output = await self.solve(result)
                self.assertEqual(output.provenance.coverage.status, "INVALID")
                self.assertEqual(output.provenance.quality, "FAILED")

    async def test_empty_partial_and_complete_accounting(self):
        r = request(); r.vehicles = []
        out = await vrp.VrpService().optimize_routes(r)
        self.assertEqual(out.provenance.coverage.status, "COMPLETE")
        self.assertEqual(out.provenance.coverage.unassignedCount, 1)
        self.assertEqual(out.provenance.quality, "UNKNOWN")
        out = await self.solve(OptimizeVrpResponse(success=True, totalManifests=0, manifests=[], unassignedOrders=[]))
        self.assertEqual(out.provenance.coverage.status, "PARTIAL")

    async def test_duplicate_inputs(self):
        r = request(); r.orders.append(r.orders[0].model_copy())
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            out = await vrp.VrpService().optimize_routes(r)
        self.assertEqual(out.provenance.coverage.status, "INVALID")

    async def test_pending_stop_loss_and_preservation(self):
        r = request()
        from app.models.vrp_schemas import ManifestStopInput
        r.vehicles[0].pendingStops = [ManifestStopInput(sequence=1, orderId="pending", type="DELIVERY", lat=10, lng=106)]
        lost = vrp._coverage(r, solution())
        self.assertEqual(lost["pendingStopsPreserved"], "NO")
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False):
            out = await vrp.VrpService().optimize_routes(r)
        self.assertEqual(out.provenance.coverage.pendingStopsPreserved, "YES")

    async def test_concurrent_isolation_timestamps_fingerprint(self):
        async def solver(*args):
            await asyncio.sleep(0)
            return solution()
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", side_effect=solver), patch.object(vrp.VrpService, "_packing_rejects", return_value={}):
            outputs = await asyncio.gather(*(vrp.VrpService().optimize_routes(request()) for _ in range(3)))
        self.assertEqual(len({o.provenance.executionId for o in outputs}), 3)
        self.assertEqual(len({o.provenance.inputFingerprint for o in outputs}), 1)
        for output in outputs:
            p = output.provenance
            self.assertLessEqual(p.startedAt, p.completedAt)
            self.assertIsNotNone(p.completedAt.tzinfo)
        self.assertIsNone(vrp._execution_trace.get())

    async def test_concurrent_different_matrix_paths_do_not_leak(self):
        async def solver(orders, *args):
            await asyncio.sleep(0)
            if orders[0].weightKg == 2:
                vrp._observe_matrix_fallback()
            else:
                vrp._observe_matrix({"distances_km": [[0, 1], [1, 0]], "durations_min": [[0, 2], [2, 0]]}, 2, [])
                vrp._execution_trace.get()["metric_distance"] = "OSRM"
            vrp._observe_packing("vehicle", {"is_feasible": True})
            return solution()
        other = request(); other.orders[0].weightKg = 2
        with patch.object(vrp, "ORTOOLS_AVAILABLE", True), patch.object(vrp.VrpService, "_solve_with_ortools", side_effect=solver), patch.object(vrp.VrpService, "_packing_rejects", return_value={}):
            first, second = await asyncio.gather(vrp.VrpService().optimize_routes(request()), vrp.VrpService().optimize_routes(other))
        self.assertEqual(first.provenance.matrix.distanceSource, "OSRM")
        self.assertNotIn("MATRIX_FALLBACK", first.provenance.reasonCodes)
        self.assertEqual(second.provenance.matrix.distanceSource, "HAVERSINE")
        self.assertIn("MATRIX_FALLBACK", second.provenance.reasonCodes)
        self.assertNotEqual(first.provenance.inputFingerprint, second.provenance.inputFingerprint)

    async def test_execution_failure_preserves_exception(self):
        error = RuntimeError("original failure")
        with patch.object(vrp, "ORTOOLS_AVAILABLE", False), patch.object(vrp.VrpService, "_solve_with_heuristic", side_effect=error):
            with self.assertRaises(RuntimeError) as raised:
                await vrp.VrpService().optimize_routes(request())
        self.assertIs(raised.exception, error)
        self.assertEqual(error.vrp_provenance.quality, "FAILED")
        self.assertIsNone(vrp._execution_trace.get())


if __name__ == "__main__":
    unittest.main()
