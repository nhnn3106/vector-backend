const express = require('express');
const cors = require('cors');
const { io } = require('socket.io-client');
const path = require('path');

const PORT = process.env.PORT || 8089;
const LOCATION_SERVICE_URL = process.env.LOCATION_SERVICE_URL || 'ws://localhost:8085';
const IAM_SERVICE_URL = process.env.IAM_SERVICE_URL || 'http://localhost:8081';
const DISPATCHER_SERVICE_URL = process.env.DISPATCHER_SERVICE_URL || 'http://localhost:8086';
const MOCK_DRIVER_PASSWORD = process.env.MOCK_DRIVER_PASSWORD || 'VectorDemo123!';

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

console.log(`Connecting to ${LOCATION_SERVICE_URL}...`);
const socket = io(LOCATION_SERVICE_URL);

// HCMC bounds roughly
const LAT_MIN = 10.7;
const LAT_MAX = 10.85;
const LNG_MIN = 106.6;
const LNG_MAX = 106.75;

// These must stay aligned with IAM's development seed (DataSeeder). The
// simulator resolves their Fleet profiles at startup instead of persisting
// generated UUIDs, which change whenever the development database is reset.
const MOCK_DRIVER_ACCOUNTS = Object.freeze([
  { email: 'driver01@vector.test', fullName: 'Vector Driver 01', phoneNumber: '0900000201' },
  { email: 'driver02@vector.test', fullName: 'Vector Driver 02', phoneNumber: '0900000202' },
  { email: 'driver03@vector.test', fullName: 'Vector Driver 03', phoneNumber: '0900000203' },
  { email: 'driver04@vector.test', fullName: 'Vector Driver 04', phoneNumber: '0900000204' },
  { email: 'driver05@vector.test', fullName: 'Vector Driver 05', phoneNumber: '0900000205' }
]);

// Dynamic simulator entries resolved from Fleet profiles for the accounts above.
let drivers = [];
const driverAccessTokensByEmail = new Map();

