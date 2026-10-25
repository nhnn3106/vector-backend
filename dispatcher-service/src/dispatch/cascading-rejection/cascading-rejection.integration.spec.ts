import { randomUUID } from 'crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { CascadingRejectionEventSchema } from '../../agent/contracts/agent-events';
import { DispatcherOrder } from '../../entities/dispatcher-order.entity';
import { Manifest } from '../../entities/manifest.entity';
import { ManifestStop } from '../../entities/manifest-stop.entity';
import { StopStatusEventOutbox1760000000000 } from '../../migrations/1760000000000-StopStatusEventOutbox';
import { DispatchOfferOutcomes1760000000005 } from '../../migrations/1760000000005-DispatchOfferOutcomes';
import { DispatchRejectionWarnings1760000000006 } from '../../migrations/1760000000006-DispatchRejectionWarnings';
import type { RejectionReport } from '../dto/reject-manifest.dto';
import { CascadingRejectionRecorder } from './cascading-rejection.recorder';
import { closeOfferInTransaction, type CloseResolution } from './offer-close';
import { RejectionWarningReader } from './rejection-warning.reader';

// Set only to a disposable, dedicated PostgreSQL database: the suite drops and
// recreates the dispatcher tables it needs.
const databaseUrl = process.env.CASCADING_REJECTION_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const MAX_REDISPATCH = 3;
const unspecified: RejectionReport = {
  reasonCode: 'UNSPECIFIED',
  reasonNote: null,
};

