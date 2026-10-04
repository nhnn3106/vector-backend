const baseUrl = 'http://localhost:8080';

async function login() {
    console.log('Logging in...');
    const res = await fetch(`${baseUrl}/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'business01@vector.test', password: 'VectorDemo123!' })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Login failed: ${JSON.stringify(data)}`);
    return data.data.accessToken;
}

async function createOrder(token) {
    console.log('Creating order...');
    const orderPayload = {
        // Minimum valid order payload depending on what vector_order_service requires.
        // Wait, creating an order might require many fields.
        // Let's fetch an existing order from the database first, or get list of orders.
    };
}

async function cancelOrder(token, orderId, reasonCode, idempotencyKey, reasonNote = '') {
    console.log(`Cancelling order ${orderId} with key ${idempotencyKey}...`);
    const res = await fetch(`${baseUrl}/api/v1/orders/${orderId}/cancel`, {
        method: 'POST',
        headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
            'Idempotency-Key': idempotencyKey
        },
        body: JSON.stringify({ reasonCode, reasonNote })
    });
    const status = res.status;
    const data = await res.json().catch(() => null);
    console.log(`Status: ${status}`, data);
    return { status, data };
}

async function main() {
    try {
        const token = await login();
        console.log('Token acquired.');
        
        // Let's get existing orders
        const res = await fetch(`${baseUrl}/api/v1/orders?page=0&size=10`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const ordersData = await res.json();
        const orders = ordersData.data?.content || [];
        console.log('Orders:', orders.map(o => o.id + ' ' + o.status));

        if (orders.length > 0) {
            const testOrder = orders.find(o => o.status === 'DELAYED' || o.status === 'PENDING') || orders[0];
            const key = '550e8400-e29b-41d4-a716-446655440000';
            
            console.log('\n--- Test 1: First Cancellation ---');
            await cancelOrder(token, testOrder.id, 'CUSTOMER_CHANGED_MIND', key, 'Test note');

            console.log('\n--- Test 2: Replay Same Payload ---');
            await cancelOrder(token, testOrder.id, 'CUSTOMER_CHANGED_MIND', key, 'Test note');

            console.log('\n--- Test 3: Conflict Different Payload ---');
            await cancelOrder(token, testOrder.id, 'OTHER', key, 'Different payload');
        }
    } catch (e) {
        console.error(e);
    }
}
main();
