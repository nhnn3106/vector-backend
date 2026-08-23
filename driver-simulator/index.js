const express = require('express');
const cors = require('cors');
const { io } = require('socket.io-client');
const path = require('path');

const PORT = process.env.PORT || 8089;
const LOCATION_SERVICE_URL = process.env.LOCATION_SERVICE_URL || 'ws://localhost:8085';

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

// Dynamic drivers array fetched from fleet-service
let drivers = [];

async function fetchDrivers() {
  try {
    const res = await fetch('http://localhost:8082/api/v1/drivers');
    if (res.ok) {
      const data = await res.json();
      const driverList = Array.isArray(data) ? data : (data.data || []);
      
      // Exclude the driver used for mobile testing so simulator doesn't interfere
      const EXCLUDE_DRIVER_ID = '40000000-0000-0000-0000-000000000012';

      drivers = driverList
        .filter(d => d.id !== EXCLUDE_DRIVER_ID)
        .map(d => ({
          driverId: d.id,
          lat: LAT_MIN + Math.random() * (LAT_MAX - LAT_MIN),
          lng: LNG_MIN + Math.random() * (LNG_MAX - LNG_MIN),
          status: 'OFFLINE'
        }));
      console.log(`Fetched ${drivers.length} drivers from fleet-service (excluded test driver)`);
    } else {
      console.error('Failed to fetch drivers from fleet-service, status:', res.status);
    }
  } catch (err) {
    console.error('Error fetching drivers from fleet-service:', err.message);
  }
}
fetchDrivers();

app.get('/api/drivers', (req, res) => {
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