async function authenticateMockDriver(account) {
  const response = await fetch(`${IAM_SERVICE_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: account.email, password: MOCK_DRIVER_PASSWORD })
  });
  if (!response.ok) {
    throw new Error(`IAM login failed with HTTP ${response.status}`);
  }

  const payload = await response.json();
  const accessToken = payload?.data?.accessToken;
  if (!accessToken) {
    throw new Error('IAM login response did not include an access token');
  }
  driverAccessTokensByEmail.set(account.email, accessToken);
}

async function authenticateMockDrivers() {
  const results = await Promise.allSettled(MOCK_DRIVER_ACCOUNTS.map(authenticateMockDriver));
  const failedEmails = results
    .map((result, index) => result.status === 'rejected' ? MOCK_DRIVER_ACCOUNTS[index].email : null)
    .filter(Boolean);
  if (failedEmails.length > 0) {
    console.error(`Could not authenticate mock drivers: ${failedEmails.join(', ')}`);
  } else {
    console.log(`Authenticated ${MOCK_DRIVER_ACCOUNTS.length} mock driver sessions for simulator actions`);
  }
}

async function fetchDrivers() {
  try {
    const res = await fetch('http://localhost:8082/api/v1/drivers');
    if (res.ok) {
      const data = await res.json();
      const driverList = Array.isArray(data) ? data : (data.data || []);

      const fleetDriversByPhone = new Map(driverList.map(driver => [driver.phoneNumber, driver]));
      const simulatorStateByDriverId = new Map(drivers.map(driver => [driver.driverId, driver]));
      const missingAccounts = [];

      drivers = MOCK_DRIVER_ACCOUNTS.flatMap(account => {
        const fleetDriver = fleetDriversByPhone.get(account.phoneNumber);
        if (!fleetDriver || fleetDriver.fullName !== account.fullName) {
          missingAccounts.push(account.email);
          return [];
        }

        const existingState = simulatorStateByDriverId.get(fleetDriver.id);
        return [{
          driverId: fleetDriver.id,
          userId: fleetDriver.userId,
          email: account.email,
          displayName: account.fullName,
          lat: LAT_MIN + Math.random() * (LAT_MAX - LAT_MIN),
          lng: LNG_MIN + Math.random() * (LNG_MAX - LNG_MIN),
          // Fleet is the operational availability source of truth. The
          // simulator keeps its last generated coordinate but must not keep a
          // stale local ONLINE/OFFLINE state after Dispatcher changes it.
          status: fleetDriver.status || existingState?.status || 'OFFLINE'
        }];
      });

      if (missingAccounts.length > 0) {
        console.warn(`Mock driver Fleet profiles are not ready: ${missingAccounts.join(', ')}`);
      }
      console.log(`Resolved ${drivers.length}/${MOCK_DRIVER_ACCOUNTS.length} seeded mock drivers from fleet-service`);
    } else {
      console.error('Failed to fetch drivers from fleet-service, status:', res.status);
    }
  } catch (err) {
    console.error('Error fetching drivers from fleet-service:', err.message);
  }
}
Promise.all([fetchDrivers(), authenticateMockDrivers()]);

async function syncFleetDriverStatuses() {
  try {
    const response = await fetch('http://localhost:8082/api/v1/drivers');
    if (!response.ok) return;

    const payload = await response.json();
    const fleetDrivers = Array.isArray(payload) ? payload : (payload.data || []);
    const statusByDriverId = new Map(fleetDrivers.map(driver => [driver.id, driver.status]));
    drivers.forEach(driver => {
      const fleetStatus = statusByDriverId.get(driver.driverId);
      if (fleetStatus) driver.status = fleetStatus;
    });
  } catch (error) {
    console.error('Could not synchronize simulator statuses from fleet-service:', error.message);
  }
}

app.get('/api/drivers', async (req, res) => {
  await syncFleetDriverStatuses();
  res.json(drivers);
});

app.post('/api/drivers/:id/status', (req, res) => {
  const driver = drivers.find(d => d.driverId === req.params.id);
  if (driver) {
    driver.status = req.body.status;
    res.json(driver);
  } else {
    res.status(404).json({ error: 'Not found' });
  }
});

async function forwardDispatcherAction(req, res, path) {
  const driver = drivers.find((item) => item.driverId === req.body.driverId);
  if (!driver) {
    return res.status(404).json({ error: 'Mock driver was not found' });
  }

  try {
    if (!driverAccessTokensByEmail.has(driver.email)) {
      await authenticateMockDriver(MOCK_DRIVER_ACCOUNTS.find((account) => account.email === driver.email));
    }

    const send = async () => fetch(`${DISPATCHER_SERVICE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${driverAccessTokensByEmail.get(driver.email)}`
      },
      body: JSON.stringify({ driverId: driver.driverId })
    });

    let response = await send();
    if (response.status === 401) {
      await authenticateMockDriver(MOCK_DRIVER_ACCOUNTS.find((account) => account.email === driver.email));
      response = await send();
    }

    const payload = await response.text();
    res.status(response.status)
      .type(response.headers.get('content-type') || 'application/json')
      .send(payload);
  } catch (error) {
    console.error(`Dispatcher action ${path} failed for ${driver.email}:`, error.message);
    res.status(502).json({ error: 'Could not authenticate the mock driver or contact dispatcher-service' });
  }
}

app.post('/api/manifests/:id/accept', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/manifests/${req.params.id}/accept`));

app.post('/api/manifests/:id/reject', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/manifests/${req.params.id}/reject`));

app.post('/api/addon-offers/:id/accept', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/addon-offers/${req.params.id}/accept`));

app.post('/api/addon-offers/:id/reject', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/addon-offers/${req.params.id}/reject`));

socket.on('connect', () => {
  console.log(`Connected to location-service via WebSocket. Socket ID: ${socket.id}`);
  
  // Start simulation loop
  setInterval(() => {
    drivers.forEach(driver => {
      if (driver.status === 'OFFLINE') return; // Don't emit if offline

      // Move slightly (random walk)
      driver.lat += (Math.random() - 0.5) * 0.002;
      driver.lng += (Math.random() - 0.5) * 0.002;

      // Keep within bounds
      driver.lat = Math.max(LAT_MIN, Math.min(LAT_MAX, driver.lat));
      driver.lng = Math.max(LNG_MIN, Math.min(LNG_MAX, driver.lng));

      socket.emit('updateLocation', {
        driverId: driver.driverId,
        latitude: driver.lat,
        longitude: driver.lng
      });
    });
  }, 3000); // Send location every 3 seconds
});

socket.on('disconnect', () => {
  console.log('Disconnected from location-service');
});

socket.on('connect_error', (error) => {
  console.error('Connection Error:', error.message);
});

app.listen(PORT, () => {
  console.log(`Driver Simulator Web UI running at http://localhost:${PORT}`);
});
