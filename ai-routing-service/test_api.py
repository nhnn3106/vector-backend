from fastapi.testclient import TestClient
from main import app

client = TestClient(app)

def test_optimize_vrp_api():
    payload = {
        "vehicles": [
            {
                "vehicleId": "veh-123",
                "driverId": "drv-123",
                "plateNumber": "59A-12345",
                "maxWeightKg": 1000.0,
                "boxLengthM": 3.0,
                "boxWidthM": 1.8,
                "boxHeightM": 1.7, # 9.18 m³
                "currentLocation": {
                    "lat": 10.8200,
                    "lng": 106.6850,
                    "address": "Depot Go Vap"
                }
            }
        ],
        "orders": [
            {
                "orderId": "ord-101",
                "orderCode": "ORD-101",
                "weightKg": 50.0,
                "lengthCm": 100.0,
                "widthCm": 60.0,
                "heightCm": 50.0, # 0.3 m³
                "pickup": {
                    "lat": 10.8225,
                    "lng": 106.6881,
                    "address": "12 Nguyen Van Bao, Go Vap"
                },
                "delivery": {
                    "lat": 10.7769,
                    "lng": 106.6953,
                    "address": "135 Nam Ky Khoi Nghia, Q1"
                }
            },
            {
                "orderId": "ord-102",
                "orderCode": "ORD-102",
                "weightKg": 30.0,
                "volumeCbm": 0.5,
                "pickup": {
                    "lat": 10.8240,
                    "lng": 106.6890,
                    "address": "18 Nguyen Van Bao, Go Vap"
                },
                "delivery": {
                    "lat": 10.8010,
                    "lng": 106.7110,
                    "address": "45 D2, Binh Thanh"
                }
            }
        ]
    }

    response = client.post("/api/v1/routing/optimize-vrp", json=payload)
    print("HTTP Status Code:", response.status_code)
    data = response.json()
    print("Response Body:", data)

    assert response.status_code == 200
    assert data["success"] is True
    assert data["totalManifests"] == 1
    manifest = data["manifests"][0]
    assert manifest["totalWeightKg"] == 80.0
    assert manifest["totalVolumeCbm"] == 0.8
    assert len(manifest["stops"]) == 4

    print("\n[SUCCESS] /api/v1/routing/optimize-vrp API integration test passed!")

if __name__ == "__main__":
    test_optimize_vrp_api()
