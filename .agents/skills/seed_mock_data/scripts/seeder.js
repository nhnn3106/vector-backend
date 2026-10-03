const { Client } = require('pg');
const dotenv = require('dotenv');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
dotenv.config({ path: path.join(repoRoot, '.env') });

const command = process.argv[2] || 'check';
const resetConfirmed = process.argv.includes('--confirm-reset');
const supportedCommands = new Set(['check', 'reset', 'seed', 'verify']);

// Each list contains tables owned by that service. Cross-service references are
// never reconstructed by this utility; normal application events build them.
const IAM_TABLES = [
  // Hồ sơ xe tài xế tự khai (có thể còn "xe máy" từ trước khi bỏ MOTORBIKE).
  'driver_vehicle_documents',
  'saved_addresses', 'audit_logs', 'sessions', 'user_profiles', 'drivers', 'enterprises',
  'user_roles', 'role_permissions', 'users', 'roles', 'permissions',
];
const FLEET_TABLES = [
  'driver_incidents', 'vehicle_bookings', 'driver_tasks', 'vehicles',
  'vehicle_categories', 'drivers',
];
const LEGACY_FLEET_TABLES = ['manifests'];
const DISPATCHER_TABLES = [
  'stop_status_event_outbox', 'manifest_addon_offers', 'manifest_stops', 'manifests', 'dispatcher_orders',
  'external_hubs', 'zones', 'merchants',
];
// order_histories nay nằm ở Mongo (vector-order), không còn trong PostgreSQL.
const ORDER_TABLES = [
  'driver_delivery_outcomes', 'driver_ratings', 'driver_tiers', 'enterprise_tiers',
  'pricing_quotes', 'processed_task_status_events',
  'shipment_units', 'order_items', 'order_contacts', 'orders',
];

function parseBoolean(value, fallback) {
  return value === undefined ? fallback : value.toLowerCase() === 'true';
}

function databaseConfig(prefix, defaults) {
  const host = process.env[`${prefix}_DB_HOST`] || process.env.DB_HOST || defaults.host;
  const rawDatabase = process.env[`${prefix}_DB_NAME`] || defaults.database;
  const sslEnabled = parseBoolean(
    process.env[`${prefix}_DB_SSL`],
    !['localhost', '127.0.0.1', 'iam-postgres', 'fleet-postgres'].includes(host),
  );

  return {
    host,
    port: Number(process.env[`${prefix}_DB_PORT`] || process.env.DB_PORT || 5432),
    user: process.env[`${prefix}_DB_USER`] || process.env.DB_USER || defaults.user,
    password: process.env[`${prefix}_DB_PASSWORD`] || process.env.DB_PASSWORD || defaults.password,
    database: rawDatabase.split('?')[0],
    ssl: sslEnabled ? { rejectUnauthorized: false } : false,
  };
}

const iamDbConfig = databaseConfig('IAM', { host: 'localhost', user: 'postgres', password: 'postgres', database: 'iam-service' });
const fleetDbConfig = databaseConfig('FLEET', { host: 'localhost', user: 'postgres', password: 'postgres', database: 'vector-fleet' });
const dispatcherDbConfig = databaseConfig('DISPATCHER', { host: 'localhost', user: 'postgres', password: 'postgres', database: 'dispatcher-service' });
const orderDbConfig = databaseConfig('ORDER', { host: 'localhost', user: 'postgres', password: 'postgres', database: 'order-service' });

function safeTarget(config) {
  const protectedDatabases = new Set(['postgres', 'template0', 'template1']);
  if (protectedDatabases.has(config.database.toLowerCase())) {
    throw new Error(`Refusing to operate on protected database: ${config.database}`);
  }
  return `${config.host}:${config.port}/${config.database}`;
}

async function existingTables(client, tables) {
  const result = await client.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [tables],
  );
  return new Set(result.rows.map((row) => row.table_name));
}

