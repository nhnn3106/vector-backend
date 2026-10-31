import { randomUUID } from 'crypto';
import { DataSource, type QueryRunner } from 'typeorm';
import { parseAgentConfig } from './agent-config';
import { createAgentHostDataSource } from './host/agent-host.data-source';
import { AgentRunRepository } from './persistence/agent-run.repository';
import { AgentMultiVehicleVrpSimulation } from './runtime/agent-multi-vehicle-vrp.simulation';
import { AgentFoundationSchema1791763200000 } from './migrations/1791763200000-AgentFoundationSchema';
import { AgentFoundationIntegrity1791763200001 } from './migrations/1791763200001-AgentFoundationIntegrity';
import { AgentDecisionStorage1791763200002 } from './migrations/1791763200002-AgentDecisionStorage';
import { CascadingRejectionCase1791763200003 } from './migrations/1791763200003-CascadingRejectionCase';
import { AgentMultiVehicleSplitSchema1791763200004 } from './migrations/1791763200004-AgentMultiVehicleSplitSchema';
import { AgentApprovalReceiptRepository } from '../dispatch/agent-approval-receipt.repository';
import { Merchant } from '../entities/merchant.entity';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { ExternalHub } from '../entities/external-hub.entity';
import { Zone } from '../entities/zone.entity';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { ManifestAddonOffer } from '../entities/manifest-addon-offer.entity';
import { StopStatusEventOutbox1760000000000 } from '../migrations/1760000000000-StopStatusEventOutbox';
import { ArrivalExceptionRequest1760000000001 } from '../migrations/1760000000001-ArrivalExceptionRequest';
import { EscrowAcceptanceOperations1760000000002 } from '../migrations/1760000000002-EscrowAcceptanceOperations';
import { AssignmentEventOutbox1760000000003 } from '../migrations/1760000000003-AssignmentEventOutbox';
import { AgentApprovalReceipts1760000000004 } from '../migrations/1760000000004-AgentApprovalReceipts';
import { AgentApprovalReceiptParts1760000000007 } from '../migrations/1760000000007-AgentApprovalReceiptParts';

// Set only to disposable, dedicated PostgreSQL databases: these suites run and
// revert schema migrations and truncate Agent tables.
const agentUrl = process.env.AGENT_SPLIT_TEST_AGENT_DATABASE_URL;
const dispatcherUrl = process.env.AGENT_SPLIT_TEST_DISPATCHER_DATABASE_URL;
const agentSuite = agentUrl ? describe : describe.skip;
const dispatcherSuite = dispatcherUrl ? describe : describe.skip;

const sorted = (ids: string[]) => [...ids].sort();
const splitEvent = (orderId: string, units: string[]) => ({
  eventId: randomUUID(),
  eventVersion: 1 as const,
  eventType: 'dispatch.no_single_vehicle_capacity.v1' as const,
  aggregateType: 'Order' as const,
  orderId,
  shipmentUnitIds: units,
  totalWeightKg: 900,
  totalVolumeCbm: 6,
  maxFleetWeightKg: 500,
  maxFleetVolumeCbm: 4,
  occurredAt: new Date().toISOString(),
  correlationId: randomUUID(),
  causationId: null,
});

