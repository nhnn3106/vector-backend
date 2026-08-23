const { Client } = require('pg');

async function checkDb() {
  // Dispatcher Service DB
  const dispatcherClient = new Client({
    host: 'ep-quiet-resonance-azf0tqzl-pooler.c-3.ap-southeast-1.aws.neon.tech',
    port: 5432,
    database: 'dispatcher-service',
    user: 'neondb_owner',
    password: 'npg_Ocum4YpVeP8o',
    ssl: { rejectUnauthorized: false }
  });

  try {
    await dispatcherClient.connect();
    const res = await dispatcherClient.query('SELECT count(*) FROM manifests');
    console.log(`[dispatcher-service] manifests count: ${res.rows[0].count}`);
  } catch (err) {
    console.log(`[dispatcher-service] Error querying manifests: ${err.message}`);
  } finally {
    await dispatcherClient.end();
  }

  // Fleet Service DB
  const fleetClient = new Client({
    host: 'ep-quiet-resonance-azf0tqzl-pooler.c-3.ap-southeast-1.aws.neon.tech',
    port: 5432,
    database: 'vector-fleet',
    user: 'neondb_owner',
    password: 'npg_Ocum4YpVeP8o',
    ssl: { rejectUnauthorized: false }
  });

  try {
    await fleetClient.connect();
    const res = await fleetClient.query('SELECT count(*) FROM manifests');
    console.log(`[vector-fleet] manifests count: ${res.rows[0].count}`);
  } catch (err) {
    console.log(`[vector-fleet] Error querying manifests: ${err.message}`);
  } finally {
    await fleetClient.end();
  }
}

checkDb();
