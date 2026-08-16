from app.models.vrp_schemas import (
    OptimizeVrpRequest,
    OrderDispatchInput,
    VehicleDispatchInput,
    LocationPoint
)
from app.services.vrp_service import VrpOptimizationService


def test_vrp_dual_capacity():
    service = VrpOptimizationService()

    # Order 1: Heavy item (100 kg, 0.2 m³)
    # Order 2: Bulky item (10 kg, 3.5 m³ - large box: 200cm x 150cm x 116cm)
    # Order 3: Normal item (20 kg, 0.1 m³)
    orders = [
        OrderDispatchInput(
            orderId="order-uuid-1",
            orderCode="ORD-HEAVY",
            weightKg=100.0,
            volumeCbm=0.2,
            pickup=LocationPoint(lat=10.8225, lng=106.6881, address="12 Nguyen Van Bao, Go Vap"),
            delivery=LocationPoint(lat=10.7769, lng=106.6953, address="135 Nam Ky Khoi Nghia, Q1")
        ),
        OrderDispatchInput(
            orderId="order-uuid-2",
            orderCode="ORD-BULKY",
            weightKg=10.0,
            lengthCm=200.0,
            widthCm=150.0,
            heightCm=100.0, # 3.0 m³
            pickup=LocationPoint(lat=10.8240, lng=106.6890, address="18 Nguyen Van Bao, Go Vap"),
            delivery=LocationPoint(lat=10.8010, lng=106.7110, address="45 D2, Binh Thanh")
        ),
        OrderDispatchInput(
            orderId="order-uuid-3",
            orderCode="ORD-NORMAL",
            weightKg=20.0,
            volumeCbm=0.1,
            pickup=LocationPoint(lat=10.8210, lng=106.6870, address="5 Nguyen Van Bao, Go Vap"),
            delivery=LocationPoint(lat=10.7800, lng=106.7000, address="88 Hai Ba Trung, Q1")
        )
    ]

    # Small Van with box dimensions: 2.0m x 1.5m x 1.2m = 3.6 m³, Max Weight: 500 kg
    vehicles = [
        VehicleDispatchInput(
            vehicleId="vehicle-uuid-van",
            driverId="driver-uuid-1",
            plateNumber="51D-123.45",
            maxWeightKg=500.0,
            boxLengthM=2.0,
            boxWidthM=1.5,
            boxHeightM=1.2, # 3.6 m³ volume
            currentLocation=LocationPoint(lat=10.8200, lng=106.6850, address="Hub Go Vap")
        )
    ]

    req = OptimizeVrpRequest(orders=orders, vehicles=vehicles)
    res = service.optimize_routes(req)

    print("=== DUAL-CAPACITY (WEIGHT & VOLUME) VRP TEST ===")
    print(f"Success: {res.success}")
    print(f"Total Manifests: {res.totalManifests}")
    print(f"Unassigned Orders: {res.unassignedOrders}")

    assert res.success is True
    assert res.totalManifests == 1

    manifest = res.manifests[0]
    print(f"\nManifest Details:")
    print(f"  Driver: {manifest.driverId} | Vehicle: {manifest.vehicleId} ({manifest.plateNumber})")
    print(f"  Total Weight: {manifest.totalWeightKg} kg (Util: {manifest.weightUtilizationPercent}%)")
    print(f"  Total Volume: {manifest.totalVolumeCbm} m³ (Util: {manifest.volumeUtilizationPercent}%)")
    print(f"  Total Distance: {manifest.totalDistanceKm} km | Est Duration: {manifest.estimatedMinutes} mins")
    print(f"  Assigned Orders: {manifest.orderIds}")

    print("\nStops Sequence:")
    for s in manifest.stops:
        print(f"  Stop #{s.sequence} | [{s.type}] {s.orderCode} | {s.address}")

    # Verify that total weight <= 500 kg and total volume <= 3.6 m³
    assert manifest.totalWeightKg <= 500.0
    assert manifest.totalVolumeCbm <= 3.6

    print("\n[SUCCESS] Dual capacity (Weight + Volume) VRP tests passed!")


if __name__ == "__main__":
    test_vrp_dual_capacity()
