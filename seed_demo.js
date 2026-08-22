
const ORDER_URL = "http://localhost:8083/api/v1/orders";
const FLEET_URL = "http://localhost:8082/api/v1";

async function createDriver(name, license) {
    // Note: Creating a driver might require a userId from IAM, we will mock a UUID
    const uuid = crypto.randomUUID();
    const res = await fetch(`${FLEET_URL}/drivers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: uuid, licenseNumber: license })
    });
    if (!res.ok) console.error("Driver create failed:", await res.text());
    return await res.json();
}

async function createVehicle(plate, type) {
    const res = await fetch(`${FLEET_URL}/vehicles`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            plateNumber: plate,
            vehicleType: type,
            maxWeight: type === "TRUCK" ? 1500 : 500,
            boxLength: 3.2,
            boxWidth: 1.7,
            boxHeight: 1.8
        })
    });
    if (!res.ok) console.error("Vehicle create failed:", await res.text());
    return await res.json();
}

async function createOrder(senderName, recName, slat, slng, rlat, rlng) {
    const payload = {
        customerId: crypto.randomUUID(),
        shippingFee: 50000,
        paymentMethod: "CASH",
        serviceType: "STANDARD",
        contact: {
            senderName, senderPhone: "0123456789", senderAddress: "Pickup HCMC",
            senderLat: slat, senderLng: slng,
            receiverName: recName, receiverPhone: "0987654321", receiverAddress: "Delivery HCMC",
            receiverLat: rlat, receiverLng: rlng
        },
        items: [
            { itemName: "Ghe Sofa", quantity: 1, weight: 15, length: 100, width: 50, height: 50, isFragile: false }
        ]
    };
    const res = await fetch(ORDER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });
    if (!res.ok) console.error("Order create failed:", await res.text());
    return await res.json();
}

async function seed() {
    console.log("Seeding started...");
    
    // Create 2 Drivers
    // const d1 = await createDriver("Tai Xe 1", "B2-1234");
    // const d2 = await createDriver("Tai Xe 2", "C-5678");
    
    // Create 2 Vehicles
    // const v1 = await createVehicle("51C-123.45", "TRUCK");
    // const v2 = await createVehicle("59P-999.99", "VAN");

    // Assign Drivers to Vehicles ... (Skipping for now since Dispatcher pulls fallback if empty)

    // Create 5 Orders in HCMC
    const o1 = await createOrder("Shop A", "Khach 1", 10.8225, 106.6881, 10.7769, 106.6953); // Go Vap to Q1
    const o2 = await createOrder("Shop B", "Khach 2", 10.8000, 106.7000, 10.7500, 106.6500); // Binh Thanh to Q6
    const o3 = await createOrder("Shop C", "Khach 3", 10.8500, 106.6300, 10.7800, 106.7100); // Q12 to D2
    const o4 = await createOrder("Shop D", "Khach 4", 10.8100, 106.6600, 10.7600, 106.6700); // Tan Binh to Q5
    const o5 = await createOrder("Shop E", "Khach 5", 10.7900, 106.6800, 10.7400, 106.6200); // Phu Nhuan to Q8

    console.log("Seeding complete. 5 Orders created.");
}

seed();

