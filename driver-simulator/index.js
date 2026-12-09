const express = require('express');
const cors = require('cors');
const { io } = require('socket.io-client');
const path = require('path');

// Chay truc tiep ngoai Docker (`node index.js`) khong duoc docker-compose bom
// bien moi truong nua, nen tu nap file .env dung chung o goc vector-backend -
// cung file ma iam-service dang doc INTERNAL_API_KEY, tranh phai set tay moi
// lan mo terminal moi.
// .env rieng cua simulator (vd tro gateway EC2) uu tien, roi moi toi .env chung.
require('dotenv').config({ path: path.join(__dirname, '.env') });

// Expo's driver app runs Metro on 9090, so keep the simulator UI on its own
// default port. Override with PORT when a different port is required.
const PORT = process.env.PORT || 9091; // 8089 belongs to chat-service
const API_GATEWAY_URL = (process.env.API_GATEWAY_URL || 'http://localhost:8080').replace(/\/$/, '');
const LOCATION_SOCKET_PATH = process.env.LOCATION_SOCKET_PATH || '/location/socket.io';
const DISPATCH_SOCKET_PATH = process.env.DISPATCH_SOCKET_PATH || '/dispatch/socket.io';
// Khong con dang nhap bang mat khau that (/v1/auth/login) - endpoint do tao
// mot dong Session that trong iam-service, tranh chap voi co che single-session
// (mot tai khoan chi duoc dang nhap 1 thiet bi) khi app mobile that cung dang
// nhap chinh tai khoan driver test nay de kiem tra man hinh nhan cuoc. Dung
// /v1/auth/simulator-token: cap token doc lap, khong tao Session nao.
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY;
// IAM access tokens are short-lived (30 min in local dev). Re-login well
// before that so long-running sockets and polling never see a stale token.
const TOKEN_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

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

// Ngoai 5 tai khoan seed o tren, simulator lay THEM moi tai xe da duyet KYC,
// khong bi khoa tu fleet-service (vd tai xe vua dang ky tren EC2) de test.
// Tai xe dang ky moi khong co email -> dang nhap simulator-token bang SĐT.
// Bo qua tai khoan kiem thu tai (perf-drv-NNN, SĐT 0981xxxxxx) cho khoi mo
// hang tram socket; doi bang SIMULATOR_EXCLUDE_PHONE_PREFIXES (rong = lay het).
const EXCLUDE_PHONE_PREFIXES = (process.env.SIMULATOR_EXCLUDE_PHONE_PREFIXES ?? '0981')
  .split(',').map(prefix => prefix.trim()).filter(Boolean);
// Chu ky lay lai danh sach tai xe de tai xe moi duyet tu hien ra, khong can
// khoi dong lai simulator.
const DRIVER_LIST_REFRESH_INTERVAL_MS = Number(process.env.SIMULATOR_DRIVER_REFRESH_MS) || 60 * 1000;

// Dynamic simulator entries resolved from Fleet profiles.
let drivers = [];
// Token theo SĐT (dinh danh dang nhap ma tai xe nao cung co).
const driverAccessTokensByPhone = new Map();
const locationSocketsByDriverId = new Map();
const dispatchSocketsByDriverId = new Map();

function hasDriverToken(driver) {
  return driverAccessTokensByPhone.has(driver.phoneNumber);
}

function driverToken(driver) {
  return driverAccessTokensByPhone.get(driver.phoneNumber);
}

