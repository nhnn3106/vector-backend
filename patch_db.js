const { Client } = require('pg');

const client = new Client({
  connectionString: 'postgres://neondb_owner:npg_Ocum4YpVeP8o@ep-quiet-resonance-azf0tqzl-pooler.c-3.ap-southeast-1.aws.neon.tech:5432/vector-fleet?sslmode=require',
});

async function patch() {
  try {
    await client.connect();
    console.log("Connected to DB");
    
    // Check if the driver exists
    const res = await client.query(`SELECT * FROM drivers WHERE user_id = '00000000-0000-0000-0000-000000000006'`);
    if (res.rows.length > 0) {
      console.log("Found driver, updating...");
      await client.query(`UPDATE drivers SET full_name = 'Nguyễn Viết Hùng', phone_number = '0901234567' WHERE user_id = '00000000-0000-0000-0000-000000000006'`);
      console.log("Driver updated successfully!");
    } else {
      console.log("Mock driver not found.");
    }
  } catch (err) {
    console.error(err);
  } finally {
    await client.end();
  }
}

patch();