async function assertTables(client, tables, serviceName) {
  const existing = await existingTables(client, tables);
  const missing = tables.filter((table) => !existing.has(table));
  if (missing.length > 0) {
    throw new Error(`${serviceName} database is missing tables: ${missing.join(', ')}`);
  }
}

async function inspectDatabase(client, serviceName, tables) {
  const existing = await existingTables(client, tables);
  const counts = {};
  for (const table of tables) {
    if (!existing.has(table)) {
      counts[table] = 'missing';
      continue;
    }
    const result = await client.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
    counts[table] = result.rows[0].count;
  }
  console.log(`${serviceName} row counts:`, counts);
}

async function resetDatabase(client, tables) {
  if (tables.length > 0) {
    await client.query(`TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
  }
}

async function validateNativeSeed(iamClient, fleetClient, dispatcherClient, orderClient) {
  const iam = await iamClient.query(`
    SELECT
      (SELECT COUNT(*)::int FROM users) AS users,
      (SELECT COUNT(*)::int FROM enterprises) AS enterprises,
      (SELECT COUNT(*)::int FROM drivers) AS drivers,
      (SELECT COUNT(*)::int FROM roles) AS roles,
      (SELECT COUNT(*)::int FROM users WHERE email LIKE 'business__@vector.test') AS business_users,
      (SELECT COUNT(*)::int FROM users WHERE email LIKE 'driver__@vector.test') AS driver_users,
      (SELECT COUNT(*)::int FROM users WHERE email = 'admin@vector.com') AS admins
  `);
  const fleet = await fleetClient.query(`
    SELECT
      (SELECT COUNT(*)::int FROM drivers) AS drivers,
      (SELECT COUNT(*)::int FROM drivers WHERE status = 'AVAILABLE' AND current_vehicle_id IS NOT NULL) AS ready_drivers,
      (SELECT COUNT(*)::int FROM vehicles) AS vehicles,
      (SELECT COUNT(*)::int FROM vehicles v JOIN drivers d ON d.current_vehicle_id = v.id AND v.current_driver_id = d.id) AS assigned_pairs,
      (SELECT COUNT(*)::int FROM vehicle_categories) AS categories,
      (SELECT COUNT(*)::int FROM vehicle_categories WHERE vehicle_type = 'MOTORBIKE') AS motorbikes,
      (SELECT COUNT(*)::int FROM vehicles v JOIN vehicle_categories c ON c.id = v.category_id
        WHERE c.refrigeration = 'FROZEN' AND c.refrigeration_verified) AS verified_reefers
  `);
  const dispatcher = await dispatcherClient.query(`
    SELECT
      (SELECT COUNT(*)::int FROM merchants) AS merchants,
      (SELECT COUNT(*)::int FROM merchants WHERE status = 'ACTIVE') AS active_merchants,
      (SELECT COUNT(*)::int FROM dispatcher_orders) AS dispatcher_orders,
      (SELECT COUNT(*)::int FROM manifests) AS manifests,
      (SELECT COUNT(*)::int FROM manifest_stops) AS manifest_stops
  `);
  const order = await orderClient.query(`
    SELECT
      (SELECT COUNT(*)::int FROM orders) AS orders,
      (SELECT COUNT(*)::int FROM shipment_units) AS shipment_units
  `);

  const iamCounts = iam.rows[0];
  const fleetCounts = fleet.rows[0];
  const dispatcherCounts = dispatcher.rows[0];
  const orderCounts = order.rows[0];
  const matchesExpectedSeed =
    iamCounts.users === 11 && iamCounts.enterprises === 5 && iamCounts.drivers === 5 && iamCounts.roles === 4 &&
    iamCounts.business_users === 5 && iamCounts.driver_users === 5 && iamCounts.admins === 1 &&
    fleetCounts.drivers === 5 && fleetCounts.ready_drivers === 5 && fleetCounts.vehicles === 5 &&
    fleetCounts.assigned_pairs === 5 && fleetCounts.categories === 3 && fleetCounts.motorbikes === 0 && fleetCounts.verified_reefers === 1 &&
    dispatcherCounts.merchants === 5 && dispatcherCounts.active_merchants === 5 && dispatcherCounts.dispatcher_orders === 0 &&
    dispatcherCounts.manifests === 0 && dispatcherCounts.manifest_stops === 0 &&
    orderCounts.orders === 0 && orderCounts.shipment_units === 0;

  if (!matchesExpectedSeed) {
    throw new Error(`Development seed verification failed: ${JSON.stringify({ iamCounts, fleetCounts, dispatcherCounts, orderCounts })}`);
  }
  console.log('Verified event-driven development seed:', { iam: iamCounts, fleet: fleetCounts, dispatcher: dispatcherCounts, order: orderCounts });
}

async function main() {
  if (!supportedCommands.has(command)) {
    throw new Error(`Unsupported command '${command}'. Use check, reset, seed, or verify.`);
  }
  if (command === 'reset' && !resetConfirmed) {
    throw new Error('Reset requires the explicit --confirm-reset flag.');
  }

  const targets = [
    ['IAM', iamDbConfig], ['Fleet', fleetDbConfig], ['Dispatcher', dispatcherDbConfig], ['Order', orderDbConfig],
  ];
  for (const [serviceName, config] of targets) {
    console.log(`${serviceName} target: ${safeTarget(config)}`);
  }

  const iamClient = new Client(iamDbConfig);
  const fleetClient = new Client(fleetDbConfig);
  const dispatcherClient = new Client(dispatcherDbConfig);
  const orderClient = new Client(orderDbConfig);
  const clients = [iamClient, fleetClient, dispatcherClient, orderClient];
  await Promise.all(clients.map((client) => client.connect()));

  try {
    await Promise.all([
      assertTables(iamClient, IAM_TABLES, 'IAM'),
      assertTables(fleetClient, FLEET_TABLES, 'Fleet'),
      assertTables(dispatcherClient, DISPATCHER_TABLES, 'Dispatcher'),
      assertTables(orderClient, ORDER_TABLES, 'Order'),
    ]);

    if (command === 'check') {
      await Promise.all([
        inspectDatabase(iamClient, 'IAM', IAM_TABLES),
        inspectDatabase(fleetClient, 'Fleet', [...FLEET_TABLES, ...LEGACY_FLEET_TABLES]),
        inspectDatabase(dispatcherClient, 'Dispatcher', DISPATCHER_TABLES),
        inspectDatabase(orderClient, 'Order', ORDER_TABLES),
      ]);
      return;
    }

    if (command === 'seed') {
      console.log('Direct database seeding is retired. Start Compose with SEED_DEMO_DATA=true so IAM, Fleet and Dispatcher create their own data through normal events.');
      return;
    }

    if (command === 'verify') {
      await validateNativeSeed(iamClient, fleetClient, dispatcherClient, orderClient);
      return;
    }

    const existingLegacyFleetTables = await existingTables(fleetClient, LEGACY_FLEET_TABLES);
    const fleetResetTables = [...FLEET_TABLES, ...[...existingLegacyFleetTables]];
    console.warn('Confirmed destructive reset: truncating IAM, Fleet, Dispatcher, and Order development data.');
    await Promise.all(clients.map((client) => client.query('BEGIN')));
    try {
      await resetDatabase(orderClient, ORDER_TABLES);
      await resetDatabase(fleetClient, fleetResetTables);
      await resetDatabase(dispatcherClient, DISPATCHER_TABLES);
      await resetDatabase(iamClient, IAM_TABLES);
      await Promise.all(clients.map((client) => client.query('COMMIT')));
      console.log('Database reset completed. Purge RabbitMQ/Redis, then start Compose with SEED_DEMO_DATA=true and run npm run verify.');
    } catch (error) {
      await Promise.allSettled(clients.map((client) => client.query('ROLLBACK')));
      throw error;
    }
  } finally {
    await Promise.allSettled(clients.map((client) => client.end()));
  }
}

main().catch((error) => {
  console.error('Seed maintenance failed:', error.message);
  process.exitCode = 1;
});
