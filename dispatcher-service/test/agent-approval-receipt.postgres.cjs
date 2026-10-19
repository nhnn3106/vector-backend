/* Explicit private-DB persistence tests; no HTTP, Agent activation or driver acceptance. */
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const { DataSource } = require('typeorm');
const { Manifest } = require('/app/dist/entities/manifest.entity');
const { ManifestStop } = require('/app/dist/entities/manifest-stop.entity');
const {
  AgentApprovalReceipt,
} = require('/app/dist/entities/agent-approval-receipt.entity');
const {
  AgentApprovalReceipts1760000000004: Migration,
} = require('/app/dist/migrations/1760000000004-AgentApprovalReceipts');
const {
  AgentApprovalReceiptRepository: Repository,
  normalizeApprovalReceiptCommand: normalize,
} = require('/app/dist/dispatch/agent-approval-receipt.repository');
const {
  lockShipmentUnitReservations,
} = require('/app/dist/dispatch/shipment-unit-reservation');
const hash = () => createHash('sha256').update(randomUUID()).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let stage = 'IDENTITY';

async function connect(role) {
  const db = new DataSource({
    type: 'postgres',
    host: 'agent-e2e-pg',
    database: 'agent_e2e_business_producer',
    username: role,
    password: process.env.E2E_DB_PASSWORD,
    logging: false,
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
    entities: [Manifest, ManifestStop, AgentApprovalReceipt],
  });
  await db.initialize();
  const [id] =
    await db.query(`SELECT current_database() db,current_user usr,r.rolsuper,
    shobj_description(d.oid,'pg_database') marker FROM pg_database d JOIN pg_roles r ON r.rolname=current_user
    WHERE d.datname=current_database()`);
  assert.equal(id.db, 'agent_e2e_business_producer');
  assert.equal(id.usr, role);
  assert.equal(id.rolsuper, false);
  assert.equal(id.marker, 'vector.agent.e2e=20261018;synthetic-only');
  return db;
}
async function main() {
  assert.equal(process.env.E2E_BUSINESS_MODE, '20261018');
  assert.equal(process.env.E2E_DB_HOST, 'agent-e2e-pg');
  assert.equal(process.env.TYPEORM_SYNCHRONIZE, 'false');
  assert.equal(process.env.AGENT_LLM_ENABLED, 'false');
  if (process.argv[2] === 'migrate') {
    const owner = await connect('agent_setup');
    try {
      assert.equal(
        (
          await owner.query(
            "SELECT to_regclass('public.agent_approval_receipts') t",
          )
        )[0].t,
        null,
      );
      const runner = owner.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        const migration = new Migration();
        await migration.up(runner);
        await migration.down(runner);
        assert.equal(
          (
            await runner.query(
              "SELECT to_regclass('public.agent_approval_receipts') t",
            )
          )[0].t,
          null,
        );
        await migration.up(runner);
        await runner.query(
          'GRANT SELECT,INSERT ON public.agent_approval_receipts TO agent_business_runtime',
        );
        await runner.commitTransaction();
      } catch (error) {
        await runner.rollbackTransaction();
        throw error;
      } finally {
        await runner.release();
      }
      console.log('MIGRATION_UP_DOWN_UP_PASS_NON_SUPERUSER');
    } finally {
      await owner.destroy();
    }
    return;
  }
  assert.equal(process.argv[2], 'verify');
  const db = await connect('agent_business_runtime'),
    other = await connect('agent_business_runtime');
  const repos = [new Repository(db.manager), new Repository(other.manager)];
  const cases = [],
    parents = [],
    manifestIds = [],
    checks = [];
  const command = (action = 'APPROVE') => {
    const caseId = randomUUID();
    cases.push(caseId);
    return {
      identity: { idempotencyKey: randomUUID(), proposalId: hash() },
      request: { decisionId: randomUUID(), action, reason: ' Reviewed ' },
      caseId,
      decisionFingerprint: hash(),
      actorId: 'synthetic-authenticated-operator',
    };
  };
  let callbacks = 0;
  const offer = async (manager) => {
    callbacks++;
    assert.equal(manager.queryRunner.isTransactionActive, true);
    const row = await manager.getRepository(Manifest).save({
      id: randomUUID(),
      manifestCode: 'APPROVAL-TEST-' + randomUUID(),
      status: 'OFFERED',
      driverId: randomUUID(),
      vehicleId: randomUUID(),
    });
    manifestIds.push(row.id);
    return row.id;
  };
  const receiptCount = async (input) =>
    Number(
      (
        await db.query(
          'SELECT count(*) n FROM public.agent_approval_receipts WHERE case_id=$1',
          [input.caseId],
        )
      )[0].n,
    );
  const raw = async (receipt, overrides = {}) => {
    const row = { ...receipt, receiptId: randomUUID(), ...overrides };
    return db.query(
      `INSERT INTO public.agent_approval_receipts(receipt_id,schema_version,idempotency_key,case_id,decision_id,
      proposal_id,decision_fingerprint,request_fingerprint,actor_id,action,status,reason,manifest_id)
      VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        row.receiptId,
        row.idempotencyKey,
        row.caseId,
        row.decisionId,
        row.proposalId,
        row.decisionFingerprint,
        row.requestFingerprint,
        row.actorId,
        row.action,
        row.status,
        row.reason,
        row.manifestId,
      ],
    );
  };
  const dbError = async (work, code, constraint) =>
    assert.rejects(
      work,
      (error) =>
        error.code === code && (!constraint || error.constraint === constraint),
    );
  try {
    stage = 'SAME_KEY';
    const input = command();
    const before = callbacks;
    const otherPid = (await other.query('SELECT pg_backend_pid() pid'))[0].pid;
    let advisoryWaitObserved = false;
    let signalEntered;
    const entered = new Promise((resolve) => {
      signalEntered = resolve;
    });
    const gatedOffer = async (manager) => {
      const id = await offer(manager);
      signalEntered();
      for (let i = 0; i < 20; i++) {
        const [waiter] = await db.query(
          'SELECT wait_event FROM pg_stat_activity WHERE pid=$1',
          [otherPid],
        );
        if (waiter?.wait_event === 'advisory') {
          advisoryWaitObserved = true;
          break;
        }
        await sleep(25);
      }
      assert(
        advisoryWaitObserved,
        'Second request must wait on the PostgreSQL arbitration lock',
      );
      return id;
    };
    const firstRequest = repos[0].decide(input, gatedOffer);
    await Promise.race([entered, firstRequest]);
    const [one, two] = await Promise.all([
      firstRequest,
      repos[1].decide(input, offer),
    ]);
    assert(advisoryWaitObserved);
    assert.deepEqual(one, two);
    assert.equal(callbacks - before, 1);
    assert.equal(await receiptCount(input), 1);
    checks.push(
      'concurrent same key waits on real PostgreSQL advisory lock and returns one receipt/offer',
    );
    const replay = await repos[1].decide(
      { ...input, request: { ...input.request, reason: 'Reviewed' } },
      offer,
    );
    assert.deepEqual(replay, one);
    assert.equal(callbacks - before, 1);
    assert.deepEqual(
      await repos[1].replay(input.identity, input.request, input.actorId),
      one,
    );
    checks.push(
      'commit then normalized retry/replay returns the stored receipt without callback or remote preflight',
    );
    await assert.rejects(
      repos[0].decide({ ...input, actorId: 'another-operator' }, offer),
      /IDEMPOTENCY_CONFLICT/,
    );
    await assert.rejects(
      repos[1].replay(input.identity, input.request, 'another-operator'),
      /IDEMPOTENCY_CONFLICT/,
    );
    await assert.rejects(
      repos[0].decide(
        { ...input, request: { ...input.request, action: 'REJECT' } },
        offer,
      ),
      /IDEMPOTENCY_CONFLICT/,
    );
    checks.push('same key with changed actor or request conflicts');

    stage = 'DIFFERENT_KEYS';
    for (const [firstAction, competingAction] of [
      ['APPROVE', 'APPROVE'],
      ['APPROVE', 'REJECT'],
      ['REJECT', 'APPROVE'],
    ]) {
      const first = command(firstAction);
      const second = {
        ...first,
        identity: { ...first.identity, idempotencyKey: randomUUID() },
        request: { ...first.request, action: competingAction },
      };
      const start = callbacks;
      const outcomes = await Promise.allSettled([
        repos[0].decide(first, offer),
        repos[1].decide(second, offer),
      ]);
      assert.equal(
        outcomes.filter((result) => result.status === 'fulfilled').length,
        1,
      );
      assert.match(
        outcomes.find((result) => result.status === 'rejected').reason.message,
        /ALREADY_DECIDED/,
      );
      const winner = outcomes.find(
        (result) => result.status === 'fulfilled',
      ).value;
      assert.equal(callbacks - start, winner.action === 'APPROVE' ? 1 : 0);
      assert.equal(await receiptCount(first), 1);
      checks.push(
        'different keys ' +
          firstAction +
          ' vs ' +
          competingAction +
          ': one final result',
      );
    }
    const rejection = command('REJECT'),
      count = callbacks;
    const rejected = await repos[0].decide(rejection, offer);
    assert.equal(rejected.manifestId, null);
    assert.equal(callbacks, count);
    checks.push('REJECT commits no offer and never calls the offer writer');

    stage = 'DB_CONSTRAINTS';
    await dbError(
      raw(rejected, { proposalId: hash() }),
      '23505',
      'uq_agent_approval_idempotency',
    );
    await dbError(
      raw(rejected, { idempotencyKey: randomUUID() }),
      '23505',
      'uq_agent_approval_proposal',
    );
    await dbError(
      raw(one, { idempotencyKey: randomUUID(), proposalId: hash() }),
      '23505',
      'uq_agent_approval_manifest',
    );
    await dbError(
      raw(rejected, {
        idempotencyKey: randomUUID(),
        proposalId: hash(),
        status: 'OFFERED',
      }),
      '23514',
    );
    await dbError(
      raw(one, {
        idempotencyKey: randomUUID(),
        proposalId: hash(),
        manifestId: randomUUID(),
      }),
      '23514',
    );
    await dbError(
      db.query('DELETE FROM public.manifests WHERE id=$1', [one.manifestId]),
      '23503',
      'fk_agent_approval_manifest',
    );
    await dbError(
      db.query(
        "UPDATE public.agent_approval_receipts SET actor_id='tampered' WHERE receipt_id=$1",
        [one.receiptId],
      ),
      '42501',
    );
    const fks = await db.query(
      "SELECT conname FROM pg_constraint WHERE conrelid='public.agent_approval_receipts'::regclass AND contype='f'",
    );
    assert.deepEqual(
      fks.map((row) => row.conname),
      ['fk_agent_approval_manifest'],
    );
    const schemaOwner = await connect('agent_setup');
    try {
      await dbError(
        schemaOwner.query(
          "UPDATE public.agent_approval_receipts SET actor_id='tampered' WHERE receipt_id=$1",
          [one.receiptId],
        ),
        '23514',
      );
    } finally {
      await schemaOwner.destroy();
    }
    checks.push(
      'DB unique keys, result CHECK, offer guard, FK RESTRICT and runtime privileges pass',
    );
    checks.push(
      'no fictitious cross-database Agent Case/Decision foreign keys',
    );

    stage = 'ROLLBACK';
    const rollback = command();
    let rolledBackId;
    await assert.rejects(
      repos[0].decide(rollback, async (manager) => {
        rolledBackId = await offer(manager);
        throw new Error('simulated failure before receipt');
      }),
      /simulated failure/,
    );
    assert.equal(await receiptCount(rollback), 0);
    assert.equal(
      (
        await db.query('SELECT id FROM public.manifests WHERE id=$1', [
          rolledBackId,
        ])
      ).length,
      0,
    );
    const repaired = await repos[0].decide(rollback, offer);
    assert.equal(repaired.status, 'OFFERED');
    const invalid = command();
    let invalidId;
    await dbError(
      repos[0].decide(invalid, async (manager) => {
        invalidId = await offer(manager);
        await manager.query(
          "UPDATE public.manifests SET status='REJECTED' WHERE id=$1",
          [invalidId],
        );
        return invalidId;
      }),
      '23514',
    );
    assert.equal(await receiptCount(invalid), 0);
    assert.equal(
      (
        await db.query('SELECT id FROM public.manifests WHERE id=$1', [
          invalidId,
        ])
      ).length,
      0,
    );
    checks.push(
      'callback failure or invalid offer rolls back both writes; same key can retry',
    );

    stage = 'ATOMIC_VISIBILITY';
    const atomic = command();
    const committed = await repos[0].decide(atomic, async (manager) => {
      const id = await offer(manager);
      assert.equal(
        (await other.query('SELECT id FROM public.manifests WHERE id=$1', [id]))
          .length,
        0,
      );
      assert.equal(await receiptCount(atomic), 0);
      return id;
    });
    assert.equal(
      (
        await other.query('SELECT id FROM public.manifests WHERE id=$1', [
          committed.manifestId,
        ])
      ).length,
      1,
    );
    assert.equal(await receiptCount(atomic), 1);
    checks.push(
      'separate connection sees neither partial offer nor receipt before commit',
    );

    stage = 'CONNECTION_LOSS';
    const lost = command();
    const blocker = db.createQueryRunner();
    await blocker.connect();
    await blocker.startTransaction();
    const backendPid = (await blocker.query('SELECT pg_backend_pid() pid'))[0]
      .pid;
    await blocker.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['approval:proposal:' + lost.identity.proposalId],
    );
    await offer(blocker.manager);
    // Simulate connection/process loss without terminating another backend.
    // Closing the physical client aborts its transaction and releases its locks.
    const disconnected = new Promise((resolve) =>
      blocker.databaseConnection.once('end', resolve),
    );
    await blocker.databaseConnection.end();
    await disconnected;
    await blocker.release().catch(() => undefined);
    const recovered = await repos[1].decide(lost, offer);
    assert.equal(recovered.status, 'OFFERED');
    assert.equal(await receiptCount(lost), 1);
    assert(backendPid > 0);
    checks.push(
      'connection loss before commit releases arbitration and rolls back the uncommitted offer',
    );

    stage = 'RESERVATION_TRANSACTION';
    const coupled = command(),
      parent = randomUUID(),
      unit = randomUUID();
    parents.push(parent);
    await db.query(
      'INSERT INTO public.dispatcher_orders(order_id,merchant_id) VALUES($1,$2)',
      [parent, randomUUID()],
    );
    const result = await repos[0].decide(coupled, async (manager) => {
      await lockShipmentUnitReservations(manager, [
        { orderId: parent, shipmentUnitIds: [unit] },
      ]);
      const id = await offer(manager);
      await manager.getRepository(ManifestStop).save({
        manifestId: id,
        orderId: parent,
        shipmentUnitIds: [unit],
        sequenceOrder: 1,
        stopType: 'PICKUP',
      });
      return id;
    });
    assert.equal(result.status, 'OFFERED');
    checks.push(
      'receipt callback composes with the approved parent-lock reservation in one DB transaction',
    );
    const report = {
      status: 'PASS',
      kind: 'isolated PostgreSQL receipt tests, not Approval API E2E',
      checks,
      fixtureReceiptId: one.receiptId,
      fixtureManifestId: one.manifestId,
      llmRequests: 0,
      driverAcceptCalls: 0,
      brokerOperations: 0,
    };
    fs.writeFileSync(
      '/e2e-evidence/approval-receipt-postgres.json',
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report));
  } finally {
    const owner = await connect('agent_setup');
    try {
      await owner.query(
        'DELETE FROM public.agent_approval_receipts WHERE case_id=ANY($1::uuid[])',
        [cases],
      );
      await db.query('DELETE FROM public.manifests WHERE id=ANY($1::uuid[])', [
        manifestIds,
      ]);
      await db.query(
        'DELETE FROM public.dispatcher_orders WHERE order_id=ANY($1::uuid[])',
        [parents],
      );
    } finally {
      await owner.destroy();
      await other.destroy();
      await db.destroy();
    }
  }
}
main().catch((error) => {
  console.error('APPROVAL_RECEIPT_FAILED', stage, error.code || error.name);
  process.exitCode = 1;
});
