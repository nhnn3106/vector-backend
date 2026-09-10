import os
import logging
from typing import List, Tuple, Dict, Any, Optional
import httpx

logger = logging.getLogger(__name__)


class OsrmService:
    def __init__(self, base_url: Optional[str] = None):
        self.base_url = base_url or os.getenv("OSRM_URL", "http://localhost:5000")

    async def get_route(self, coordinates: List[Tuple[float, float]]) -> Dict[str, Any]:
        """
        Fetch routing details between sequential coordinates.
        coordinates format: list of (lon, lat) tuples.
        """
        # Format: lon1,lat1;lon2,lat2;...
        coord_str = ";".join([f"{lon:.6f},{lat:.6f}" for lon, lat in coordinates])
        url = f"{self.base_url}/route/v1/driving/{coord_str}"

        params = {
            "overview": "full",
            "geometries": "geojson",
            "steps": "false"
        }

        async with httpx.AsyncClient(timeout=10.0) as client:
            try:
                response = await client.get(url, params=params)
                response.raise_for_status()
                data = response.json()

                if data.get("code") != "Ok" or not data.get("routes"):
                    raise Exception(f"OSRM Routing Error: {data.get('message', 'No route found')}")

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
                    "geometry": route["geometry"],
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

                return {
                    "distances_km": [[round(d / 1000.0, 2) if d is not None else 9999.0 for d in row] for row in data.get("distances", [])],
                    "durations_min": [[round(t / 60.0, 2) if t is not None else 9999.0 for t in row] for row in data.get("durations", [])]
                }
            except Exception as e:
                logger.error(f"Error fetching distance matrix from OSRM: {e}")
                raise e
