"""Distance-matrix adapters used to isolate matrix time from solver time.

Both adapters patch the SAME production boundary that the OR-Tools branch calls -
``app.services.vrp_service.OsrmService.get_distance_matrix`` - which is exactly
the seam the existing ``test_ortools_routing.py`` suite uses. Nothing inside
``VrpService._solve_with_ortools`` is mocked; only the OSRM I/O boundary is
replaced (solver-only) or wrapped for timing (local-integration).

Each adapter records the wall time spent building/fetching the matrix into
``TimingHolder.matrix_ns`` using ``time.perf_counter_ns`` (high-resolution,
monotonic). The benchmark runner then derives::

    solver_duration_ms = total_optimize_ms - matrix_duration_ms

* :class:`HaversineMatrixAdapter` - solver-only. Deterministic, fully local,
  computed with the production ``VrpService.haversine_distance`` formula. No
  network, no OSRM, no Mapbox.
* :class:`LocalOsrmMatrixAdapter` - local-integration. Delegates to the REAL
  ``OsrmService.get_distance_matrix`` (the local ``vector_osrm`` container) and
  only times it. Never calls Mapbox.
"""

from __future__ import annotations

import time
from contextlib import contextmanager
from typing import Any, Dict, List, Tuple
from unittest.mock import patch


class TimingHolder:
    """Mutable sink for the most recent matrix build/fetch time (nanoseconds)."""

    def __init__(self) -> None:
        self.matrix_ns: int = 0
        self.calls: int = 0

    def reset(self) -> None:
        self.matrix_ns = 0
        self.calls = 0


def _haversine_matrix(coordinates: List[Tuple[float, float]]) -> Dict[str, Any]:
    """Build an OSRM-shaped matrix from (lon, lat) coords via haversine.

    Uses the production formula so distances are consistent with what the solver
    would see under the Haversine fallback path. Deterministic given the coords.
    """
    from app.services.vrp_service import VrpService

    hv = VrpService.haversine_distance
    size = len(coordinates)
    # coordinates are (lon, lat); haversine takes (lat, lon).
    lat_lng = [(lat, lon) for lon, lat in coordinates]

    distances: List[List[float]] = [[0.0] * size for _ in range(size)]
    durations: List[List[float]] = [[0.0] * size for _ in range(size)]
    for i in range(size):
        lat_i, lon_i = lat_lng[i]
        for j in range(size):
            if i == j:
                continue
            lat_j, lon_j = lat_lng[j]
            d_km = hv(lat_i, lon_i, lat_j, lon_j)
            distances[i][j] = d_km
            durations[i][j] = round((d_km / 30.0) * 60.0, 2)  # 30 km/h, matches prod fallback
    return {"distances_km": distances, "durations_min": durations}


class HaversineMatrixAdapter:
    """Solver-only: deterministic local haversine matrix, timed."""

    mode = "solver-only"
    matrix_source = "haversine-local"

    def __init__(self, holder: TimingHolder) -> None:
        self.holder = holder

    async def __call__(self, coordinates, *args, **kwargs) -> Dict[str, Any]:
        start = time.perf_counter_ns()
        result = _haversine_matrix(list(coordinates))
        self.holder.matrix_ns = time.perf_counter_ns() - start
        self.holder.calls += 1
        return result

    @contextmanager
    def patched(self):
        with patch(
            "app.services.vrp_service.OsrmService.get_distance_matrix",
            new=self,
        ):
            yield self


class LocalOsrmMatrixAdapter:
    """Local-integration: delegate to real OSRM, only measure its time."""

    mode = "local-integration"
    matrix_source = "osrm-local"

    def __init__(self, holder: TimingHolder) -> None:
        self.holder = holder
        # Capture the unbound original before patching so we can call through.
        from app.services.osrm_service import OsrmService

        self._original = OsrmService.get_distance_matrix

    async def _call(self, coordinates) -> Dict[str, Any]:
        from app.services.osrm_service import OsrmService

        client = OsrmService()  # reads OSRM_URL from env (http://osrm:5000 in-cluster)
        start = time.perf_counter_ns()
        result = await self._original(client, coordinates)
        self.holder.matrix_ns = time.perf_counter_ns() - start
        self.holder.calls += 1
        return result

    async def __call__(self, coordinates, *args, **kwargs) -> Dict[str, Any]:
        return await self._call(coordinates)

    @contextmanager
    def patched(self):
        with patch(
            "app.services.vrp_service.OsrmService.get_distance_matrix",
            new=self,
        ):
            yield self
