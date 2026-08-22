const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
dotenv.config({ path: path.join(repoRoot, '.env') });

const command = process.argv[2] || 'seed';
const resetConfirmed = process.argv.includes('--confirm-reset');
const supportedCommands = new Set(['check', 'seed', 'reset']);

const IAM_TABLES = [
  'audit_logs',
  'sessions',
  'user_profiles',
  'drivers',
  'enterprises',
  'user_roles',
  'role_permissions',
  'users',
  'roles',
  'permissions',
];

const FLEET_TABLES = [
  'driver_incidents',
  'vehicle_bookings',
  'driver_tasks',
  'manifests',
  'vehicles',
  'vehicle_categories',
  'drivers',
];

const DISPATCHER_TABLES = [
  'merchants'
];

function parseBoolean(value, fallback) {
  if (value === undefined) return fallback;
  return value.toLowerCase() === 'true';
}

function databaseConfig(prefix, defaults) {
  const host = process.env[`${prefix}_DB_HOST`] || process.env.DB_HOST || defaults.host;
  const sslEnabled = parseBoolean(
    process.env[`${prefix}_DB_SSL`],
    !['localhost', '127.0.0.1', 'iam-postgres', 'fleet-postgres'].includes(host),
  );

  return {
    host,
    port: Number(process.env[`${prefix}_DB_PORT`] || process.env.DB_PORT || 5432),
    user: process.env[`${prefix}_DB_USER`] || process.env.DB_USER || defaults.user,
    password: process.env[`${prefix}_DB_PASSWORD`] || process.env.DB_PASSWORD || defaults.password,
    database: (process.env[`${prefix}_DB_NAME`] || defaults.database).split('?')[0],
    ssl: sslEnabled ? { rejectUnauthorized: false } : false,
  };
}

const iamDbConfig = databaseConfig('IAM', {
  host: 'localhost',
  user: 'postgres',
  password: 'postgres',
  database: 'iam-service',
});

const fleetDbConfig = databaseConfig('FLEET', {
  host: 'localhost',
  user: 'postgres',
  password: 'postgres',
  database: 'vector-fleet',
});

const dispatcherDbConfig = databaseConfig('DISPATCHER', {
  host: 'localhost',
  user: 'postgres',
  password: 'postgres',
  database: 'dispatcher-service',
});

function deterministicUuid(group, index) {
  return `${group}-0000-0000-0000-${String(index).padStart(12, '0')}`;
}

function seedUserId(index) {
  return deterministicUuid('00000000', index + 1);
}

function generatePlateNumber(index) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const letter = letters[index % letters.length];
  return `59${letter}${(index % 9) + 1}-${String(100 + index).padStart(3, '0')}.${String(10 + index).padStart(2, '0')}`;
}

function safeTarget(config) {
  const protectedDatabases = new Set(['postgres', 'template0', 'template1']);
  if (protectedDatabases.has(config.database.toLowerCase())) {
    throw new Error(`Refusing to operate on protected database: ${config.database}`);
  }
  return `${config.host}:${config.port}/${config.database}`;
}

