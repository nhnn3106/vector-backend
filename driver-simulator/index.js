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

// Mock UUIDs from fleet-service
const drivers = [
  { driverId: '40000000-0000-0000-0000-000000000006', lat: 10.8225, lng: 106.6881, status: 'OFFLINE' },
  { driverId: '40000000-0000-0000-0000-000000000007', lat: 10.7769, lng: 106.6953, status: 'OFFLINE' },
  { driverId: '40000000-0000-0000-0000-000000000008', lat: 10.8010, lng: 106.7110, status: 'OFFLINE' },
  { driverId: '40000000-0000-0000-0000-000000000009', lat: 10.7626, lng: 106.6601, status: 'OFFLINE' },
  { driverId: '40000000-0000-0000-0000-000000000010', lat: 10.8400, lng: 106.6500, status: 'OFFLINE' }
];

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
