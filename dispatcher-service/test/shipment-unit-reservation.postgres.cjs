/* Explicit isolated PostgreSQL verification; no bootstrap, broker, HTTP or workers. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { DataSource } = require('typeorm');
const {
  lockShipmentUnitReservations,
} = require('/app/dist/dispatch/shipment-unit-reservation');
const { DispatchService } = require('/app/dist/dispatch/dispatch.service');
const { Manifest } = require('/app/dist/entities/manifest.entity');
const { ManifestStop } = require('/app/dist/entities/manifest-stop.entity');
const {
  DispatcherOrder,
} = require('/app/dist/entities/dispatcher-order.entity');
const {
  ManifestAddonOffer,
} = require('/app/dist/entities/manifest-addon-offer.entity');
const {
  ArrivalExceptionRequest,
} = require('/app/dist/entities/arrival-exception-request.entity');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  assert.equal(process.env.E2E_BUSINESS_MODE, '20261018');
  assert.equal(process.env.E2E_DB_HOST, 'agent-e2e-pg');
  assert.equal(process.env.AGENT_LLM_ENABLED, 'false');
  assert.equal(process.env.TYPEORM_SYNCHRONIZE, 'false');
  const options = {
    type: 'postgres',
    host: 'agent-e2e-pg',
    database: 'agent_e2e_business_producer',
    username: 'agent_business_runtime',
    password: process.env.E2E_DB_PASSWORD,
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
    logging: false,
    entities: [
      Manifest,
      ManifestStop,
      DispatcherOrder,
      ManifestAddonOffer,
      ArrivalExceptionRequest,
    ],
  };
  const db = new DataSource(options),
    other = new DataSource(options);
  const parents = [],
    targets = [],
    results = [];
  await db.initialize();
  await other.initialize();
  try {
    for (const connection of [db, other]) {
      const [identity] =
        await connection.query(`SELECT current_database() db,current_user usr,
        r.rolsuper,shobj_description(d.oid,'pg_database') marker FROM pg_database d
        JOIN pg_roles r ON r.rolname=current_user WHERE d.datname=current_database()`);
      assert.equal(identity.db, options.database);
      assert.equal(identity.usr, options.username);
      assert.equal(identity.rolsuper, false);
      assert.equal(identity.marker, 'vector.agent.e2e=20261018;synthetic-only');
    }
    const scope = async () => {
      const orderId = randomUUID(),
        unit = randomUUID();
      parents.push(orderId);
      await db.query(
        `INSERT INTO dispatcher_orders(order_id,merchant_id) VALUES($1,$2)`,
        [orderId, randomUUID()],
      );
      return { orderId, shipmentUnitIds: [unit] };
    };
    const manifest = async (manager, s, status = 'OFFERED') => {
      const repo = manager.getRepository(Manifest);
      const row = await repo.save(
        repo.create({
          manifestCode: 'RESERVATION-' + randomUUID(),
          status,
          driverId: randomUUID(),
          vehicleId: randomUUID(),
        }),
      );
      if (s)
        await manager.getRepository(ManifestStop).save({
          manifestId: row.id,
          orderId: s.orderId,
          shipmentUnitIds: s.shipmentUnitIds,
          stopType: 'PICKUP',
          sequenceOrder: 1,
        });
      else targets.push(row.id);
      return row;
    };
    const service = (connection) => {
      const instance = new DispatchService(
        connection.getRepository(Manifest),
        connection.getRepository(ManifestStop),
        connection.getRepository(DispatcherOrder),
        connection.getRepository(ManifestAddonOffer),
        connection.getRepository(ArrivalExceptionRequest),
        {},
        {},
        {},
      );
      // These are transaction tests, not a claim of full-system E2E. Suppress
      // notifications and reuse prepared external preflight data without HTTP.
      instance.notifyCommittedManifestOffer = () => undefined;
      return instance;
    };
    const instances = [service(db), service(other)];
    const httpFixtures = new Map();
    global.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.includes('/locations/internal/drivers/')) {
        const driverId = path.split('/').pop();
        return {
          ok: true,
          json: async () => ({
            data: {
              driverId,
              latitude: 10.77,
              longitude: 106.66,
              lastSeenAt: new Date().toISOString(),
              ageSeconds: 0,
              isStale: false,
            },
          }),
        };
      }
      assert(
        httpFixtures.has(path),
        'Unexpected HTTP dependency in PostgreSQL test',
      );
      return { ok: true, json: async () => httpFixtures.get(path) };
    };
    const manual = async (s, index) => {
      const driverId = randomUUID(),
        vehicleId = randomUUID(),
        itemId = randomUUID();
      httpFixtures.set('/api/v1/orders/' + s.orderId, {
        id: s.orderId,
        orderCode: 'RESERVATION-TEST',
        status: 'CREATED',
        paymentMethod: 'WALLET',
        shippingFee: 0,
        contact: {
          senderAddress: 'Synthetic pickup',
          receiverAddress: 'Synthetic delivery',
          senderLat: 10.77,
          senderLng: 106.66,
          receiverLat: 10.78,
          receiverLng: 106.67,
        },
        items: [
          {
            id: itemId,
            weight: 1,
            length: 10,
            width: 10,
            height: 10,
            quantity: 1,
            declaredValue: 0,
          },
        ],
        shipmentUnits: s.shipmentUnitIds.map((id) => ({
          id,
          orderItemId: itemId,
          status: 'CREATED',
        })),
      });
      httpFixtures.set('/api/v1/vehicles/' + vehicleId, {
        id: vehicleId,
        currentDriverId: driverId,
        status: 'ACTIVE',
        plateNumber: 'TEST',
        maxWeight: 100,
        boxLength: 100,
        boxWidth: 100,
        boxHeight: 100,
      });
      httpFixtures.set('/api/v1/drivers/' + driverId, {
        id: driverId,
        currentVehicleId: vehicleId,
        verifyStatus: 'APPROVED',
        accountLocked: false,
        status: 'AVAILABLE',
      });
      return instances[index].manualAssignOrder(
        s.orderId,
        vehicleId,
        driverId,
        s.shipmentUnitIds,
      );
    };
    const plan = (s, index, attempt = index + 1) => {
      const unit = s.shipmentUnitIds[0];
      const order = {
        orderId: unit,
        shipmentUnitId: unit,
        parentOrderId: s.orderId,
        weightKg: 1,
        volumeCbm: 0.01,
        pickup: { lat: 10.77, lng: 106.66 },
        delivery: { lat: 10.78, lng: 106.67 },
      };
      const route = {
        driverId: randomUUID(),
        vehicleId: randomUUID(),
        orderIds: [unit],
        totalWeightKg: 1,
        totalVolumeCbm: 0.01,
        totalDistanceKm: 1,
        estimatedMinutes: 10,
        stops: [
          {
            orderId: unit,
            type: 'PICKUP',
            sequence: 1,
            lat: 10.77,
            lng: 106.66,
          },
          {
            orderId: unit,
            type: 'DELIVERY',
            sequence: 2,
            lat: 10.78,
            lng: 106.67,
          },
        ],
      };
      return instances[index].persistNewManifest(
        route,
        [order],
        [],
        {},
        {
          attempt,
          excludedDriverIds: [],
          excludedVehicleIds: [],
        },
      );
    };
    const addon = async (s, index, stale = false) => {
      const target = await manifest(db.manager, null, 'ASSIGNED');
      const offer = db.getRepository(ManifestAddonOffer).create({
        manifestId: target.id,
        driverId: target.driverId,
        vehicleId: target.vehicleId,
        baseManifestVersion: target.version + (stale ? 1 : 0),
        newOrderIds: s.shipmentUnitIds,
        newOrderSnapshots: [
          {
            orderId: s.shipmentUnitIds[0],
            parentOrderId: s.orderId,
            shipmentUnitId: s.shipmentUnitIds[0],
          },
        ],
        proposedStops: [
          { ...s, type: 'PICKUP', sequence: 1, lat: 10.77, lng: 106.66 },
        ],
        proposedMetrics: {},
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60000),
      });
      return instances[index].persistReservedAddonOffer(offer);
    };
    const countClaims = async (s) =>
      Number(
        (
          await db.query(
            `SELECT
      (SELECT count(DISTINCT m.id) FROM manifests m JOIN manifest_stops st ON st.manifest_id=m.id
       WHERE st.order_id=$1 AND m.status IN ('OFFERED','ASSIGNED','IN_PROGRESS')) +
      (SELECT count(*) FROM manifest_addon_offers a WHERE a.status='PENDING'
       AND a.new_order_ids @> $2::jsonb) AS n`,
            [s.orderId, JSON.stringify(s.shipmentUnitIds)],
          )
        )[0].n,
      );

    const retry = (s, index) => plan(s, index, 2);
    for (const [left, right] of [
      [plan, plan],
      [plan, addon],
      [addon, plan],
      [addon, addon],
      [plan, manual],
      [manual, plan],
      [manual, manual],
      [manual, addon],
      [addon, manual],
      [retry, manual],
      [retry, addon],
    ]) {
      const s = await scope();
      const outcomes = await Promise.allSettled([left(s, 0), right(s, 1)]);
      assert.equal(await countClaims(s), 1);
      assert.equal(
        outcomes.filter((r) => r.status === 'fulfilled' && r.value).length,
        1,
      );
      results.push(left.name + '-vs-' + right.name + ': one durable claim');
    }

    // A deterministic waiter proves actual row-lock contention, independently
    // of any preliminary reads performed by the business methods above.
    const s = await scope(),
      first = db.createQueryRunner(),
      second = other.createQueryRunner();
    await first.connect();
    await second.connect();
    await first.startTransaction();
    await second.startTransaction();
    try {
      await lockShipmentUnitReservations(first.manager, [s]);
      const [{ pid }] = await second.query('SELECT pg_backend_pid() pid');
      const waiting = lockShipmentUnitReservations(second.manager, [s]).then(
        () => null,
        (error) => error,
      );
      let blocked = false;
      for (let i = 0; i < 20; i++) {
        const [row] = await db.query(
          'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
          [pid],
        );
        if (row?.wait_event_type === 'Lock') {
          blocked = true;
          break;
        }
        await sleep(25);
      }
      assert(
        blocked,
        'Second connection must wait on PostgreSQL, not a process mutex',
      );
      await manifest(first.manager, s);
      await first.commitTransaction();
      assert.match((await waiting).message, /ALREADY_RESERVED/);
      await second.rollbackTransaction();
      assert.equal(await countClaims(s), 1);
      results.push(
        'two independent connections: waiter observes winner after commit',
      );
    } finally {
      if (first.isTransactionActive) await first.rollbackTransaction();
      if (second.isTransactionActive) await second.rollbackTransaction();
      await first.release();
      await second.release();
    }

    const rollbackScope = await scope();
    await assert.rejects(
      db.transaction(async (manager) => {
        await lockShipmentUnitReservations(manager, [rollbackScope]);
        await manifest(manager, rollbackScope);
        throw new Error('simulated rollback');
      }),
      /simulated rollback/,
    );
    assert.equal(await countClaims(rollbackScope), 0);
    await plan(rollbackScope, 1);
    assert.equal(await countClaims(rollbackScope), 1);
    results.push(
      'rollback releases row lock and rolls back all offer/stop writes',
    );

    const disjoint = await scope();
    await plan(disjoint, 0);
    await plan(
      { orderId: disjoint.orderId, shipmentUnitIds: [randomUUID()] },
      1,
    );
    assert.equal(await countClaims(disjoint), 2);
    results.push('different units of one parent can have distinct offers');
    const missing = { orderId: randomUUID(), shipmentUnitIds: [randomUUID()] };
    await assert.rejects(
      db.transaction((manager) =>
        lockShipmentUnitReservations(manager, [missing]),
      ),
      /PARENT_MISSING/,
    );
    const canceled = await scope();
    await db.query(
      "UPDATE dispatcher_orders SET dispatch_status='CANCELED' WHERE order_id=$1",
      [canceled.orderId],
    );
    await assert.rejects(
      db.transaction((manager) =>
        lockShipmentUnitReservations(manager, [canceled]),
      ),
      /ORDER_NOT_ELIGIBLE/,
    );
    results.push('missing and cancelled parents fail closed');
    const reversed = [await scope(), await scope()];
    await Promise.all([
      db.transaction((m) => lockShipmentUnitReservations(m, reversed)),
      other.transaction((m) =>
        lockShipmentUnitReservations(m, [...reversed].reverse()),
      ),
    ]);
    results.push('reversed multi-parent input uses stable locking order');
    const stale = await scope();
    await assert.rejects(addon(stale, 0, true), /ADDON_SNAPSHOT_STALE/);
    assert.equal(await countClaims(stale), 0);
    results.push('stale add-on route version cannot persist a reservation');

    const timeoutScope = await scope();
    const holder = db.createQueryRunner();
    await holder.connect();
    await holder.startTransaction();
    try {
      await lockShipmentUnitReservations(holder.manager, [timeoutScope]);
      await assert.rejects(
        other.transaction((m) =>
          lockShipmentUnitReservations(m, [timeoutScope]),
        ),
        /UNIT_RESERVATION_BUSY/,
      );
      assert.equal(await countClaims(timeoutScope), 0);
      results.push(
        'real PostgreSQL lock timeout returns conflict without partial writes',
      );
    } finally {
      await holder.rollbackTransaction();
      await holder.release();
    }
    const report = {
      status: 'PASS',
      kind: 'PostgreSQL transaction tests; not backend E2E',
      checks: results,
      llmRequests: 0,
      driverAcceptCalls: 0,
      brokerOperations: 0,
    };
    fs.writeFileSync(
      '/e2e-evidence/reservation-postgres.json',
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report));
  } finally {
    // Only rows owned by this random test episode are removed. Existing cases,
    // business fixtures, outboxes and infrastructure are never altered.
    const owned = await db.query(
      `SELECT DISTINCT manifest_id id FROM manifest_stops WHERE order_id=ANY($1::uuid[])`,
      [parents],
    );
    const ids = [...targets, ...owned.map((row) => row.id)];
    await db.transaction(async (manager) => {
      await manager.query(
        'DELETE FROM manifest_addon_offers WHERE manifest_id=ANY($1::uuid[])',
        [ids],
      );
      await manager.query('DELETE FROM manifests WHERE id=ANY($1::uuid[])', [
        ids,
      ]);
      await manager.query(
        'DELETE FROM dispatcher_orders WHERE order_id=ANY($1::uuid[])',
        [parents],
      );
    });
    await other.destroy();
    await db.destroy();
  }
}
main().catch((error) => {
  console.error('RESERVATION_POSTGRES_FAILED', error.code || error.name);
  process.exitCode = 1;
});