async function assertTables(client, tables, serviceName) {
  const result = await client.query(
    `SELECT table_name
       FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [tables],
  );
  const existing = new Set(result.rows.map((row) => row.table_name));
  const missing = tables.filter((table) => !existing.has(table));
  if (missing.length > 0) {
    throw new Error(`${serviceName} database is missing tables: ${missing.join(', ')}`);
  }
}

async function inspectDatabase(client, serviceName, tables) {
  const counts = {};
  for (const table of tables) {
    const result = await client.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
    counts[table] = result.rows[0].count;
  }
  console.log(`${serviceName} row counts:`, counts);
}

async function resetDatabase(client, tables) {
  await client.query(`TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
}

async function seedIam(client, passwordHash) {
  const roleNames = ['BUSINESS', 'DRIVER', 'SUPER_ADMIN', 'DISPATCHER'];
  const roleIds = new Map();

  for (let index = 0; index < roleNames.length; index += 1) {
    const roleName = roleNames[index];
    const result = await client.query(
      `INSERT INTO roles (id, name, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description
       RETURNING id`,
      [deterministicUuid('10000000', index + 1), roleName, `Seeded ${roleName} role`],
    );
    roleIds.set(roleName, result.rows[0].id);
  }

  for (let index = 0; index < 12; index += 1) {
    const userId = seedUserId(index);
    const number = String(index).padStart(2, '0');
    const roleName = index < 5 ? 'BUSINESS' : 'DRIVER';
    const displayName = roleName === 'BUSINESS'
      ? `Doanh nghiep mau ${number}`
      : `Tai xe mau ${number}`;

    await client.query(
      `INSERT INTO users (
         id, phone_number, email, display_name, password_hash, avatar_url,
         status, is_phone_verified, is_email_verified, is_role_selected,
         failed_login_attempts, login_type, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         'ACTIVE', true, true, true, 0, 'LOCAL', NOW(), NOW()
       )
       ON CONFLICT (id) DO UPDATE SET
         phone_number = EXCLUDED.phone_number,
         email = EXCLUDED.email,
         display_name = EXCLUDED.display_name,
         password_hash = EXCLUDED.password_hash,
         avatar_url = EXCLUDED.avatar_url,
         status = EXCLUDED.status,
         is_phone_verified = EXCLUDED.is_phone_verified,
         is_email_verified = EXCLUDED.is_email_verified,
         is_role_selected = EXCLUDED.is_role_selected,
         failed_login_attempts = EXCLUDED.failed_login_attempts,
         login_type = EXCLUDED.login_type,
         updated_at = NOW()`,
      [
        userId,
        `08980000${number}`,
        `mock${number}@vector.local`,
        displayName,
        passwordHash,
        `https://api.dicebear.com/7.x/avataaars/svg?seed=vector-${number}`,
      ],
    );

    await client.query(
      `INSERT INTO user_roles (user_id, role_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [userId, roleIds.get(roleName)],
    );

    await client.query(
      `INSERT INTO user_profiles (
         user_id, dob, gender, address, contact_address,
         identity_card_number, identity_card_issue_date, identity_card_issue_place,
         identity_card_front_image_url, identity_card_back_image_url
       ) VALUES ($1, $2, $3, $4, $4, $5, DATE '2020-01-01', $6, $7, $8)
       ON CONFLICT (user_id) DO UPDATE SET
         dob = EXCLUDED.dob,
         gender = EXCLUDED.gender,
         address = EXCLUDED.address,
         contact_address = EXCLUDED.contact_address,
         identity_card_number = EXCLUDED.identity_card_number,
         identity_card_issue_date = EXCLUDED.identity_card_issue_date,
         identity_card_issue_place = EXCLUDED.identity_card_issue_place,
         identity_card_front_image_url = EXCLUDED.identity_card_front_image_url,
         identity_card_back_image_url = EXCLUDED.identity_card_back_image_url`,
      [
        userId,
        `199${index % 10}-01-01`,
        index % 2 === 0 ? 'MALE' : 'FEMALE',
        `${index + 1} Duong Mock, TP.HCM`,
        `0792000000${number}`,
        'Cuc Canh sat QLHC ve TTXH',
        `https://example.com/identity/front/${number}.jpg`,
        `https://example.com/identity/back/${number}.jpg`,
      ],
    );

    if (roleName === 'BUSINESS') {
      await client.query(
        `INSERT INTO enterprises (
           id, user_id, company_legal_name, tax_code, business_license_url,
           verify_status, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, 'APPROVED', NOW(), NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           company_legal_name = EXCLUDED.company_legal_name,
           tax_code = EXCLUDED.tax_code,
           business_license_url = EXCLUDED.business_license_url,
           verify_status = EXCLUDED.verify_status,
           updated_at = NOW()`,
        [
          deterministicUuid('50000000', index + 1),
          userId,
          `Cong ty Vector Mock ${number}`,
          `03100000${number}`,
          `https://example.com/business/license/${number}.pdf`,
        ],
      );
    } else {
      await client.query(
        `INSERT INTO drivers (
           id, user_id, full_name, national_id,
           national_id_front_url, national_id_back_url,
           license_number, license_class, license_front_url, license_back_url,
           verify_status, driver_status, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, 'APPROVED', 'ACTIVE', NOW(), NOW()
         )
         ON CONFLICT (user_id) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           national_id = EXCLUDED.national_id,
           national_id_front_url = EXCLUDED.national_id_front_url,
           national_id_back_url = EXCLUDED.national_id_back_url,
           license_number = EXCLUDED.license_number,
           license_class = EXCLUDED.license_class,
           license_front_url = EXCLUDED.license_front_url,
           license_back_url = EXCLUDED.license_back_url,
           verify_status = EXCLUDED.verify_status,
           driver_status = EXCLUDED.driver_status,
           updated_at = NOW()`,
        [
          deterministicUuid('60000000', index + 1),
          userId,
          displayName,
          `0793000000${number}`,
          `https://example.com/national-id/front/${number}.jpg`,
          `https://example.com/national-id/back/${number}.jpg`,
          `DL${String(index).padStart(4, '0')}`,
          index % 3 === 0 ? 'B2' : 'A1',
          `https://example.com/license/front/${number}.jpg`,
          `https://example.com/license/back/${number}.jpg`,
        ],
      );
    }
  }
}