// account/driver chi can phoneNumber.
async function authenticateMockDriver(account) {
  // IAM is exposed through Gateway at /v1/auth. /api/v1/auth is public too,
  // but it is proxied without a path rewrite and reaches an IAM 404.
  const response = await fetch(`${API_GATEWAY_URL}/v1/auth/simulator-token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Api-Key': INTERNAL_API_KEY || ''
    },
    body: JSON.stringify({ username: account.phoneNumber })
  });
  if (!response.ok) {
    throw new Error(`Simulator token request failed with HTTP ${response.status}`);
  }

  const payload = await response.json();
  const accessToken = payload?.data?.accessToken;
  if (!accessToken) {
    throw new Error('Simulator token response did not include an access token');
  }
  driverAccessTokensByPhone.set(account.phoneNumber, accessToken);
}

// Lan dau: chi 5 tai khoan seed (can it nhat 1 token de doc danh sach
// fleet). Sau do: moi tai xe dang co trong danh sach.
async function authenticateMockDrivers(accounts = drivers.length > 0 ? drivers : MOCK_DRIVER_ACCOUNTS) {
  if (!INTERNAL_API_KEY) {
    console.error(
      'INTERNAL_API_KEY chua duoc cau hinh - driver-simulator khong the lay ' +
      'simulator token. Set bien moi truong INTERNAL_API_KEY trung voi gia ' +
      'tri iam-service dang dung (xem vector-backend/.env).'
    );
    return;
  }
  if (accounts.length === 0) return;
  const results = await Promise.allSettled(accounts.map(authenticateMockDriver));
  const failedPhones = results
    .map((result, index) => result.status === 'rejected' ? accounts[index].phoneNumber : null)
    .filter(Boolean);
  if (failedPhones.length > 0) {
    console.error(`Could not authenticate mock drivers: ${failedPhones.join(', ')}`);
  }
  console.log(`Authenticated ${accounts.length - failedPhones.length}/${accounts.length} driver sessions for simulator actions`);
}

function connectLocationSocket(driver) {
  if (locationSocketsByDriverId.has(driver.driverId)) return;

  if (!hasDriverToken(driver)) return;

  const socket = io(API_GATEWAY_URL, {
    path: LOCATION_SOCKET_PATH,
    // Callback instead of a static object: socket.io-client re-invokes this
    // on every (re)connect, so a token refreshed after this socket was first
    // created is still picked up instead of reconnecting with a stale one.
    auth: (callback) => callback({ token: driverToken(driver) }),
  });
  locationSocketsByDriverId.set(driver.driverId, socket);

  socket.on('connect', () => {
    console.log(`Location socket connected for ${driver.displayName}: ${socket.id}`);
  });
  socket.on('disconnect', () => {
    console.log(`Location socket disconnected for ${driver.displayName}`);
  });
  socket.on('connect_error', (error) => {
    console.error(`Location socket error for ${driver.displayName}:`, error.message);
  });
}

function connectDispatchSocket(driver) {
  if (dispatchSocketsByDriverId.has(driver.driverId)) return;

  if (!hasDriverToken(driver)) return;

  const socket = io(API_GATEWAY_URL, {
    path: DISPATCH_SOCKET_PATH,
    query: { driverId: driver.driverId },
    // See connectLocationSocket: read the token fresh on every (re)connect.
    auth: (callback) => callback({ token: driverToken(driver) }),
  });
  dispatchSocketsByDriverId.set(driver.driverId, socket);

  socket.on('connect', () => {
    console.log(`Dispatch socket connected for ${driver.displayName}: ${socket.id}`);
  });
  socket.on('manifest.offered', (manifest) => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) currentDriver.activeManifest = { ...manifest, status: manifest.status || 'OFFERED' };
  });
  // dispatch.gateway.ts#emitManifestAccepted sends this directly to the
  // accepting driver's socket on OFFERED -> ASSIGNED. Without this handler
  // the panel kept showing "OFFERED / Respond within Xs" for the rest of the
  // manifest's lifetime (Accept/Reject buttons and all) since nothing ever
  // told this driver's in-memory state the offer had been accepted.
  socket.on('manifest.accepted', (manifest) => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) currentDriver.activeManifest = manifest;
  });
  socket.on('manifest.rejected', (manifest) => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) currentDriver.activeManifest = manifest;
  });
  socket.on('manifest.addon.offered', (offer) => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) currentDriver.addonOffer = offer;
  });
  socket.on('manifest.addon.accepted', (payload) => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) {
      currentDriver.addonOffer = null;
      if (payload.manifest) currentDriver.activeManifest = payload.manifest;
    }
  });
  socket.on('manifest.addon.rejected', () => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) currentDriver.addonOffer = null;
  });
  socket.on('manifest.addon.expired', () => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) currentDriver.addonOffer = null;
  });
  socket.on('manifest.updated', (manifest) => {
    const currentDriver = drivers.find((item) => item.driverId === driver.driverId);
    if (currentDriver) currentDriver.activeManifest = manifest;
  });
  socket.on('connect_error', (error) => {
    console.error(`Dispatch socket error for ${driver.displayName}:`, error.message);
  });
}

// fleet-service now requires authentication on every endpoint (see its
// SecurityConfig: "Mọi endpoint đều yêu cầu xác thực"). Any authenticated
// mock driver's token is enough to read the driver list — it's not
// role-restricted, just `anyRequest().authenticated()`.
function anyDriverAuthHeaders() {
  for (const token of driverAccessTokensByPhone.values()) {
    if (token) return { Authorization: `Bearer ${token}` };
  }
  return {};
}

// Manifest statuses that still belong to a driver operationally (mirrors the
// partial unique index in dispatcher-service's Manifest entity).
const ACTIVE_MANIFEST_STATUSES = new Set(['OFFERED', 'ASSIGNED', 'IN_PROGRESS']);

async function fetchActiveManifestsByDriverId() {
  try {
    const response = await fetch(`${API_GATEWAY_URL}/api/v1/manifests`, { headers: anyDriverAuthHeaders() });
    if (!response.ok) return new Map();
    const payload = await response.json();
    const manifests = Array.isArray(payload) ? payload : (payload.data || []);
    // dispatcher-service returns every manifest ever created (no driverId
    // filter, no pagination), ordered newest-first. `new Map(arr.map(...))`
    // keeps the LAST entry per key, which after months of test data means
    // the OLDEST active-status manifest for a driver silently wins over
    // their current one (e.g. a driver mid-delivery showing a stale
    // "OFFERED" from a manifest accepted and finished long ago). Keep the
    // first (newest) match per driverId instead.
    const activeManifestsByDriverId = new Map();
    for (const manifest of manifests) {
      if (!manifest.driverId || !ACTIVE_MANIFEST_STATUSES.has(manifest.status)) continue;
      if (!activeManifestsByDriverId.has(manifest.driverId)) {
        activeManifestsByDriverId.set(manifest.driverId, manifest);
      }
    }
    return activeManifestsByDriverId;
  } catch (error) {
    console.error('Could not rehydrate active manifests from dispatcher-service:', error.message);
    return new Map();
  }
}

async function fetchPendingAddonOfferForDriver(driver) {
  if (!hasDriverToken(driver)) return null;
  try {
    const response = await fetch(
      `${API_GATEWAY_URL}/api/v1/drivers/${driver.driverId}/addon-offers?status=PENDING`,
      { headers: { Authorization: `Bearer ${driverToken(driver)}` } },
    );
    if (!response.ok) return null;
    const payload = await response.json();
    const offers = payload?.data || [];
    return offers[0] || null;
  } catch (error) {
    console.error(`Could not rehydrate add-on offer for ${driver.phoneNumber}:`, error.message);
    return null;
  }
}

// The simulator process restarts far more often than a real driver's phone
// reboots (nodemon, deploys, crashes). Without this, every restart wiped
// activeManifest/addonOffer back to null even though dispatcher-service still
// considered the manifest assigned to the driver, making in-flight test
// orders vanish from the panel. Re-derive that state from dispatcher-service
// instead of assuming a fresh start whenever a driver has no prior in-memory
// state to carry forward.
async function rehydrateManifestState(driversNeedingRehydration) {
  if (driversNeedingRehydration.length === 0) return;

  const activeManifestsByDriverId = await fetchActiveManifestsByDriverId();
  await Promise.all(driversNeedingRehydration.map(async (driver) => {
    driver.activeManifest = activeManifestsByDriverId.get(driver.driverId) || null;
    driver.addonOffer = driver.activeManifest ? await fetchPendingAddonOfferForDriver(driver) : null;
  }));
}

async function fetchDrivers() {
  try {
    const res = await fetch(`${API_GATEWAY_URL}/api/v1/drivers`, { headers: anyDriverAuthHeaders() });
    if (res.ok) {
      const data = await res.json();
      const driverList = Array.isArray(data) ? data : (data.data || []);

      const fleetDriversByPhone = new Map(driverList.map(driver => [driver.phoneNumber, driver]));
      const simulatorStateByDriverId = new Map(drivers.map(driver => [driver.driverId, driver]));
      const missingAccounts = [];
      const driversNeedingRehydration = [];

      // 1) 5 tai khoan seed: khop theo SĐT (khong so ten - ten tren may du
      // lieu da doi thanh ten that 06/12/2026).
      const seedPhones = new Set(MOCK_DRIVER_ACCOUNTS.map(account => account.phoneNumber));
      const selected = MOCK_DRIVER_ACCOUNTS.flatMap(account => {
        const fleetDriver = fleetDriversByPhone.get(account.phoneNumber);
        if (!fleetDriver) {
          missingAccounts.push(account.email);
          return [];
        }
        // So tren ghim ban do lay tu email (driver01 -> 1), khong tu ten.
        const pinLabel = String(Number(account.email.match(/\d+/)?.[0] || 0) || '?');
        return [{ fleetDriver, email: account.email, fallbackName: account.fullName, pinLabel }];
      });

      // 2) Moi tai xe khac da duyet KYC, khong bi khoa (vd vua dang ky).
      const registeredDrivers = driverList
        .filter(driver => driver.phoneNumber && !seedPhones.has(driver.phoneNumber))
        .filter(driver => driver.verifyStatus === 'APPROVED' && !driver.accountLocked)
        .filter(driver => !EXCLUDE_PHONE_PREFIXES.some(prefix => driver.phoneNumber.startsWith(prefix)))
        .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || '', 'vi'));
      registeredDrivers.forEach(fleetDriver => selected.push({
        fleetDriver,
        email: null,
        fallbackName: fleetDriver.phoneNumber,
        pinLabel: fleetDriver.phoneNumber.slice(-2),
      }));

      drivers = selected.map(({ fleetDriver, email, fallbackName, pinLabel }) => {
        const existingState = simulatorStateByDriverId.get(fleetDriver.id);
        const driver = {
          driverId: fleetDriver.id,
          userId: fleetDriver.userId,
          email,
          phoneNumber: fleetDriver.phoneNumber,
          displayName: fleetDriver.fullName || fallbackName,
          pinLabel,
          // Giu toa do cu khi lam moi danh sach, chi tai xe moi moi random.
          lat: existingState?.lat ?? LAT_MIN + Math.random() * (LAT_MAX - LAT_MIN),
          lng: existingState?.lng ?? LNG_MIN + Math.random() * (LNG_MAX - LNG_MIN),
          // Fleet is the operational availability source of truth. The
          // simulator keeps its last generated coordinate but must not keep a
          // stale local ONLINE/OFFLINE state after Dispatcher changes it.
          status: fleetDriver.status || existingState?.status || 'OFFLINE',
          activeManifest: existingState?.activeManifest || null,
          addonOffer: existingState?.addonOffer || null,
        };
        if (!existingState) driversNeedingRehydration.push(driver);
        return driver;
      });

      // Tai xe moi xuat hien: lay token truoc khi mo socket.
      const driversWithoutToken = drivers.filter(driver => !hasDriverToken(driver));
      if (driversWithoutToken.length > 0) await authenticateMockDrivers(driversWithoutToken);

      // Tai xe roi khoi danh sach (bi khoa, bi thu hoi KYC): dong socket.
      const currentDriverIds = new Set(drivers.map(driver => driver.driverId));
      for (const socketsByDriverId of [locationSocketsByDriverId, dispatchSocketsByDriverId]) {
        for (const [driverId, socket] of socketsByDriverId) {
          if (!currentDriverIds.has(driverId)) {
            socket.disconnect();
            socketsByDriverId.delete(driverId);
          }
        }
      }

      drivers.forEach((driver) => {
        connectLocationSocket(driver);
        connectDispatchSocket(driver);
      });

      await rehydrateManifestState(driversNeedingRehydration);

      if (missingAccounts.length > 0) {
        console.warn(`Mock driver Fleet profiles are not ready: ${missingAccounts.join(', ')}`);
      }
      if (driversNeedingRehydration.length > 0) {
        console.log(`Resolved ${drivers.length} drivers from fleet-service `
          + `(${drivers.length - registeredDrivers.length} seed + ${registeredDrivers.length} registered)`);
      }
    } else {
      console.error('Failed to fetch drivers from fleet-service, status:', res.status);
    }
  } catch (err) {
    console.error('Error fetching drivers from fleet-service:', err.message);
  }
}
void (async () => {
  await authenticateMockDrivers();
  await fetchDrivers();
})();

// Existing sockets pick up the renewed token on their next reconnect via the
// auth callback in connectLocationSocket/connectDispatchSocket; HTTP calls
// pick it up on their next request since they read the map at call time.
setInterval(() => authenticateMockDrivers(), TOKEN_REFRESH_INTERVAL_MS);
// Tai xe moi dang ky/duyet tren EC2 tu hien ra sau toi da 1 chu ky.
setInterval(fetchDrivers, DRIVER_LIST_REFRESH_INTERVAL_MS);

async function syncFleetDriverStatuses() {
  try {
    const response = await fetch(`${API_GATEWAY_URL}/api/v1/drivers`, { headers: anyDriverAuthHeaders() });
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

function emitDriverLocation(driver) {
  const socket = locationSocketsByDriverId.get(driver.driverId);
  if (socket?.connected) {
    socket.emit('updateLocation', {
      driverId: driver.driverId,
      latitude: driver.lat,
      longitude: driver.lng,
    });
  }
}

// Test-only "teleport": lets the simulator map's drag-and-drop move a driver
// to an arbitrary point instead of waiting on the random-walk tick, so a
// tester can place a driver at a pickup/delivery without physically moving.
app.post('/api/drivers/:id/target', (req, res) => {
  const driver = drivers.find((d) => d.driverId === req.params.id);
  if (!driver) {
    return res.status(404).json({ error: 'Not found' });
  }

  const { lat, lng } = req.body;
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    return res.status(400).json({ error: 'lat and lng must be numbers' });
  }

  driver.lat = lat;
  driver.lng = lng;
  emitDriverLocation(driver);
  return res.json(driver);
});

app.post('/api/drivers/:id/status', async (req, res) => {
  const driver = drivers.find(d => d.driverId === req.params.id);
  if (!driver) {
    return res.status(404).json({ error: 'Not found' });
  }

  try {
    if (!hasDriverToken(driver)) {
      await authenticateMockDriver(driver);
    }

    const response = await fetch(`${API_GATEWAY_URL}/api/v1/drivers/${driver.driverId}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${driverToken(driver)}`,
      },
      body: JSON.stringify({ status: req.body.status }),
    });

    if (!response.ok) {
      return res.status(response.status).send(await response.text());
    }

    driver.status = req.body.status;
    return res.json(driver);
  } catch (error) {
    console.error(`Could not update status for ${driver.phoneNumber}:`, error.message);
    return res.status(502).json({ error: 'Could not contact API Gateway' });
  }
});

// "Xem đơn": full manifest history for a mock driver (including terminal
// ones), so the panel can show past trips, not just the currently active one.
app.get('/api/drivers/:id/orders', async (req, res) => {
  const driver = drivers.find((d) => d.driverId === req.params.id);
  if (!driver) {
    return res.status(404).json({ error: 'Not found' });
  }

  try {
    const response = await fetch(`${API_GATEWAY_URL}/api/v1/manifests`, { headers: anyDriverAuthHeaders() });
    if (!response.ok) {
      return res.status(response.status).send(await response.text());
    }
    const payload = await response.json();
    const manifests = Array.isArray(payload) ? payload : (payload.data || []);
    res.json(manifests.filter((manifest) => manifest.driverId === driver.driverId));
  } catch (error) {
    console.error(`Could not fetch order history for ${driver.phoneNumber}:`, error.message);
    res.status(502).json({ error: 'Could not contact API Gateway' });
  }
});

app.get('/api/drivers/:id/wallet', async (req, res) => {
  const driver = drivers.find((d) => d.driverId === req.params.id);
  if (!driver) {
    return res.status(404).json({ error: 'Not found' });
  }

  try {
    if (!hasDriverToken(driver)) {
      await authenticateMockDriver(driver);
    }

    const response = await fetch(`${API_GATEWAY_URL}/api/v1/wallets/user/${driver.userId}`, {
      headers: { Authorization: `Bearer ${driverToken(driver)}` },
    });
    if (!response.ok) {
      return res.status(response.status).send(await response.text());
    }
    const payload = await response.json();
    res.json(payload?.data || payload);
  } catch (error) {
    console.error(`Could not fetch wallet for ${driver.phoneNumber}:`, error.message);
    res.status(502).json({ error: 'Could not contact API Gateway' });
  }
});

// "Nạp tiền giả lập": simulates a completed bank transfer so a tester can top
// up a mock driver's wallet balance or ký quỹ (collateral) without a real
// VietQR + Sepay webhook round trip. Backed by payment-service's dev-only
// /simulate-deposit endpoint (needs payment-service running with the `dev`
// Spring profile active, same as its existing /setup-mock endpoint).
app.post('/api/drivers/:id/wallet/deposit', async (req, res) => {
  const driver = drivers.find((d) => d.driverId === req.params.id);
  if (!driver) {
    return res.status(404).json({ error: 'Not found' });
  }

  try {
    if (!hasDriverToken(driver)) {
      await authenticateMockDriver(driver);
    }

    const send = async () => fetch(`${API_GATEWAY_URL}/api/v1/wallets/user/${driver.userId}/simulate-deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${driverToken(driver)}`,
      },
      body: JSON.stringify({ amount: req.body.amount, type: req.body.type }),
    });

    let response = await send();
    if (response.status === 401) {
      await authenticateMockDriver(driver);
      response = await send();
    }

    if (!response.ok) {
      return res.status(response.status).send(await response.text());
    }
    res.json(await response.json());
  } catch (error) {
    console.error(`Could not simulate deposit for ${driver.phoneNumber}:`, error.message);
    res.status(502).json({ error: 'Could not contact API Gateway' });
  }
});

async function forwardDispatcherAction(req, res, path) {
  const driver = drivers.find((item) => item.driverId === req.body.driverId);
  if (!driver) {
    return res.status(404).json({ error: 'Mock driver was not found' });
  }

  try {
    if (!hasDriverToken(driver)) {
      await authenticateMockDriver(driver);
    }

    const send = async () => fetch(`${API_GATEWAY_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${driverToken(driver)}`
      },
      body: JSON.stringify({ driverId: driver.driverId })
    });

    let response = await send();
    if (response.status === 401) {
      await authenticateMockDriver(driver);
      response = await send();
    }

    const payload = await response.text();
    res.status(response.status)
      .type(response.headers.get('content-type') || 'application/json')
      .send(payload);
  } catch (error) {
    console.error(`Dispatcher action ${path} failed for ${driver.phoneNumber}:`, error.message);
    res.status(502).json({ error: 'Could not authenticate the mock driver or contact dispatcher-service' });
  }
}

// Kịch bản 14 (TEST_SCENARIOS_GUIDE.md): tài xế tự báo tai nạn (ACCIDENT) khi
// đang giao hàng — trước đây phải gọi tay bằng curl, gói thành 1 nút bấm cho
// nhanh lặp lại. Gọi fleet-service (không phải dispatcher-service) vì đó là
// nơi sở hữu endpoint /api/v1/incidents; fleet-service tự publish
// AccidentConfirmedEvent cho dispatcher-service xử lý điều phối lại.
async function reportAccident(req, res) {
  const driver = drivers.find((item) => item.driverId === req.body.driverId);
  if (!driver) {
    return res.status(404).json({ error: 'Mock driver was not found' });
  }

  try {
    if (!hasDriverToken(driver)) {
      await authenticateMockDriver(driver);
    }

    // BREAKDOWN (hỏng xe) đi chung luồng tai nạn. withoutLocation: giả lập app
    // không lấy được GPS — fleet-service phải tự tra vị trí cuối của tài xế.
    const incidentType = req.body.incidentType === 'BREAKDOWN' ? 'BREAKDOWN' : 'ACCIDENT';
    const withoutLocation = req.body.withoutLocation === true;
    const kind = incidentType === 'BREAKDOWN' ? 'hỏng xe' : 'tai nạn';
    const body = {
      driverId: driver.driverId,
      incidentType,
      description: req.body.description
        || `[Giả lập] ${driver.displayName} tự báo ${kind}${withoutLocation ? ' (không kèm GPS)' : ''} từ driver-simulator lúc ${new Date().toLocaleString('vi-VN')}.`,
      // Vị trí hiện tại của icon trên bản đồ giả lập — dispatcher dùng đúng
      // toạ độ này làm điểm PICKUP mới cho tài xế thay thế (xem KB14).
      lat: withoutLocation ? undefined : driver.lat,
      lng: withoutLocation ? undefined : driver.lng,
      evidenceImages: 'https://placehold.co/400x300',
    };

    const send = async () => fetch(`${API_GATEWAY_URL}/api/v1/incidents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${driverToken(driver)}`
      },
      body: JSON.stringify(body)
    });

    let response = await send();
    if (response.status === 401) {
      await authenticateMockDriver(driver);
      response = await send();
    }

    const payload = await response.text();
    res.status(response.status)
      .type(response.headers.get('content-type') || 'application/json')
      .send(payload);
  } catch (error) {
    console.error(`Report accident failed for ${driver.phoneNumber}:`, error.message);
    res.status(502).json({ error: 'Could not authenticate the mock driver or contact fleet-service' });
  }
}

async function updateManifestStopStatus(req, res) {
  const driver = drivers.find((item) => item.driverId === req.body.driverId);
  if (!driver) {
    return res.status(404).json({ error: 'Mock driver was not found' });
  }

  try {
    if (!hasDriverToken(driver)) {
      await authenticateMockDriver(driver);
    }

    const send = async () => fetch(`${API_GATEWAY_URL}/api/v1/manifests/stops/${req.params.stopId}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${driverToken(driver)}`
      },
      body: JSON.stringify({
        status: req.body.status,
        notes: req.body.notes,
        evidenceImageUrl: req.body.evidenceImageUrl,
        // Bắt buộc khi status = FAILED ở điểm giao (giao không thành công).
        failureReason: req.body.failureReason,
      })
    });

    let response = await send();
    if (response.status === 401) {
      await authenticateMockDriver(driver);
      response = await send();
    }

    if (!response.ok) {
      const payload = await response.text();
      return res.status(response.status)
        .type(response.headers.get('content-type') || 'application/json')
        .send(payload);
    }

    // updateStopStatus() on dispatcher-service returns the updated stop, not
    // the manifest. Refetch the manifest so the UI reflects cascading
    // server-side effects (next stop auto-started, manifest auto-completed)
    // that a local patch of the stop alone could never know about.
    // dispatcher-service's own controller has no guard on this route, but
    // api-gateway itself requires a Bearer token on virtually everything
    // outside /v1/auth — this call needs one too, even though the PATCH's
    // token would still be fresh here.
    const manifestRes = await fetch(`${API_GATEWAY_URL}/api/v1/manifests/${req.params.manifestId}`, {
      headers: { Authorization: `Bearer ${driverToken(driver)}` },
    });
    if (!manifestRes.ok) {
      return res.status(502).json({ error: 'Stop status updated, but failed to refresh manifest details' });
    }

    const manifestPayload = await manifestRes.json();
    driver.activeManifest = manifestPayload.data || manifestPayload;
    return res.json({ success: true, data: driver.activeManifest });
  } catch (error) {
    console.error(`Stop status update failed for ${driver.phoneNumber}:`, error.message);
    return res.status(502).json({ error: 'Could not authenticate the mock driver or contact dispatcher-service' });
  }
}

app.post('/api/manifests/:manifestId/stops/:stopId/status', updateManifestStopStatus);

app.post('/api/manifests/:id/accept', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/manifests/${req.params.id}/accept`));

app.post('/api/manifests/:id/reject', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/manifests/${req.params.id}/reject`));

app.post('/api/addon-offers/:id/accept', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/addon-offers/${req.params.id}/accept`));

app.post('/api/addon-offers/:id/reject', (req, res) =>
  forwardDispatcherAction(req, res, `/api/v1/addon-offers/${req.params.id}/reject`));

app.post('/api/drivers/:id/report-accident', reportAccident);

// Position now only changes when the map UI drags a driver to a new spot
// (see /api/drivers/:id/target). This tick just re-emits the current fix as
// a heartbeat so location-service's 60s dispatch-freshness window never
// expires while a driver sits still between drags.
setInterval(() => {
  drivers.forEach((driver) => {
    if (driver.status === 'OFFLINE') return;
    emitDriverLocation(driver);
  });
}, 3000);

app.listen(PORT, () => {
  console.log(`Driver Simulator Web UI running at http://localhost:${PORT}`);
});
