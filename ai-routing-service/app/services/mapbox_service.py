import httpx
import os
import logging
from typing import List, Tuple

logger = logging.getLogger(__name__)

class MapboxService:
    def __init__(self):
        self.access_token = os.getenv("MAPBOX_ACCESS_TOKEN", "pk.test")
        self.base_url = "https://api.mapbox.com/directions/v5/mapbox/driving-traffic"

    async def get_route(self, coordinates: List[Tuple[float, float]]):
        # Format: lon,lat;lon,lat
        coord_str = ";".join([f"{lon},{lat}" for lon, lat in coordinates])
        url = f"{self.base_url}/{coord_str}"
        
        params = {
            "access_token": self.access_token,
            "geometries": "geojson",
            "overview": "full"
        }

        async with httpx.AsyncClient() as client:
            try:
                response = await client.get(url, params=params)
                response.raise_for_status()
                data = response.json()
                
                if data["code"] != "Ok":
                    raise Exception(f"Mapbox API error: {data['code']}")

                route = data["routes"][0]
                distance_km = route["distance"] / 1000.0
                duration_minutes = route["duration"] / 60.0
                
                return {
                    "distance_km": round(distance_km, 2),
                    "duration_minutes": round(duration_minutes, 2),
                    "geometry": route["geometry"]
                }
            except Exception as e:
                logger.error(f"Error fetching route from Mapbox: {e}")
                raise e
