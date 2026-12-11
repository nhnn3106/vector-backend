import os
import logging
from typing import List, Tuple, Dict, Any, Optional
import httpx

logger = logging.getLogger(__name__)

DEFAULT_MAX_SNAP_METERS = 500.0


class OsrmOutOfCoverageError(Exception):
    """Một toạ độ nằm ngoài vùng bản đồ OSRM đang nạp.

    OSRM không báo lỗi khi toạ độ ở ngoài bản đồ: nó lặng lẽ gắn điểm đó vào
    con đường gần nhất nó có rồi trả ``code: "Ok"``. Bản đồ local chỉ có nội
    thành TP.HCM (xem setup-osrm-hcmc.ps1), nên một điểm giao ở Buôn Ma Thuột bị
    kéo về mép TP.HCM và tuyến 330km được tính thành 22km. Ném lỗi này để phía
    gọi rơi xuống nhánh dự phòng sẵn có (Mapbox cho báo giá, haversine cho ma
    trận VRP) thay vì dùng một quãng đường sai.
    """


def _max_snap_meters() -> float:
    try:
        value = float(os.getenv("OSRM_MAX_SNAP_METERS", DEFAULT_MAX_SNAP_METERS))
    except ValueError:
        return DEFAULT_MAX_SNAP_METERS
    return value if value > 0 else DEFAULT_MAX_SNAP_METERS


def assert_waypoints_snapped(waypoints: List[Dict[str, Any]], max_snap_meters: float) -> None:
    """Ném OsrmOutOfCoverageError nếu điểm nào bị gắn xa toạ độ gốc hơn ngưỡng."""
    for index, waypoint in enumerate(waypoints or []):
        snapped = waypoint.get("distance")
        if snapped is not None and snapped > max_snap_meters:
            raise OsrmOutOfCoverageError(
                "Toạ độ #{} cách con đường gần nhất trên bản đồ OSRM {:.0f}m (> {:.0f}m): "
                "nằm ngoài vùng bản đồ.".format(index, snapped, max_snap_meters)
            )


class OsrmService:
    def __init__(self, base_url: Optional[str] = None, max_snap_meters: Optional[float] = None):
        self.base_url = base_url or os.getenv("OSRM_URL", "http://localhost:5000")
        self.max_snap_meters = max_snap_meters or _max_snap_meters()

    async def get_route(
        self,
        coordinates: List[Tuple[float, float]],
        include_geometry: bool = True,
        timeout_seconds: float = 10.0,
    ) -> Dict[str, Any]:
        """
        Fetch routing details between sequential coordinates.
        coordinates format: list of (lon, lat) tuples.
        include_geometry=False: chỉ cần quãng đường/thời gian (báo giá) nên không bắt
        OSRM dựng và gửi cả đường vẽ.
        timeout_seconds: báo giá đặt ngắn (QUOTE_OSRM_TIMEOUT_MS) để rơi về ước tính
        thay vì bắt doanh nghiệp chờ khi OSRM đang bận ma trận VRP.
        """
        # Format: lon1,lat1;lon2,lat2;...
        coord_str = ";".join([f"{lon:.6f},{lat:.6f}" for lon, lat in coordinates])
        url = f"{self.base_url}/route/v1/driving/{coord_str}"

        params = {
            "overview": "full" if include_geometry else "false",
            "geometries": "geojson",
            "steps": "false"
        }

        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            try:
                response = await client.get(url, params=params)
                response.raise_for_status()
                data = response.json()

                if data.get("code") != "Ok" or not data.get("routes"):
                    raise Exception(f"OSRM Routing Error: {data.get('message', 'No route found')}")
                assert_waypoints_snapped(data.get("waypoints", []), self.max_snap_meters)

                route = data["routes"][0]
                distance_km = route["distance"] / 1000.0
                duration_minutes = route["duration"] / 60.0
                legs = route.get("legs", [])
                if len(legs) != len(coordinates) - 1:
                    raise Exception("OSRM returned an invalid number of route legs")
                leg_durations_seconds = [
                    max(0, round(float(leg["duration"]))) for leg in legs
                ]

                return {
                    "distance_km": round(distance_km, 2),
                    "duration_minutes": round(duration_minutes, 2),
                    "geometry": route.get("geometry") if include_geometry else None,
                    "leg_durations_seconds": leg_durations_seconds,
                }
            except Exception as e:
                logger.error(f"Error fetching route from OSRM: {e}")
                raise e

    async def get_distance_matrix(self, coordinates: List[Tuple[float, float]]) -> Dict[str, Any]:
        """
        Fetch N x N distance and duration matrix for coordinates.
        coordinates format: list of (lon, lat) tuples.
        """
        coord_str = ";".join([f"{lon:.6f},{lat:.6f}" for lon, lat in coordinates])
        url = f"{self.base_url}/table/v1/driving/{coord_str}"

        params = {
            "annotations": "distance,duration"
        }

        async with httpx.AsyncClient(timeout=15.0) as client:
            try:
                response = await client.get(url, params=params)
                response.raise_for_status()
                data = response.json()

                if data.get("code") != "Ok":
                    raise Exception(f"OSRM Table Error: {data.get('message', 'Failed to fetch matrix')}")
                # Không dùng sources/destinations riêng nên hai mảng trùng nhau; kiểm cả hai cho chắc.
                assert_waypoints_snapped(data.get("sources", []), self.max_snap_meters)
                assert_waypoints_snapped(data.get("destinations", []), self.max_snap_meters)

                return {
                    "distances_km": [[round(d / 1000.0, 2) if d is not None else 9999.0 for d in row] for row in data.get("distances", [])],
                    "durations_min": [[round(t / 60.0, 2) if t is not None else 9999.0 for t in row] for row in data.get("durations", [])]
                }
            except Exception as e:
                logger.error(f"Error fetching distance matrix from OSRM: {e}")
                raise e
