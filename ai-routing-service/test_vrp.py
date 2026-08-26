import urllib.request
import json

payload = {
    "orders": [
        {
            "orderId": "ord-001",
            "orderCode": "ORD-001",
            "weightKg": 50.0,
            "volumeCbm": 0.2,
            "pickup": { "address": "12 Nguyễn Văn Bảo, Gò Vấp", "lat": 10.8222, "lng": 106.6875 },
            "delivery": { "address": "100 Lê Lợi, Quận 1", "lat": 10.7769, "lng": 106.7009 }
        },
        {
            "orderId": "ord-002",
            "orderCode": "ORD-002",
            "weightKg": 80.0,
            "volumeCbm": 0.3,
            "pickup": { "address": "45 Phan Đăng Lưu, Phú Nhuận", "lat": 10.8012, "lng": 106.6881 },
            "delivery": { "address": "200 Nguyễn Thị Minh Khai, Quận 3", "lat": 10.7725, "lng": 106.6912 }
        }
    ],
    "vehicles": [
        {
            "vehicleId": "veh-001",
            "driverId": "drv-001",
            "plateNumber": "51K-888.88",
            "maxWeightKg": 500.0,
            "maxVolumeCbm": 2.0,
            "currentLocation": { "address": "Kho Trung Tâm", "lat": 10.8150, "lng": 106.6750 }
        }
    ]
}

req = urllib.request.Request(
    "http://localhost:8087/api/v1/routing/optimize-vrp",
    data=json.dumps(payload).encode("utf-8"),
    headers={"Content-Type": "application/json"}
)

try:
    with urllib.request.urlopen(req) as response:
        data = json.loads(response.read().decode("utf-8"))
        print(json.dumps(data, indent=2, ensure_ascii=False))
except Exception as e:
    print("Error:", e)
