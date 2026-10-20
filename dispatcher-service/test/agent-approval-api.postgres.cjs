/* Real HTTP/controller + PostgreSQL + trusted Agent storage + real service/solver test. */
const assert = require('node:assert/strict'),
  fs = require('node:fs');
const { createHmac, randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm'),
  { Module } = require('@nestjs/common'),
  { NestFactory } = require('@nestjs/core');
const { Server } = require('socket.io'),
  Redis = require('ioredis');
const { Manifest } = require('/app/dist/entities/manifest.entity'),
  { ManifestStop } = require('/app/dist/entities/manifest-stop.entity');
const {
    DispatcherOrder,
  } = require('/app/dist/entities/dispatcher-order.entity'),
  {
    ManifestAddonOffer,
  } = require('/app/dist/entities/manifest-addon-offer.entity');
const {
  ArrivalExceptionRequest,
} = require('/app/dist/entities/arrival-exception-request.entity');
const { DispatchService } = require('/app/dist/dispatch/dispatch.service'),
  { DispatchController } = require('/app/dist/dispatch/dispatch.controller');
const { DispatchGateway } = require('/app/dist/dispatch/dispatch.gateway'),
  { ManifestEtaService } = require('/app/dist/dispatch/manifest-eta.service');
const {
    ArrivalGeofenceService,
  } = require('/app/dist/dispatch/arrival-geofence.service'),
  {
    StopStatusEventOutboxService,
  } = require('/app/dist/dispatch/stop-status-event-outbox.service');
const {
  AgentApprovalService,
} = require('/app/dist/dispatch/agent-approval.service');
const { AgentHostService } = require('/app/dist/agent/host/agent-host.service'),
  { AgentCaseReader } = require('/app/dist/agent/host/agent-case.reader');
const {
    createAgentHostDataSource,
  } = require('/app/dist/agent/host/agent-host.data-source'),
  { readAgentHostSettings } = require('/app/dist/agent/host/agent-host.config');
const {
    AgentRunRepository,
  } = require('/app/dist/agent/persistence/agent-run.repository'),
  {
    AgentDecisionRepository,
  } = require('/app/dist/agent/persistence/agent-decision.repository');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let stage = 'IDENTITY';
function token(sub, roles) {
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const t =
    enc({ alg: 'HS256' }) +
    '.' +
    enc({ sub, roles, exp: Math.floor(Date.now() / 1000) + 3600 });
  return (
    t +
    '.' +
    createHmac('sha256', process.env.JWT_SECRET).update(t).digest('base64url')
  );
}
async function identity(ds, name, user) {
  const [r] = await ds.query(
    `SELECT current_database() db,current_user usr,r.rolsuper,pg_get_userbyid(d.datdba) owner FROM pg_database d JOIN pg_roles r ON r.rolname=current_user WHERE d.datname=current_database()`,
  );
  assert.equal(r.db, name);
  assert.equal(r.usr, user);
  assert.equal(r.rolsuper, false);
}
async function main() {
  const e = process.env;
  assert.equal(e.E2E_BUSINESS_MODE, '20261018');
  assert.equal(e.E2E_DB_HOST, 'agent-e2e-pg');
  assert.equal(e.TYPEORM_SYNCHRONIZE, 'false');
  assert.equal(e.AGENT_LLM_ENABLED, 'false');
  assert.equal(e.PAYMENT_SERVICE_URL, 'http://127.0.0.1:9');
  for (const [key, value] of Object.entries({
    ORDER_SERVICE_URL: 'http://agent-e2e-order:8083',
    FLEET_SERVICE_URL: 'http://agent-e2e-fleet:8082',
    LOCATION_SERVICE_URL: 'http://agent-e2e-location:8085',
    AI_ROUTING_SERVICE_URL: 'http://agent-e2e-routing:8087',
  }))
    assert.equal(e[key], value);
  const source = JSON.parse(
    fs.readFileSync('/e2e-evidence/approval-native-source.json', 'utf8'),
  );
  const ds = new DataSource({
    type: 'postgres',
    host: 'agent-e2e-pg',
    database: 'agent_e2e_business_producer',
    username: 'agent_business_runtime',
    password: e.E2E_DB_PASSWORD,
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
    entities: [
      Manifest,
      ManifestStop,
      DispatcherOrder,
      ManifestAddonOffer,
      ArrivalExceptionRequest,
    ],
  });
  await ds.initialize();
  await identity(ds, 'agent_e2e_business_producer', 'agent_business_runtime');
  const settings = readAgentHostSettings(e);
  assert(settings);
  assert.equal(settings.storage.database, 'agent_e2e_storage');
  assert.equal(settings.storage.host, 'agent-e2e-pg');
  assert.equal(settings.producer.database, 'agent_e2e_business_producer');
  const storage = createAgentHostDataSource(settings.storage, 'storage');
  await storage.initialize();
  await identity(storage, 'agent_e2e_storage', 'agent_runtime');
  const fleet = new DataSource({
    type: 'postgres',
    host: 'agent-e2e-pg',
    database: 'agent_e2e_fleet',
    username: 'agent_fleet',
    password: e.E2E_DB_PASSWORD,
    synchronize: false,
    migrationsRun: false,
    logging: false,
  });
  const order = new DataSource({
    type: 'postgres',
    host: 'agent-e2e-pg',
    database: 'agent_e2e_order',
    username: 'agent_order',
    password: e.E2E_DB_PASSWORD,
    synchronize: false,
    migrationsRun: false,
    logging: false,
  });
  await fleet.initialize();
  await order.initialize();
  await identity(fleet, 'agent_e2e_fleet', 'agent_fleet');
  await identity(order, 'agent_e2e_order', 'agent_order');
  const reader = new AgentCaseReader(
    storage,
    new AgentRunRepository(storage, settings.configuration),
    new AgentDecisionRepository(storage),
  );
  const host = new AgentHostService({
    settings: () => settings,
    open: async () => ({ reader, close: async () => undefined }),
  });
  await host.start();
  let app, redis, server, changedDriver, contactBefore;
  const checks = [];
  try {
    stage = 'WAIT_NATIVE_CASE';
    let context;
    for (let i = 0; i < 80; i++) {
      const [row] = await storage.query(
        `SELECT d.id FROM agent_decisions d JOIN agent_cases c ON c.id=d.case_id WHERE c.source_manifest_id=$1 ORDER BY d.created_at DESC LIMIT 1`,
        [source.finalManifestId],
      );
      if (row) {
        context = await reader.approval(row.id);
        if (context?.current) break;
      }
      await sleep(500);
    }
    assert(context?.current);
    const decisionId = context.decision.decisionId,
      proposals = context.decision.snapshot.vrpSimulation.proposals;
    assert(
      proposals.length >= 2,
      'Need two real alternatives for independent APPROVE and REJECT',
    );
    const selected = proposals[0],
      rejectedProposal = proposals[1];
    assert(
      Date.parse(selected.expiresAt) > Date.now() + 20000,
      'Fresh native Decision required',
    );
    const beforeFingerprint = context.decisionFingerprint;
    const refresh = async () => {
      for (const p of proposals) {
        const r = await fetch(
          e.LOCATION_SERVICE_URL + '/api/v1/locations/update',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              driverId: p.driverId,
              latitude: 10.773,
              longitude: 106.659,
            }),
          },
        );
        assert(r.ok);
      }
    };
    await refresh();
    redis = new Redis({ host: 'agent-e2e-redis', maxRetriesPerRequest: 1 });
    const gateway = new DispatchGateway(redis);
    server = new Server(require('node:http').createServer(), {
      serveClient: false,
    });
    gateway.server = server;
    const dispatch = new DispatchService(
      ds.getRepository(Manifest),
      ds.getRepository(ManifestStop),
      ds.getRepository(DispatcherOrder),
      ds.getRepository(ManifestAddonOffer),
      ds.getRepository(ArrivalExceptionRequest),
      gateway,
      new ArrivalGeofenceService(),
      new StopStatusEventOutboxService(ds),
    );
    const approval = new AgentApprovalService(
      ds.getRepository(Manifest),
      dispatch,
      host,
    );
    class ApiModule {}
    Module({
      controllers: [DispatchController],
      providers: [
        { provide: DispatchService, useValue: dispatch },
        { provide: AgentApprovalService, useValue: approval },
        {
          provide: ManifestEtaService,
          useValue: new ManifestEtaService(
            ds.getRepository(Manifest),
            ds.getRepository(ManifestStop),
          ),
        },
      ],
    })(ApiModule);
    app = await NestFactory.create(ApiModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    const origin = await app.getUrl();
    const actor = '00000000-0000-4000-8000-000000049900',
      bearer = token(actor, ['SUPER_ADMIN']);
    let approvalBody = { decisionId, action: 'APPROVE' };
    const post = async (
      p = selected,
      key = randomUUID(),
      body = approvalBody,
      authorization = 'Bearer ' + bearer,
    ) => {
      const response = await fetch(
        origin +
          '/api/v1/dispatch/agent-proposals/' +
          p.proposalId +
          '/approval',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
            ...(authorization ? { Authorization: authorization } : {}),
          },
          body: JSON.stringify(body),
        },
      );
      return { status: response.status, body: await response.json() };
    };
    stage = 'AUTH_AND_REFERENCES';
    assert.equal(
      (await post(selected, randomUUID(), undefined, '')).status,
      401,
    );
    assert.equal(
      (
        await post(
          selected,
          randomUUID(),
          undefined,
          'Bearer ' + token(actor, ['BUSINESS']),
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await post(selected, randomUUID(), {
          decisionId,
          action: 'APPROVE',
          driverId: selected.driverId,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await post(selected, randomUUID(), {
          decisionId: randomUUID(),
          action: 'APPROVE',
        })
      ).status,
      404,
    );
    assert.equal(
      (await post({ ...selected, proposalId: 'f'.repeat(64) })).status,
      404,
    );
    checks.push(
      'native HTTP 401/403/400/404 guards and reference-only request boundary',
    );
    const old = (
      await storage.query(
        `SELECT d.id FROM agent_decisions d JOIN agent_cases c ON c.id=d.case_id WHERE c.source_manifest_id=$1 LIMIT 1`,
        ['51091875-2812-4995-9c87-9a23719ae356'],
      )
    )[0];
    assert(old);
    const historical = await reader.approval(old.id);
    assert(historical.current);
    assert.equal(
      (
        await post(
          historical.decision.snapshot.vrpSimulation.proposals[0],
          randomUUID(),
          { decisionId: old.id, action: 'APPROVE' },
        )
      ).status,
      409,
    );
    checks.push(
      'real historical expired immutable proposal is rejected with HTTP 409',
    );
    stage = 'AGENT_DEPENDENCY';
    await storage.destroy();
    assert.equal((await post()).status, 503);
    await storage.initialize();
    checks.push(
      'real Agent storage connection unavailable returns 503 without creating an offer',
    );
    stage = 'ELIGIBILITY';
    changedDriver = selected.driverId;
    await fleet.query("UPDATE drivers SET status='OFFLINE' WHERE id=$1", [
      changedDriver,
    ]);
    assert.equal((await post()).status, 409);
    await fleet.query("UPDATE drivers SET status='AVAILABLE' WHERE id=$1", [
      changedDriver,
    ]);
    changedDriver = undefined;
    checks.push('real Fleet eligibility change prevents approval');
    stage = 'ROUTE_FIDELITY';
    [contactBefore] = await order.query(
      'SELECT sender_lat,sender_lng FROM order_contacts WHERE order_id=$1',
      [source.orderId],
    );
    await order.query(
      'UPDATE order_contacts SET sender_lat=sender_lat+0.001 WHERE order_id=$1',
      [source.orderId],
    );
    const mismatch = await post();
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.code, 'APPROVAL_ROUTE_MISMATCH');
    await order.query(
      'UPDATE order_contacts SET sender_lat=$2,sender_lng=$3 WHERE order_id=$1',
      [source.orderId, contactBefore.sender_lat, contactBefore.sender_lng],
    );
    contactBefore = undefined;
    checks.push(
      'real Order coordinate change reruns routing and rejects changed proposal hash',
    );
    stage = 'REJECT';
    const rejected = await post(rejectedProposal, randomUUID(), {
      decisionId,
      action: 'REJECT',
      reason: 'Synthetic operator rejects alternative',
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.data.status, 'REJECTED');
    assert.equal(rejected.body.data.manifestId, null);
    checks.push('valid REJECT persists a final receipt without a manifest');
    if (e.APPROVAL_API_RACE) {
      stage = 'BUSINESS_WRITER_RACE';
      await refresh();
      const apiRequest = post(selected, randomUUID());
      let businessRequest;
      if (e.APPROVAL_API_RACE === 'manual') {
        businessRequest = fetch(origin + '/api/v1/dispatch/manual-assign', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + bearer,
          },
          body: JSON.stringify({
            orderId: source.orderId,
            shipmentUnitIds: selected.shipmentUnitIds,
            vehicleId: rejectedProposal.vehicleId,
            driverId: rejectedProposal.driverId,
          }),
        }).then(async (r) => ({ status: r.status, body: await r.json() }));
      } else {
        assert.equal(e.APPROVAL_API_RACE, 'auto');
        businessRequest = (async () => {
          const raw = await (
            await fetch(
              e.ORDER_SERVICE_URL + '/api/v1/orders/' + source.orderId,
              { headers: { 'X-Internal-Api-Key': e.INTERNAL_API_KEY } },
            )
          ).json();
          const inputs = dispatch.buildUnitOrderInputs(
            raw.data || raw,
            selected.shipmentUnitIds,
          );
          const vehicles = (
            await dispatch.gatherAvailableVehicles(
              { orders: inputs },
              106.659,
              10.773,
              1000,
            )
          ).filter((v) => v.vehicleId === rejectedProposal.vehicleId);
          assert.equal(vehicles.length, 1);
          try {
            const result = await dispatch.planAutoDispatch({
              orders: inputs,
              vehicles,
            });
            return { status: result.manifests?.length ? 201 : 409 };
          } catch (error) {
            if (error.status === 409) return { status: 409 };
            throw error;
          }
        })();
      }
      const [apiResult, businessResult] = await Promise.all([
        apiRequest,
        businessRequest,
      ]);
      assert([200, 409].includes(apiResult.status));
      assert([201, 409].includes(businessResult.status));
      const offered = await ds.query(
        "SELECT DISTINCT m.id,m.driver_id,m.vehicle_id FROM manifests m JOIN manifest_stops s ON s.manifest_id=m.id WHERE s.order_id=$1 AND m.status IN ('OFFERED','ASSIGNED','IN_PROGRESS')",
        [source.orderId],
      );
      assert.equal(offered.length, 1);
      assert.equal(
        Number(apiResult.status === 200) +
          Number(businessResult.status === 201),
        1,
      );
      const [record] = await ds.query(
        'SELECT count(*) n FROM agent_approval_receipts WHERE proposal_id=$1',
        [selected.proposalId],
      );
      assert.equal(Number(record.n), apiResult.status === 200 ? 1 : 0);
      const state = await order.query(
        'SELECT status,driver_id FROM shipment_units WHERE order_id=$1',
        [source.orderId],
      );
      assert(
        state.every((u) => u.status === 'CREATED' && u.driver_id === null),
      );
      const report = {
        status: 'PASS',
        kind: 'real Human Approval API vs existing business writer race',
        race: e.APPROVAL_API_RACE,
        caseId: context.decision.caseId,
        decisionId,
        sourceManifestId: source.finalManifestId,
        eventId: source.eventId,
        apiHttpStatus: apiResult.status,
        businessStatus: businessResult.status,
        manifestId: offered[0].id,
        apiReceiptId: apiResult.body.data?.receiptId || null,
        activeUnitReservations: 1,
        distinctCandidateResources: true,
        unitAssignments: 0,
        driverAcceptCalls: 0,
        llmRequests: 0,
      };
      fs.writeFileSync(
        '/e2e-evidence/approval-api-postgres.json',
        JSON.stringify(report, null, 2),
      );
      console.log(JSON.stringify(report));
      return;
    }
    stage = 'ROLLBACK_AFTER_OFFER';
    const key = randomUUID();
    approvalBody = {
      decisionId,
      action: 'APPROVE',
      reason: 'Synthetic API rollback verification',
    };
    const owner = new DataSource({
      type: 'postgres',
      host: 'agent-e2e-pg',
      database: 'agent_e2e_business_producer',
      username: 'agent_setup',
      password: e.E2E_DB_PASSWORD,
      synchronize: false,
      migrationsRun: false,
      logging: false,
    });
    await owner.initialize();
    await identity(owner, 'agent_e2e_business_producer', 'agent_setup');
    try {
      await owner.query(`CREATE FUNCTION public.test_approval_api_failure() RETURNS trigger LANGUAGE plpgsql AS $test$ BEGIN
     IF NEW.reason='Synthetic API rollback verification' THEN RAISE EXCEPTION 'Synthetic receipt failure' USING ERRCODE='23514'; END IF; RETURN NEW; END $test$`);
      await owner.query(
        `CREATE TRIGGER test_approval_api_failure BEFORE INSERT ON public.agent_approval_receipts FOR EACH ROW EXECUTE FUNCTION public.test_approval_api_failure()`,
      );
      assert.equal((await post(selected, key)).status, 503);
      assert.equal(
        (
          await ds.query(
            "SELECT count(DISTINCT m.id) n FROM manifests m JOIN manifest_stops s ON s.manifest_id=m.id WHERE s.order_id=$1 AND m.status='OFFERED'",
            [source.orderId],
          )
        )[0].n,
        '0',
      );
      assert.equal(
        (
          await ds.query(
            'SELECT count(*) n FROM agent_approval_receipts WHERE idempotency_key=$1',
            [key],
          )
        )[0].n,
        '0',
      );
    } finally {
      await owner.query(
        'DROP TRIGGER IF EXISTS test_approval_api_failure ON public.agent_approval_receipts',
      );
      await owner.query(
        'DROP FUNCTION IF EXISTS public.test_approval_api_failure()',
      );
      await owner.destroy();
    }
    checks.push(
      'receipt INSERT failure after native offer writes rolls back offer/stops/receipt; same key is reusable',
    );
    stage = 'APPROVE';
    await refresh();
    const [first, second] = await Promise.all([
      post(selected, key),
      post(selected, key),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(first.body, second.body);
    const receipt = first.body.data;
    assert.equal(receipt.status, 'OFFERED');
    assert.equal(receipt.actorId, actor);
    const manifest = await ds.getRepository(Manifest).findOneOrFail({
      where: { id: receipt.manifestId },
      relations: { stops: true },
    });
    assert.equal(manifest.status, 'OFFERED');
    assert.equal(manifest.driverId, selected.driverId);
    assert.equal(manifest.vehicleId, selected.vehicleId);
    assert.equal(Number(manifest.totalDistanceKm), selected.distanceKm);
    assert.equal(
      Number(manifest.estimatedDurationMinutes),
      selected.estimatedMinutes,
    );
    assert.deepEqual(
      manifest.stops
        .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
        .map((s) => ({
          sequence: s.sequenceOrder,
          shipmentUnitId: s.shipmentUnitIds[0],
          type: s.stopType,
        })),
      selected.stops.map(({ sequence, shipmentUnitId, type }) => ({
        sequence,
        shipmentUnitId,
        type,
      })),
    );
    checks.push(
      'concurrent same-key HTTP approvals commit one native manual OFFERED with exact route/metrics/pair/units',
    );
    assert.equal((await post(selected, randomUUID())).status, 409);
    assert.equal(
      (await post(selected, key, { decisionId, action: 'REJECT' })).status,
      409,
    );
    assert.equal(
      (
        await post(
          selected,
          key,
          undefined,
          'Bearer ' + token(randomUUID(), ['SUPER_ADMIN']),
        )
      ).status,
      409,
    );
    checks.push(
      'different-key same proposal and same-key changed actor/payload conflict',
    );
    stage = 'COMMITTED_REPLAY';
    await storage.destroy();
    const replay = await post(selected, key);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, first.body);
    await storage.initialize();
    checks.push(
      'committed replay bypasses unavailable Agent dependency and creates no new effect',
    );
    assert.equal(
      (
        await ds.query(
          'SELECT count(*) n FROM agent_approval_receipts WHERE proposal_id=$1',
          [selected.proposalId],
        )
      )[0].n,
      '1',
    );
    assert.equal(
      (
        await ds.query(
          "SELECT count(DISTINCT m.id) n FROM manifests m JOIN manifest_stops s ON s.manifest_id=m.id WHERE s.order_id=$1 AND m.status IN ('OFFERED','ASSIGNED','IN_PROGRESS')",
          [source.orderId],
        )
      )[0].n,
      '1',
    );
    const units = await order.query(
      'SELECT status,driver_id FROM shipment_units WHERE order_id=$1',
      [source.orderId],
    );
    assert(units.every((u) => u.status === 'CREATED' && u.driver_id === null));
    assert.equal(
      (await reader.approval(decisionId)).decisionFingerprint,
      beforeFingerprint,
    );
    let immutable = false;
    try {
      await storage.query(
        'UPDATE agent_decisions SET snapshot_text=snapshot_text WHERE id=$1',
        [decisionId],
      );
    } catch {
      immutable = true;
    }
    assert(immutable);
    assert.equal(
      (
        await storage.query(
          'SELECT count(*) n FROM agent_model_attempts WHERE run_id=$1',
          [context.decision.runId],
        )
      )[0].n,
      '0',
    );
    const report = {
      status: 'PASS',
      kind: 'real native producer/Agent/VRP to Human Approval HTTP/storage E2E; UI not implemented',
      checks,
      caseId: context.decision.caseId,
      decisionId,
      sourceManifestId: source.finalManifestId,
      eventId: source.eventId,
      receiptId: receipt.receiptId,
      rejectedReceiptId: rejected.body.data.receiptId,
      manifestId: manifest.id,
      proposalId: selected.proposalId,
      distanceKm: selected.distanceKm,
      estimatedMinutes: selected.estimatedMinutes,
      exactRoute: true,
      executionAuthority: false,
      requiresHumanApproval: true,
      llmRequests: 0,
      driverAcceptCalls: 0,
      immutableDecision: true,
      unitAssignments: 0,
      publicGatewayContainerUpdated: false,
    };
    fs.writeFileSync(
      '/e2e-evidence/approval-api-postgres.json',
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report));
  } finally {
    if (changedDriver)
      await fleet.query("UPDATE drivers SET status='AVAILABLE' WHERE id=$1", [
        changedDriver,
      ]);
    if (contactBefore)
      await order.query(
        'UPDATE order_contacts SET sender_lat=$2,sender_lng=$3 WHERE order_id=$1',
        [source.orderId, contactBefore.sender_lat, contactBefore.sender_lng],
      );
    if (app) await app.close();
    await host.onModuleDestroy();
    if (redis) await redis.quit();
    if (server) await server.close();
    if (storage.isInitialized) await storage.destroy();
    await fleet.destroy();
    await order.destroy();
    await ds.destroy();
  }
}
main().catch((e) => {
  console.error(
    'APPROVAL_API_E2E_FAILED',
    stage,
    e.code || e.name,
    e.status || '',
  );
  process.exitCode = 1;
});
