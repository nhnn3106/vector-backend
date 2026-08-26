from app.models.vrp_schemas import (
    OptimizeVrpRequest,
    OrderDispatchInput,
    VehicleDispatchInput,
    LocationPoint,
)
from app.services.vrp_service import VrpService, ORTOOLS_AVAILABLE

print("==================================================")
print("OR-Tools Available in Container:", ORTOOLS_AVAILABLE)
print("==================================================")

orders = [
    OrderDispatchInput(
        orderId="ord-001",
        orderCode="ORD-001",
        weightKg=50.0,
        volumeCbm=0.2,
        pickup=LocationPoint(address="12 Nguyễn Văn Bảo, Gò Vấp", lat=10.8222, lng=106.6875),
        delivery=LocationPoint(address="100 Lê Lợi, Quận 1", lat=10.7769, lng=106.7009),
    ),
    OrderDispatchInput(
        orderId="ord-002",
        orderCode="ORD-002",
        weightKg=80.0,
        volumeCbm=0.3,
        pickup=LocationPoint(address="45 Phan Đăng Lưu, Phú Nhuận", lat=10.8012, lng=106.6881),
        delivery=LocationPoint(address="200 Nguyễn Thị Minh Khai, Quận 3", lat=10.7725, lng=106.6912),
    ),
]

vehicles = [
    VehicleDispatchInput(
        vehicleId="veh-001",
        driverId="drv-001",
        plateNumber="51K-888.88",
        maxWeightKg=500.0,
        maxVolumeCbm=2.0,
        currentLocation=LocationPoint(address="Kho Trung Tâm", lat=10.8150, lng=106.6750),
    )
]

request = OptimizeVrpRequest(orders=orders, vehicles=vehicles)
service = VrpService()
response = service.optimize_routes(request)

print(f"Total Manifests: {response.totalManifests}")
print(f"Unassigned Orders: {response.unassignedOrders}")
for m in response.manifests:
    print(f"\nManifest for Vehicle {m.plateNumber} (Driver: {m.driverId}):")
    print(f"  - Total Weight: {m.totalWeightKg} kg ({m.weightUtilizationPercent}%)")
    print(f"  - Total Volume: {m.totalVolumeCbm} m3 ({m.volumeUtilizationPercent}%)")
    print(f"  - Total Distance: {m.totalDistanceKm} km, Est Time: {m.estimatedMinutes} mins")
    print("  - Optimized Stops:")
    for s in m.stops:
        print(f"    [{s.sequence}] {s.type} - {s.orderCode}: {s.address} ({s.lat}, {s.lng})")
print("==================================================")
