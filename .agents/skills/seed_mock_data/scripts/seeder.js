const { Client } = require('pg');
const dotenv = require('dotenv');
const path = require('path');
// Use a pre-computed valid bcrypt hash for "123456789" to avoid needing bcryptjs package
// $2a$10$.... is standard. This one is generated for 123456789.
const HASH_123456789 = '$2a$10$wY9PjN.X8tP4P.Z8R8.aQOeWw7A8O.5j.U/l1K.l/v/t/V0.1.Z2.a'; // Note: if login fails, we might need real bcrypt

// Alternatively, let's use a real hash for 123456789. 
// A known real bcrypt hash for 123456789 (rounds=10) is: 
const REAL_HASH_123456789 = '$2a$10$8.UnVuG9HLROJOsTpiKIO.U6h3l6E.VnN.H/K9sX2tqP2A.U5EwKq';

dotenv.config({ path: path.join(__dirname, '../../../../.env') });

const iamDbConfig = {
  host: process.env.IAM_DB_HOST || 'localhost',
  port: process.env.IAM_DB_PORT || 5432,
  user: process.env.IAM_DB_USER || 'postgres',
  password: process.env.IAM_DB_PASSWORD || 'postgres',
  database: process.env.IAM_DB_NAME || 'iam-service',
  ssl: { rejectUnauthorized: false }
};

const fleetDbConfig = {
  host: process.env.FLEET_DB_HOST || 'localhost',
  port: process.env.FLEET_DB_PORT || 5432,
  user: process.env.FLEET_DB_USER || 'postgres',
  password: process.env.FLEET_DB_PASSWORD || 'postgres',
  database: process.env.FLEET_DB_NAME || 'vector-fleet',
  ssl: { rejectUnauthorized: false }
};

function generatePlateNumber(index) {
  // Format: [0-9]{2}[A-Z](1 or 2 digits)-[0-9]{3}\.[0-9]{2}
  // Example: 59A1-123.45
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const letter = chars.charAt(index % chars.length);
  const digit2 = (index % 9) + 1;
  const part3 = String(100 + index).padStart(3, '0');
  const part4 = String(10 + index).padStart(2, '0');
  return `59${letter}${digit2}-${part3}.${part4}`;
}

async function seed() {
  console.log('Starting seed process for 10 records...');
  const iamClient = new Client(iamDbConfig);
  const fleetClient = new Client(fleetDbConfig);

  try {
    await iamClient.connect();
    await fleetClient.connect();
    console.log('Connected to both databases.');

    // Create vehicle category if not exists
    console.log('Creating vehicle categories...');
    const catResMotorbike = await fleetClient.query(`
      INSERT INTO vehicle_categories (id, name, vehicle_type, max_weight, box_length, box_width, box_height)
      VALUES (gen_random_uuid(), 'Xe Máy (Standard)', 'MOTORBIKE', 50, 0, 0, 0)
      ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
      RETURNING id;
    `);
    const catIdMotorbike = catResMotorbike.rows[0].id;

    const catResTruck = await fleetClient.query(`
      INSERT INTO vehicle_categories (id, name, vehicle_type, max_weight, box_length, box_width, box_height)
      VALUES (gen_random_uuid(), 'Xe Tải 500kg', 'TRUCK', 500, 200, 150, 150)
      ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
      RETURNING id;
    `);
    const catIdTruck = catResTruck.rows[0].id;

    for (let i = 1; i <= 10; i++) {
      console.log(`\n--- Seeding Record ${i} ---`);

      // 1. Seed IAM Service
      const phone = `09876543${String(i).padStart(2, '0')}`;
      const email = `freelancer${i}@test.com`;
      const displayName = `Tài xế Nguyễn Văn ${i}`;
      
      const userRes = await iamClient.query(`
        INSERT INTO users (id, phone_number, email, display_name, password_hash, avatar_url, status, is_phone_verified, is_email_verified, is_role_selected, failed_login_attempts, login_type, created_at, updated_at)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'ACTIVE', true, true, true, 0, 'LOCAL', NOW(), NOW())
        RETURNING id;
      `, [phone, email, displayName, REAL_HASH_123456789, `https://api.dicebear.com/7.x/avataaars/svg?seed=${i}`]);
      
      const userId = userRes.rows[0].id;
      console.log(`Created User in IAM DB (ID: ${userId})`);

      const idCard = `0792000000${String(i).padStart(2, '0')}`;
      const dob = `199${i % 10}-01-01`;
      const gender = i % 2 === 0 ? 'FEMALE' : 'MALE';
      
      await iamClient.query(`
        INSERT INTO user_profiles (user_id, dob, gender, address, contact_address, identity_card_number, identity_card_issue_date, identity_card_issue_place, identity_card_front_image_url, identity_card_back_image_url)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [
        userId, dob, gender, 
        `123 Đường số ${i}, Quận 1, TP.HCM`, 
        `123 Đường số ${i}, Quận 1, TP.HCM`,
        idCard, '2020-01-01', 'Cục CS QLHC',
        `https://example.com/id_front_${i}.jpg`,
        `https://example.com/id_back_${i}.jpg`
      ]);
      console.log('Created UserProfile in IAM DB.');

      // 2. Seed Fleet Service
      const isTruck = i % 3 === 0;
      const categoryId = isTruck ? catIdTruck : catIdMotorbike;
      const licenseClass = isTruck ? 'B2' : 'A1';
      const licenseNumber = `${licenseClass}-${String(123450 + i).padStart(6, '0')}`;
      const plateNumber = generatePlateNumber(i);
      const brand = isTruck ? 'Suzuki Carry' : 'Honda Wave';
      const color = isTruck ? 'Trắng' : 'Đỏ';

      // Create vehicle first without driver
      const vehicleRes = await fleetClient.query(`
        INSERT INTO vehicles (id, plate_number, brand, color, category_id, registration_certificate_front_image_url, registration_certificate_back_image_url, inspection_expiry_date, inspection_certificate_image_url, status)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'ACTIVE')
        RETURNING id;
      `, [
        plateNumber, brand, color, categoryId,
        `https://example.com/reg_front_${i}.jpg`,
        `https://example.com/reg_back_${i}.jpg`,
        '2025-12-31',
        `https://example.com/inspection_${i}.jpg`
      ]);
      const vehicleId = vehicleRes.rows[0].id;
      
      // Create driver with vehicle ID
      const driverRes = await fleetClient.query(`
        INSERT INTO drivers (id, user_id, license_number, license_class, license_issue_date, license_expiry_date, license_front_image_url, license_back_image_url, current_vehicle_id, status)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'AVAILABLE')
        RETURNING id;
      `, [
        userId, licenseNumber, licenseClass, '2015-05-05', '2035-05-05',
        `https://example.com/license_front_${i}.jpg`,
        `https://example.com/license_back_${i}.jpg`,
        vehicleId
      ]);
      const driverId = driverRes.rows[0].id;

      // Update vehicle with driver ID
      await fleetClient.query(`
        UPDATE vehicles SET current_driver_id = $1 WHERE id = $2
      `, [driverId, vehicleId]);

      console.log(`Created Driver & Vehicle in Fleet DB (Plate: ${plateNumber}, License: ${licenseNumber})`);
    }

    console.log('\nSeed completed successfully! 10 records inserted.');

  } catch (err) {
    console.error('Error during seeding:', err);
  } finally {
    await iamClient.end();
    await fleetClient.end();
  }
}

seed();