async function seedFleet(client) {
  const categories = [
    {
      id: deterministicUuid('20000000', 1),
      name: 'Standard Motorbike',
      type: 'MOTORBIKE',
      maxWeight: 50,
      length: 0,
      width: 0,
      height: 0,
    },
    {
      id: deterministicUuid('20000000', 2),
      name: 'Light Truck 500kg',
      type: 'TRUCK',
      maxWeight: 500,
      length: 200,
      width: 150,
      height: 150,
    },
  ];

  for (const category of categories) {
    await client.query(
      `INSERT INTO vehicle_categories (
         id, name, vehicle_type, max_weight, box_length, box_width, box_height
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         vehicle_type = EXCLUDED.vehicle_type,
         max_weight = EXCLUDED.max_weight,
         box_length = EXCLUDED.box_length,
         box_width = EXCLUDED.box_width,
         box_height = EXCLUDED.box_height`,
      [
        category.id,
        category.name,
        category.type,
        category.maxWeight,
        category.length,
        category.width,
        category.height,
      ],
    );
  }

  for (let index = 5; index < 12; index += 1) {
    const number = String(index).padStart(2, '0');
    const userId = seedUserId(index);
    const driverId = deterministicUuid('40000000', index + 1);
    const vehicleId = deterministicUuid('30000000', index + 1);
    const isTruck = index % 3 === 0;

    await client.query(
      `INSERT INTO vehicles (
         id, plate_number, brand, color, category_id,
         registration_certificate_front_image_url,
         registration_certificate_back_image_url,
         inspection_expiry_date, inspection_certificate_image_url, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, DATE '2030-12-31', $8, 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET
         plate_number = EXCLUDED.plate_number,
         brand = EXCLUDED.brand,
         color = EXCLUDED.color,
         category_id = EXCLUDED.category_id,
         registration_certificate_front_image_url = EXCLUDED.registration_certificate_front_image_url,
         registration_certificate_back_image_url = EXCLUDED.registration_certificate_back_image_url,
         inspection_expiry_date = EXCLUDED.inspection_expiry_date,
         inspection_certificate_image_url = EXCLUDED.inspection_certificate_image_url,
         status = EXCLUDED.status`,
      [
        vehicleId,
        generatePlateNumber(index),
        isTruck ? 'Suzuki Carry' : 'Honda Wave',
        isTruck ? 'WHITE' : 'RED',
        isTruck ? categories[1].id : categories[0].id,
        `https://example.com/registration/front/${number}.jpg`,
        `https://example.com/registration/back/${number}.jpg`,
        `https://example.com/inspection/${number}.jpg`,
      ],
    );

    const displayName = isTruck ? `Tai xe mau ${number}` : `Tai xe mau ${number}`;
    const phoneNumber = `08980000${number}`;

    await client.query(
      `INSERT INTO drivers (
         id, user_id, full_name, phone_number, license_number, license_class,
         license_issue_date, license_expiry_date,
         license_front_image_url, license_back_image_url,
         current_vehicle_id, status
       ) VALUES ($1, $2, $3, $4, $5, $6, DATE '2020-01-01', DATE '2035-01-01', $7, $8, $9, 'AVAILABLE')
       ON CONFLICT (id) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         full_name = EXCLUDED.full_name,
         phone_number = EXCLUDED.phone_number,
         license_number = EXCLUDED.license_number,
         license_class = EXCLUDED.license_class,
         license_issue_date = EXCLUDED.license_issue_date,
         license_expiry_date = EXCLUDED.license_expiry_date,
         license_front_image_url = EXCLUDED.license_front_image_url,
         license_back_image_url = EXCLUDED.license_back_image_url,
         current_vehicle_id = EXCLUDED.current_vehicle_id,
         status = EXCLUDED.status`,
      [
        driverId,
        userId,
        displayName,
        phoneNumber,
        `DL${String(index).padStart(4, '0')}`,
        isTruck ? 'B2' : 'A1',
        `https://example.com/license/front/${number}.jpg`,
        `https://example.com/license/back/${number}.jpg`,
        vehicleId,
      ],
    );

    await client.query(
      'UPDATE vehicles SET current_driver_id = $1 WHERE id = $2',
      [driverId, vehicleId],
    );
  }
}

async function seedDispatcher(client) {
  for (let index = 0; index < 5; index += 1) {
    const number = String(index).padStart(2, '0');
    const enterpriseId = deterministicUuid('50000000', index + 1);
    const companyLegalName = `Cong ty Vector Mock ${number}`;
    const phoneNumber = `08980000${number}`;

    await client.query(
      `INSERT INTO merchants (id, merchant_name, phone_number, status)
       VALUES ($1, $2, $3, 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET
         merchant_name = EXCLUDED.merchant_name,
         phone_number = EXCLUDED.phone_number,
         status = EXCLUDED.status`,
      [enterpriseId, companyLegalName, phoneNumber],
    );
  }
}