// Agent migrations pin search_path inside their transaction, so they are applied
// the way the Agent migration executor does: one explicit transaction each,
// without TypeORM's unqualified history insert.
const agentMigrations = () => [
  new AgentFoundationSchema1791763200000(),
  new AgentFoundationIntegrity1791763200001(),
  new AgentDecisionStorage1791763200002(),
  new CascadingRejectionCase1791763200003(),
  new AgentMultiVehicleSplitSchema1791763200004(),
];
async function inTransaction(
  source: DataSource,
  work: (runner: QueryRunner) => Promise<void>,
) {
  const runner = source.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  try {
    await work(runner);
    await runner.commitTransaction();
  } catch (error) {
    await runner.rollbackTransaction();
    throw error;
  } finally {
    await runner.release();
  }
}
const insertCascadingCase = (source: DataSource) => {
  const warningId = randomUUID();
  return source.query(
    `INSERT INTO public.agent_cases (id,case_kind,source_manifest_id,source_warning_id,episode_key,state,next_generation,created_at,updated_at)
     VALUES ($1,'CASCADING_REJECTION',$2,$3,$4,'OPEN',0,now(),now())`,
    [randomUUID(), randomUUID(), warningId, `cascading-rejection:${warningId}`],
  );
};
const splitColumns = async (source: DataSource) =>
  (
    await source.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='agent_cases' AND column_name IN ('source_order_id','source_shipment_unit_ids')`,
    )
  )[0].n;

agentSuite('Agent storage: multi-vehicle split on PostgreSQL', () => {
  let source: DataSource;
  let runs: AgentRunRepository;

  beforeAll(async () => {
    const url = new URL(agentUrl!);
    source = createAgentHostDataSource(
      {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        username: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        ssl: false,
      },
      'storage',
    );
    await source.initialize();
    await source.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    for (const migration of agentMigrations())
      await inTransaction(source, (runner) => migration.up(runner));
    runs = new AgentRunRepository(
      source,
      parseAgentConfig({
        AGENT_ENABLED: 'true',
        AGENT_MULTI_VEHICLE_SPLIT_ENABLED: 'true',
      }),
    );
  });
  afterAll(async () => {
    if (source?.isInitialized) await source.destroy();
  });

  it('applies migrations 0000 through 0004 on PostgreSQL', async () => {
    const columns = await source.query<
      { column_name: string; udt_name: string }[]
    >(
      `SELECT column_name, udt_name FROM information_schema.columns
       WHERE table_name='agent_cases' AND column_name IN ('source_order_id','source_shipment_unit_ids') ORDER BY column_name`,
    );
    expect(columns).toEqual([
      { column_name: 'source_order_id', udt_name: 'uuid' },
      { column_name: 'source_shipment_unit_ids', udt_name: '_uuid' },
    ]);
  });

  it('admits once per order, stores sorted units and claims them without the producer outbox', async () => {
    const orderId = randomUUID();
    const units = [randomUUID(), randomUUID(), randomUUID()];
    const first = await runs.admitMultiVehicleSplit(splitEvent(orderId, units));
    const replay = await runs.admitMultiVehicleSplit(
      splitEvent(orderId, units),
    );
    expect(first.replayed).toBe(false);
    expect(replay).toMatchObject({
      replayed: true,
      run: { runId: first.run.runId },
    });
    const [row] = await source.query<{ units: string[] }[]>(
      'SELECT source_shipment_unit_ids AS units FROM public.agent_cases WHERE source_order_id=$1',
      [orderId],
    );
    expect(row.units).toEqual(sorted(units));
    const claimed = await runs.claimNext(randomUUID());
    expect(claimed).toMatchObject({
      caseKind: 'MULTI_VEHICLE_SPLIT',
      orderId,
      shipmentUnitIds: sorted(units),
    });
    if (!claimed) throw new Error('NOTHING_CLAIMED');
    await runs.failClaim(
      claimed.run.runId,
      claimed.run.leaseOwner!,
      claimed.run.leaseToken!,
    );
  });

  it.each([
    ['a split case with one unit', 'MULTI_VEHICLE_SPLIT', 'source_order_id', 1],
    ['a split case without units', 'MULTI_VEHICLE_SPLIT', 'source_order_id', 0],
    [
      'a redispatch case with units',
      'REDISPATCH_EXHAUSTED',
      'source_manifest_id',
      2,
    ],
  ])(
    'rejects %s at the CHECK constraint',
    async (_name, kind, column, unitCount) => {
      const source_id = randomUUID();
      const prefix =
        kind === 'MULTI_VEHICLE_SPLIT'
          ? 'multi-vehicle-split'
          : 'redispatch-exhausted';
      const units = unitCount
        ? Array.from({ length: unitCount }, () => randomUUID())
        : null;
      await expect(
        source.query(
          `INSERT INTO public.agent_cases (id,case_kind,${column},source_shipment_unit_ids,episode_key,state,next_generation,created_at,updated_at)
         VALUES ($1,$2,$3,$4::uuid[],$5,'OPEN',0,now(),now())`,
          [randomUUID(), kind, source_id, units, `${prefix}:${source_id}`],
        ),
      ).rejects.toThrow(/ck_agent_cases_source_identity/);
    },
  );

  it('keeps CASCADING_REJECTION cases valid after the split migration', async () => {
    await expect(insertCascadingCase(source)).resolves.toBeDefined();
  });

  it('refuses to revert 0004 while split cases exist, then reverts and re-applies once emptied', async () => {
    const split = new AgentMultiVehicleSplitSchema1791763200004();
    await expect(
      inTransaction(source, (runner) => split.down(runner)),
    ).rejects.toThrow('AGENT_MULTI_VEHICLE_SPLIT_DOWN_NONEMPTY');
    expect(await splitColumns(source)).toBe(2);
    // Agent history is append-only (DELETE/TRUNCATE are refused), so rebuild an empty schema.
    await source.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    for (const migration of agentMigrations())
      await inTransaction(source, (runner) => migration.up(runner));
    await inTransaction(source, (runner) => split.down(runner));
    expect(await splitColumns(source)).toBe(0);
    // down restores the 0003 (cascading) definitions, not the pre-cascading ones.
    await expect(insertCascadingCase(source)).resolves.toBeDefined();
    await expect(
      source.query(
        `INSERT INTO public.agent_cases (id,case_kind,source_manifest_id,episode_key,state,next_generation,created_at,updated_at)
         VALUES ($1,'MULTI_VEHICLE_SPLIT',NULL,'x','OPEN',0,now(),now())`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/ck_agent_cases_kind/);
    await inTransaction(source, (runner) => split.up(runner));
    expect(await splitColumns(source)).toBe(2);
  });
});

dispatcherSuite(
  'Dispatcher: multi-vehicle approval receipts on PostgreSQL',
  () => {
    let source: DataSource;
    const actorId = 'operator-integration';

    beforeAll(async () => {
      source = new DataSource({
        type: 'postgres',
        url: dispatcherUrl,
        entities: [
          Merchant,
          DispatcherOrder,
          ExternalHub,
          Zone,
          Manifest,
          ManifestStop,
          ManifestAddonOffer,
        ],
        synchronize: false,
        migrations: [
          StopStatusEventOutbox1760000000000,
          ArrivalExceptionRequest1760000000001,
          EscrowAcceptanceOperations1760000000002,
          AssignmentEventOutbox1760000000003,
          AgentApprovalReceipts1760000000004,
          AgentApprovalReceiptParts1760000000007,
        ],
        migrationsRun: false,
      });
      await source.initialize();
      await source.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
      await source.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
      // The app relies on synchronize for base tables; run the SQL migrations on top.
      await source.synchronize();
      await source.runMigrations();
    });
    afterAll(async () => {
      if (source?.isInitialized) await source.destroy();
    });

    const offered = async () => {
      const manifests = source.getRepository(Manifest);
      const manifest = await manifests.save(
        manifests.create({
          manifestCode: `IT-${randomUUID()}`,
          driverId: randomUUID(),
          vehicleId: randomUUID(),
          status: 'OFFERED',
        }),
      );
      return manifest.id;
    };
    const command = (
      action: 'APPROVE' | 'REJECT',
      proposalId = randomUUID().replace(/-/g, '').padEnd(64, 'a'),
    ) => ({
      identity: { proposalId, idempotencyKey: randomUUID() },
      request: { decisionId: randomUUID(), action },
      caseId: randomUUID(),
      decisionFingerprint: 'b'.repeat(64),
      actorId,
    });

    it('records one receipt and ordered parts, and replays the same outcome', async () => {
      const ids = [await offered(), await offered()];
      const input = command('APPROVE');
      const repo = new AgentApprovalReceiptRepository(source.manager);
      const receipt = await repo.decideMultiVehicle(input, () =>
        Promise.resolve(ids),
      );
      expect(receipt).toMatchObject({ status: 'OFFERED', manifestIds: ids });
      const parts = await source.query<
        { part_index: number; manifest_id: string }[]
      >(
        'SELECT part_index, manifest_id FROM public.agent_approval_receipt_parts WHERE receipt_id=$1 ORDER BY part_index',
        [receipt.receiptId],
      );
      expect(parts).toEqual([
        { part_index: 0, manifest_id: ids[0] },
        { part_index: 1, manifest_id: ids[1] },
      ]);
      const [row] = await source.query<{ manifest_id: string }[]>(
        'SELECT manifest_id FROM public.agent_approval_receipts WHERE receipt_id=$1',
        [receipt.receiptId],
      );
      expect(row.manifest_id).toBe(ids[0]);
      await expect(
        repo.replayMultiVehicle(input.identity, input.request, actorId),
      ).resolves.toMatchObject({
        receiptId: receipt.receiptId,
        manifestIds: ids,
      });
    });

    it('records a REJECT without parts', async () => {
      const receipt = await new AgentApprovalReceiptRepository(
        source.manager,
      ).decideMultiVehicle(command('REJECT'), () =>
        Promise.reject(new Error('must not create offers')),
      );
      expect(receipt).toMatchObject({ status: 'REJECTED', manifestIds: null });
    });

    it('rolls back the receipt when a part manifest is already bound to another approval', async () => {
      const shared = await offered();
      const repo = new AgentApprovalReceiptRepository(source.manager);
      await repo.decideMultiVehicle(command('APPROVE'), async () => [
        await offered(),
        shared,
      ]);
      const second = command('APPROVE');
      await expect(
        repo.decideMultiVehicle(second, async () => [await offered(), shared]),
      ).rejects.toThrow('APPROVAL_CONCURRENT_CONFLICT');
      const left = await source.query<{ n: number }[]>(
        'SELECT count(*)::int AS n FROM public.agent_approval_receipts WHERE idempotency_key=$1',
        [second.identity.idempotencyKey],
      );
      expect(left[0].n).toBe(0);
    });

    it('runs the simulation unit-reservation query against the real schema', async () => {
      const orderId = randomUUID();
      const unit = randomUUID();
      const sim = new AgentMultiVehicleVrpSimulation(
        (sql, params) => source.query(sql, params as string[]),
        { get: jest.fn(), post: jest.fn() },
      );
      const reserved = (units: string[]) =>
        sim['unitsReserved'](orderId, units);
      await expect(reserved([unit])).resolves.toBe(false);
      const manifestId = await offered();
      const stops = source.getRepository(ManifestStop);
      await stops.save(
        stops.create({
          manifestId,
          orderId,
          shipmentUnitIds: [unit],
          sequenceOrder: 1,
          stopType: 'PICKUP',
          status: 'PENDING',
        }),
      );
      await expect(reserved([unit, randomUUID()])).resolves.toBe(true);
      await expect(reserved([randomUUID()])).resolves.toBe(false);
    });

    it('reverts and re-applies migration 0007', async () => {
      await source.query('TRUNCATE public.agent_approval_receipt_parts');
      await source.undoLastMigration();
      const gone = await source.query<{ t: string | null }[]>(
        `SELECT to_regclass('public.agent_approval_receipt_parts') AS t`,
      );
      expect(gone[0].t).toBeNull();
      await source.runMigrations();
      const back = await source.query<{ t: string | null }[]>(
        `SELECT to_regclass('public.agent_approval_receipt_parts') AS t`,
      );
      expect(back[0].t).toBe('agent_approval_receipt_parts');
    });
  },
);