integration('cascading rejection ledger on PostgreSQL', () => {
  let database: DataSource;
  const recorder = new CascadingRejectionRecorder(MAX_REDISPATCH);

  beforeAll(async () => {
    database = new DataSource({
      type: 'postgres',
      url: databaseUrl,
      entities: [Manifest, ManifestStop, DispatcherOrder],
      migrations: [
        StopStatusEventOutbox1760000000000,
        DispatchOfferOutcomes1760000000005,
        DispatchRejectionWarnings1760000000006,
      ],
    });
    // Base tables come from entities; the ledger tables only from migrations.
    await database.initialize();
    // dropSchema keeps functions, so reset the whole schema for repeat runs.
    await database.query(
      'DROP SCHEMA public CASCADE; CREATE SCHEMA public; CREATE EXTENSION IF NOT EXISTS "uuid-ossp"',
    );
    await database.synchronize();
    await database.runMigrations();
  });

  afterAll(async () => {
    if (database?.isInitialized) await database.destroy();
  });

  async function order(): Promise<string> {
    const orderId = randomUUID();
    await database
      .getRepository(DispatcherOrder)
      .save({ orderId, merchantId: randomUUID() });
    return orderId;
  }

  async function offer(
    stops: { orderId: string; units: string[] | null }[],
    driverId: string | null = randomUUID(),
    offerAttempt = 1,
  ): Promise<string> {
    const manifest = await database.getRepository(Manifest).save({
      manifestCode: `TEST-${randomUUID()}`,
      driverId,
      vehicleId: randomUUID(),
      status: 'OFFERED',
      offerAttempt,
    });
    await database.getRepository(ManifestStop).save(
      stops.map((stop, index) => ({
        manifestId: manifest.id,
        orderId: stop.orderId,
        shipmentUnitIds: stop.units,
        sequenceOrder: index + 1,
        stopType: 'PICKUP',
        status: 'PENDING',
      })),
    );
    return manifest.id;
  }

  const close = (
    id: string,
    resolution: CloseResolution = 'DRIVER_REJECTED',
    hook?: (manager: EntityManager) => Promise<void>,
  ) =>
    database.transaction((manager) =>
      closeOfferInTransaction(manager, id, resolution, async (tx, manifest) => {
        await recorder.recordClose(tx, manifest, resolution, unspecified);
        if (hook) await hook(tx);
      }),
    );

  /** Mirrors the acceptance transaction: parent lock, status win, ledger. */
  const accept = (id: string) =>
    database.transaction(async (manager) => {
      const manifest = await manager.findOneOrFail(Manifest, {
        where: { id },
        relations: { stops: true },
      });
      await manager.query(
        `SELECT order_id FROM dispatcher_orders WHERE order_id = ANY($1::uuid[])
         ORDER BY order_id FOR UPDATE`,
        [[...new Set(manifest.stops.map((stop) => stop.orderId))].sort()],
      );
      const won = await manager.update(
        Manifest,
        { id, status: 'OFFERED' },
        { status: 'ASSIGNED' },
      );
      if (!won.affected) return;
      await recorder.recordAcceptance(manager, manifest);
    });

  type Row = {
    id: string;
    manifest_id: string;
    outcome: string;
    reason_code: string | null;
    scope_status: string;
    shipment_unit_ids: string[];
    threshold_outcome_ids: string[];
    event_type: string;
    payload: unknown;
  };
  const outcomes = (parentOrderId: string): Promise<Row[]> =>
    database.query(
      'SELECT * FROM dispatch_offer_outcomes WHERE parent_order_id = $1 ORDER BY seq',
      [parentOrderId],
    );
  const warnings = (parentOrderId: string): Promise<Row[]> =>
    database.query(
      'SELECT * FROM dispatch_rejection_warnings WHERE parent_order_id = $1 ORDER BY created_at',
      [parentOrderId],
    );
  const events = (warningIds: string[]): Promise<Row[]> =>
    database.query(
      `SELECT * FROM stop_status_event_outbox
        WHERE aggregate_type = 'RejectionWarning' AND aggregate_id = ANY($1::uuid[])`,
      [warningIds],
    );
  /** Ages an outcome; the ledger trigger is bypassed only for this fixture. */
  async function age(outcomeId: string, seconds: number): Promise<void> {
    await database.query(
      'ALTER TABLE dispatch_offer_outcomes DISABLE TRIGGER trg_dispatch_offer_outcomes_immutable',
    );
    try {
      await database.query(
        `UPDATE dispatch_offer_outcomes
            SET created_at = now() - make_interval(secs => $2) WHERE id = $1`,
        [outcomeId, seconds],
      );
    } finally {
      await database.query(
        'ALTER TABLE dispatch_offer_outcomes ENABLE TRIGGER trg_dispatch_offer_outcomes_immutable',
      );
    }
  }

  it('T1: two drivers rejecting the same scope create one warning and one valid event', async () => {
    const parent = await order();
    const units = [randomUUID()];
    await close(await offer([{ orderId: parent, units }]));
    const second = await offer([{ orderId: parent, units }], randomUUID(), 2);
    await close(second);

    const [warning, ...more] = await warnings(parent);
    expect(more).toHaveLength(0);
    const ledger = await outcomes(parent);
    expect(warning.threshold_outcome_ids).toEqual(ledger.map((row) => row.id));
    const [event] = await events([warning.id]);
    const payload = CascadingRejectionEventSchema.parse(event.payload);
    expect(payload).toMatchObject({
      warningId: warning.id,
      manifestId: second,
      parentOrderId: parent,
      rejectionCount: 2,
      distinctDriverCount: 2,
      offerAttempt: 2,
      maxRedispatchAttempts: MAX_REDISPATCH,
    });
    expect(event.event_type).toBe('dispatch.cascading_rejection.v1');
    expect(JSON.stringify(payload)).not.toContain('reasonNote');
  });

  it('T2: one driver twice or a repeated close never crosses the threshold', async () => {
    const parent = await order();
    const units = [randomUUID()];
    const driver = randomUUID();
    const first = await offer([{ orderId: parent, units }], driver);
    await expect(close(first)).resolves.not.toBeNull();
    await expect(close(first)).resolves.toBeNull();
    await close(await offer([{ orderId: parent, units }], driver, 2));
    await close(await offer([{ orderId: parent, units }], null, 3));
    expect(await outcomes(parent)).toHaveLength(3);
    expect(await warnings(parent)).toHaveLength(0);
  });

  it('T3: a timeout breaks the streak and is never recorded with a driver reason', async () => {
    const parent = await order();
    const units = [randomUUID()];
    await close(await offer([{ orderId: parent, units }]));
    await close(
      await offer([{ orderId: parent, units }], randomUUID(), 2),
      'OFFER_TIMEOUT',
    );
    await close(await offer([{ orderId: parent, units }], randomUUID(), 3));
    const ledger = await outcomes(parent);
    expect(ledger.map((row) => row.outcome)).toEqual([
      'DRIVER_REJECTED',
      'OFFER_TIMEOUT',
      'DRIVER_REJECTED',
    ]);
    expect(ledger[1].reason_code).toBeNull();
    expect(await warnings(parent)).toHaveLength(0);
  });

  it('T3: an acceptance starts a new streak that needs its own two drivers', async () => {
    const parent = await order();
    const units = [randomUUID()];
    await close(await offer([{ orderId: parent, units }]));
    await accept(await offer([{ orderId: parent, units }], randomUUID(), 2));
    await close(await offer([{ orderId: parent, units }], randomUUID(), 1));
    expect(await warnings(parent)).toHaveLength(0);
    await close(await offer([{ orderId: parent, units }], randomUUID(), 2));
    const [warning] = await warnings(parent);
    expect(warning.threshold_outcome_ids).toHaveLength(2);
  });

  it('T4: rejections outside 900 seconds do not combine; inside the window they do', async () => {
    const parent = await order();
    const units = [randomUUID()];
    await close(await offer([{ orderId: parent, units }]));
    await age((await outcomes(parent))[0].id, 901);
    await close(await offer([{ orderId: parent, units }], randomUUID(), 2));
    expect(await warnings(parent)).toHaveLength(0);

    const other = await order();
    await close(await offer([{ orderId: other, units: [randomUUID()] }]));
    const [old] = await outcomes(other);
    await age(old.id, 899);
    await close(
      await offer(
        [{ orderId: other, units: old.shipment_unit_ids }],
        randomUUID(),
        2,
      ),
    );
    expect(await warnings(other)).toHaveLength(1);
  });

  it('T4: unknown unit mappings and disjoint unit sets never combine', async () => {
    const parent = await order();
    await close(await offer([{ orderId: parent, units: null }]));
    await close(
      await offer([{ orderId: parent, units: null }], randomUUID(), 2),
    );
    const ledger = await outcomes(parent);
    expect(ledger.map((row) => row.scope_status)).toEqual([
      'UNIT_SCOPE_UNKNOWN',
      'UNIT_SCOPE_UNKNOWN',
    ]);
    await close(
      await offer(
        [{ orderId: parent, units: [randomUUID()] }],
        randomUUID(),
        3,
      ),
    );
    await close(
      await offer(
        [{ orderId: parent, units: [randomUUID()] }],
        randomUUID(),
        3,
      ),
    );
    expect(await warnings(parent)).toHaveLength(0);
  });

  it('T5: a batched manifest with repeated stops writes one outcome per parent', async () => {
    const [first, second] = [await order(), await order()];
    const units = [randomUUID(), randomUUID()];
    const stops = [
      { orderId: first, units: [units[0]] },
      { orderId: first, units: [units[1]] },
      { orderId: second, units: [randomUUID()] },
    ];
    await close(await offer(stops));
    await close(await offer(stops, randomUUID(), 2));
    const [ledger] = await outcomes(first);
    expect(ledger.shipment_unit_ids).toEqual([...units].sort());
    expect(await outcomes(first)).toHaveLength(2);
    expect(await outcomes(second)).toHaveLength(2);
    expect(await warnings(first)).toHaveLength(1);
    expect(await warnings(second)).toHaveLength(1);
  });

  it('T6: a third rejection in the same streak creates no second warning', async () => {
    const parent = await order();
    const units = [randomUUID()];
    for (const attempt of [1, 2, 3])
      await close(
        await offer([{ orderId: parent, units }], randomUUID(), attempt),
      );
    const found = await warnings(parent);
    expect(found).toHaveLength(1);
    expect(await events(found.map((row) => row.id))).toHaveLength(1);
  });

  it('T7: a threshold reached only on the final attempt emits no early warning', async () => {
    const parent = await order();
    const units = [randomUUID()];
    await close(
      await offer([{ orderId: parent, units }], randomUUID(), MAX_REDISPATCH),
    );
    await close(
      await offer(
        [{ orderId: parent, units }],
        randomUUID(),
        MAX_REDISPATCH + 1,
      ),
    );
    expect(await outcomes(parent)).toHaveLength(2);
    expect(await warnings(parent)).toHaveLength(0);
  });

  it('T8: a failure after the ledger write rolls the whole close back', async () => {
    const parent = await order();
    const id = await offer([{ orderId: parent, units: [randomUUID()] }]);
    await expect(
      close(id, 'DRIVER_REJECTED', () => Promise.reject(new Error('injected'))),
    ).rejects.toThrow('injected');
    const manifest = await database
      .getRepository(Manifest)
      .findOneOrFail({ where: { id }, relations: { stops: true } });
    expect(manifest.status).toBe('OFFERED');
    expect(manifest.stops.map((stop) => stop.status)).toEqual(['PENDING']);
    expect(await outcomes(parent)).toHaveLength(0);
  });

  it('T8: concurrent closes and a close/accept race commit one outcome', async () => {
    const parent = await order();
    const units = [randomUUID()];
    const id = await offer([{ orderId: parent, units }]);
    const results = await Promise.all([
      close(id),
      close(id),
      close(id, 'OFFER_TIMEOUT'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await outcomes(parent)).toHaveLength(1);

    const raced = await offer([{ orderId: parent, units }], randomUUID(), 2);
    await Promise.allSettled([close(raced), accept(raced)]);
    const rows = (await outcomes(parent)).filter(
      (row) => row.manifest_id === raced,
    );
    expect(rows).toHaveLength(1);
    const status = (
      await database.getRepository(Manifest).findOneByOrFail({ id: raced })
    ).status;
    expect(rows[0].outcome).toBe(
      status === 'ASSIGNED' ? 'ACCEPTED' : 'DRIVER_REJECTED',
    );
  });

  it('T8: RETRY_EXHAUSTED on the manifest leaves the recorded reason intact', async () => {
    const parent = await order();
    const id = await offer([{ orderId: parent, units: [randomUUID()] }]);
    await close(id);
    await database
      .getRepository(Manifest)
      .update({ id }, { offerResolution: 'RETRY_EXHAUSTED' });
    const [row] = await outcomes(parent);
    expect(row).toMatchObject({
      outcome: 'DRIVER_REJECTED',
      reason_code: 'UNSPECIFIED',
    });
  });

  describe('admin warning reader', () => {
    const reader = () => new RejectionWarningReader(database);
    const rejectWith = (id: string, report: RejectionReport) =>
      database.transaction((manager) =>
        closeOfferInTransaction(manager, id, 'DRIVER_REJECTED', (tx, m) =>
          recorder.recordClose(tx, m, 'DRIVER_REJECTED', report),
        ),
      );
    async function episode(units = [randomUUID()]) {
      const parent = await order();
      await rejectWith(await offer([{ orderId: parent, units }]), {
        reasonCode: 'INSUFFICIENT_ESCROW',
        reasonNote: null,
      });
      await rejectWith(
        await offer([{ orderId: parent, units }], randomUUID(), 2),
        {
          reasonCode: 'OTHER',
          reasonNote: '<b>hẻm</b>',
        },
      );
      return { parent, units };
    }
    const one = async (parentOrderId: string) => {
      const [view, ...rest] = await reader().list({ limit: 20, parentOrderId });
      expect(rest).toHaveLength(0);
      return view;
    };

    it('T13: an open episode is ACTIVE with stored snapshot and current counts', async () => {
      const { parent, units } = await episode();
      await close(await offer([{ orderId: parent, units }], randomUUID(), 3));
      const view = await one(parent);
      expect(view).toMatchObject({
        lifecycle: 'ACTIVE',
        lifecycleVerified: true,
        agentCaseId: null,
        diagnosticStatus: 'UNKNOWN',
        threshold: { rejectionCount: 2, distinctDriverCount: 2 },
        current: { rejectionCount: 3, distinctDriverCount: 3, timeoutCount: 0 },
      });
      expect(view.current.reportedReasons).toMatchObject({
        INSUFFICIENT_ESCROW: 1,
        OTHER: 1,
        UNSPECIFIED: 1,
      });
      expect(view.timeline.map((e) => e.reasonNote)).toContain('<b>hẻm</b>');
    });

    it('T13: acceptance resolves; a timeout only ends the counted episode', async () => {
      const resolved = await episode();
      await close(
        await offer(
          [{ orderId: resolved.parent, units: resolved.units }],
          randomUUID(),
          3,
        ),
        'OFFER_TIMEOUT',
      );
      let view = await one(resolved.parent);
      expect(view.lifecycle).toBe('ACTIVE');
      expect(view.current).toMatchObject({
        rejectionCount: 2,
        timeoutCount: 1,
      });
      expect(view.timeline.at(-1)?.outcome).toBe('OFFER_TIMEOUT');
      await accept(
        await offer(
          [{ orderId: resolved.parent, units: resolved.units }],
          randomUUID(),
          1,
        ),
      );
      view = await one(resolved.parent);
      expect(view.lifecycle).toBe('RESOLVED');
    });

    it('T13: cancellation, exhaustion, changed scope and expiry', async () => {
      const canceled = await episode();
      await database
        .getRepository(DispatcherOrder)
        .update({ orderId: canceled.parent }, { dispatchStatus: 'CANCELED' });
      expect((await one(canceled.parent)).lifecycle).toBe('RESOLVED');

      const exhausted = await episode();
      const last = await offer(
        [{ orderId: exhausted.parent, units: exhausted.units }],
        randomUUID(),
        4,
      );
      await close(last);
      await database
        .getRepository(Manifest)
        .update({ id: last }, { offerResolution: 'RETRY_EXHAUSTED' });
      expect((await one(exhausted.parent)).lifecycle).toBe('EXHAUSTED');

      const regrouped = await episode();
      await close(
        await offer(
          [{ orderId: regrouped.parent, units: [randomUUID()] }],
          randomUUID(),
          3,
        ),
      );
      expect((await one(regrouped.parent)).lifecycle).toBe('SUPERSEDED');

      const expired = await episode();
      const [start] = await outcomes(expired.parent);
      await age(start.id, 901);
      // The snapshot keeps the original start time; age the warning copy too.
      await database.query(
        'ALTER TABLE dispatch_rejection_warnings DISABLE TRIGGER trg_dispatch_rejection_warnings_immutable',
      );
      try {
        await database.query(
          `UPDATE dispatch_rejection_warnings SET threshold_snapshot = jsonb_set(threshold_snapshot,
             '{streakStartedAt}', to_jsonb(to_char((now() - interval '901 seconds') AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) WHERE parent_order_id = $1`,
          [expired.parent],
        );
      } finally {
        await database.query(
          'ALTER TABLE dispatch_rejection_warnings ENABLE TRIGGER trg_dispatch_rejection_warnings_immutable',
        );
      }
      expect((await one(expired.parent)).lifecycle).toBe('STALE');
    });

    it('T13: a missing order row makes the lifecycle unverified', async () => {
      const { parent } = await episode();
      await database.query(
        'DELETE FROM dispatcher_orders WHERE order_id = $1',
        [parent],
      );
      expect(await one(parent)).toMatchObject({
        lifecycle: 'ACTIVE',
        lifecycleVerified: false,
      });
    });

    it('T14: lists newest first within the limit with a fixed number of queries', async () => {
      await episode();
      await episode();
      const spy = jest.spyOn(database, 'query');
      try {
        const views = await reader().list({ limit: 2 });
        expect(views).toHaveLength(2);
        expect(Date.parse(views[0].createdAt)).toBeGreaterThanOrEqual(
          Date.parse(views[1].createdAt),
        );
        expect(spy).toHaveBeenCalledTimes(5);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
