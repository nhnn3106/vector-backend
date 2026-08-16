from fastapi.testclient import TestClient
from main import app

client = TestClient(app)

def test_osrm_endpoints():
    # 1. Test /routes/calculate (From Go Vap to District 1)
    route_req = {
        "locations": [
            {"latitude": 10.8225, "longitude": 106.6881},
            {"latitude": 10.7769, "longitude": 106.6953}
        ]
    }
    res = client.post("/api/v1/routes/calculate", json=route_req)
    print("\n--- TEST /api/v1/routes/calculate ---")
    print("Status Code:", res.status_code)
    data = res.json()
    print("Provider:", data.get("provider"))
    print("Distance (km):", data.get("data", {}).get("distance_km"))
    print("Duration (mins):", data.get("data", {}).get("duration_minutes"))
    print("Geometry Type:", data.get("data", {}).get("geometry", {}).get("type"))

    assert res.status_code == 200
    assert data["provider"] == "osrm"
    assert data["data"]["distance_km"] > 0

    # 2. Test /pricing/quote
    quote_req = {
        "locations": [
            {"latitude": 10.8225, "longitude": 106.6881},
            {"latitude": 10.7769, "longitude": 106.6953}
        ],
        "service_type": "STANDARD"
    }
    res2 = client.post("/api/v1/pricing/quote", json=quote_req)
    print("\n--- TEST /api/v1/pricing/quote ---")
    print("Status Code:", res2.status_code)
    quote_data = res2.json()
    print("Shipping Fee (VND):", quote_data.get("data", {}).get("shippingFee"))
    print("Distance (km):", quote_data.get("data", {}).get("distanceKm"))

    assert res2.status_code == 200
    assert quote_data["success"] is True
    assert quote_data["data"]["shippingFee"] > 0

    print("\n[SUCCESS] OSRM Integration into AI Routing Service passed 100%!")


if __name__ == "__main__":
    test_osrm_endpoints()