async function validateSeed(iamClient, fleetClient) {
  const iam = await iamClient.query(`
    SELECT
      (SELECT COUNT(*)::int FROM users) AS users,
      (SELECT COUNT(*)::int FROM enterprises) AS enterprises,
      (SELECT COUNT(*)::int FROM drivers) AS drivers,
      (SELECT COUNT(*)::int FROM roles) AS roles
  `);
  const fleet = await fleetClient.query(`
    SELECT
      (SELECT COUNT(*)::int FROM drivers) AS drivers,
      (SELECT COUNT(*)::int FROM vehicles) AS vehicles,
      (SELECT COUNT(*)::int FROM vehicle_categories) AS categories
  `);
  const iamDriverIds = await iamClient.query('SELECT user_id::text FROM drivers ORDER BY user_id');
  const fleetDriverIds = await fleetClient.query('SELECT user_id::text FROM drivers ORDER BY user_id');

  const iamCounts = iam.rows[0];
  const fleetCounts = fleet.rows[0];
  const iamIds = iamDriverIds.rows.map((row) => row.user_id);
  const fleetIds = fleetDriverIds.rows.map((row) => row.user_id);

  if (iamCounts.users !== 12 || iamCounts.enterprises !== 5 || iamCounts.drivers !== 7 || iamCounts.roles !== 4) {
    throw new Error(`Unexpected IAM seed counts: ${JSON.stringify(iamCounts)}`);
  }
  if (fleetCounts.drivers !== 7 || fleetCounts.vehicles !== 7 || fleetCounts.categories !== 2) {
    throw new Error(`Unexpected Fleet seed counts: ${JSON.stringify(fleetCounts)}`);
  }
  if (JSON.stringify(iamIds) !== JSON.stringify(fleetIds)) {
    throw new Error('IAM and Fleet driver user IDs are not synchronized');
  }

  console.log('Validated synchronized seed:', { iam: iamCounts, fleet: fleetCounts });
}

async function main() {
  if (!supportedCommands.has(command)) {
    throw new Error(`Unsupported command '${command}'. Use check, seed, or reset.`);
  }
  if (command === 'reset' && !resetConfirmed) {
    throw new Error('Reset requires the explicit --confirm-reset flag.');
  }

  const iamTarget = safeTarget(iamDbConfig);
  const fleetTarget = safeTarget(fleetDbConfig);
  const dispatcherTarget = safeTarget(dispatcherDbConfig);

  console.log(`IAM target: ${iamTarget}`);
  console.log(`Fleet target: ${fleetTarget}`);
  console.log(`Dispatcher target: ${dispatcherTarget}`);

  const iamClient = new Client(iamDbConfig);
  const fleetClient = new Client(fleetDbConfig);
  const dispatcherClient = new Client(dispatcherDbConfig);
  await Promise.all([iamClient.connect(), fleetClient.connect(), dispatcherClient.connect()]);

  try {
    await assertTables(iamClient, IAM_TABLES, 'IAM');
    await assertTables(fleetClient, FLEET_TABLES, 'Fleet');
    await assertTables(dispatcherClient, DISPATCHER_TABLES, 'Dispatcher');

    if (command === 'check') {
      await inspectDatabase(iamClient, 'IAM', IAM_TABLES);
      await inspectDatabase(fleetClient, 'Fleet', FLEET_TABLES);
      await inspectDatabase(dispatcherClient, 'Dispatcher', DISPATCHER_TABLES);
      return;
    }

    await Promise.all([iamClient.query('BEGIN'), fleetClient.query('BEGIN'), dispatcherClient.query('BEGIN')]);
    try {
      if (command === 'reset') {
        console.warn('Confirmed destructive reset: truncating IAM, Fleet, and Dispatcher data.');
        await resetDatabase(fleetClient, FLEET_TABLES);
        await resetDatabase(dispatcherClient, DISPATCHER_TABLES);
        await resetDatabase(iamClient, IAM_TABLES);
      }

      const passwordHash = await bcrypt.hash('123456789', 10);
      await seedIam(iamClient, passwordHash);
      await seedFleet(fleetClient);
      await seedDispatcher(dispatcherClient);
      await validateSeed(iamClient, fleetClient);
      await Promise.all([iamClient.query('COMMIT'), fleetClient.query('COMMIT'), dispatcherClient.query('COMMIT')]);
      console.log('IAM, Fleet, and Dispatcher seed completed successfully.');
      console.log('Mock login password: 123456789');
    } catch (error) {
      await Promise.allSettled([iamClient.query('ROLLBACK'), fleetClient.query('ROLLBACK'), dispatcherClient.query('ROLLBACK')]);
      throw error;
    }
  } finally {
    await Promise.allSettled([iamClient.end(), fleetClient.end(), dispatcherClient.end()]);
  }
}

main().catch((error) => {
  console.error('Seed failed:', error.message);
  process.exitCode = 1;
});
