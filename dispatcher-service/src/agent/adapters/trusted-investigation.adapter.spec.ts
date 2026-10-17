import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import {
  createAgentExecutionContext,
  type AgentExecutionContext,
} from '../contracts/agent-context';
import { createTrustedInvestigationAdapter } from './trusted-investigation.adapter';
import {
  InvestigationReadBundleSchema,
  type InvestigationReadBundle,
  type InvestigationSelection,
} from './investigation-read.contracts';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const time = (n: number) =>
  new Date(Date.UTC(2026, 9, 12) + n * 1000).toISOString();
const selection: InvestigationSelection = {
  caseRef: 'case_one',
  orderRef: 'order_one',
  candidateRef: 'candidate_one',
  manifestId: id(1),
  parentOrderId: id(2),
  shipmentUnitId: id(3),
  driverId: id(4),
  vehicleId: id(5),
  caseEvidenceRef: 'evidence_case',
  orderEvidenceRef: 'evidence_order',
  fleetEvidenceRef: 'evidence_fleet',
  caseToolCallId: id(6),
  orderToolCallId: id(7),
};
const context = () =>
  createAgentExecutionContext(
    {
      run: {
        schemaVersion: 1,
        policyVersion: '1',
        runId: id(10),
        caseId: id(11),
        generation: 0,
        trigger: 'REACTIVE',
        status: 'RUNNING',
        phase: 'INVESTIGATING',
        outcome: 'NONE',
        reasoningMode: 'DETERMINISTIC',
        infrastructureAttempts: 1,
        modelHttpAttempts: 0,
        toolExecutions: 0,
        leaseVersion: '1',
        leaseOwner: id(12),
        leaseToken: '1',
        createdAt: time(20),
        executionStartedAt: time(20),
        runDeadlineAt: time(110),
        heartbeatAt: time(20),
        leaseExpiresAt: time(140),
        nextAttemptAt: null,
        finishedAt: null,
        errorCode: null,
      },
      references: {
        caseRef: selection.caseRef,
        orderRefs: [selection.orderRef],
        candidateRefs: [selection.candidateRef],
        optionRefs: [],
        feasibleOptionRefs: [],
        evidenceRefs: [
          selection.caseEvidenceRef,
          selection.orderEvidenceRef,
          selection.fleetEvidenceRef,
        ],
      },
    },
    time(30),
  );
function fixture(): InvestigationReadBundle {
  const row = (n: number, data: unknown) => ({
    availability: 'AVAILABLE',
    readId: id(n),
    observedAt: time(29),
    sourceUpdatedAt: time(0),
    complete: true,
    data,
  });
  return InvestigationReadBundleSchema.parse({
    manifest: row(20, {
      id: id(1),
      status: 'REJECTED',
      serviceType: 'STANDARD',
      offerResolution: 'RETRY_EXHAUSTED',
      offerAttempt: 4,
      driverId: id(8),
      vehicleId: id(9),
      excludedDriverIds: [],
      excludedVehicleIds: [],
      stops: [
        {
          parentOrderId: id(2),
          shipmentUnitIds: [id(3)],
          stopType: 'PICKUP',
          status: 'CANCELED',
        },
      ],
    }),
    order: row(21, {
      id: id(2),
      status: 'CREATED',
      serviceType: 'STANDARD',
      paymentStatus: null,
      shipmentUnits: [
        {
          id: id(3),
          status: 'CREATED',
          pickupProgress: 'NOT_STARTED',
          driverId: null,
          updatedAt: time(0),
        },
      ],
    }),
    localOrder: row(22, {
      orderId: id(2),
      dispatchStatus: 'WAITING_FOR_DRIVER',
      handoffLat: null,
      handoffLng: null,
    }),
    reservations: row(23, { manifests: [], addons: [] }),
    driver: {
      ...row(24, {
        id: id(4),
        status: 'AVAILABLE',
        verifyStatus: 'APPROVED',
        accountLocked: false,
        currentVehicleId: id(5),
      }),
      sourceUpdatedAt: null,
    },
    vehicle: {
      ...row(25, { id: id(5), status: 'ACTIVE', currentDriverId: id(4) }),
      sourceUpdatedAt: null,
    },
    exhaustion: row(26, {
      eventId: id(27),
      eventVersion: 1,
      eventType: 'dispatch.redispatch_exhausted.v1',
      aggregateType: 'Manifest',
      manifestId: id(1),
      parentOrderIds: [id(2)],
      offerAttempt: 4,
      maxRedispatchAttempts: 3,
      finalCloseReason: 'DRIVER_REJECTED',
      occurredAt: time(0),
      correlationId: id(28),
      causationId: null,
    }),
  });
}
function data<K extends keyof InvestigationReadBundle>(
  bundle: InvestigationReadBundle,
  key: K,
) {
  const row = bundle[key];
  if (row.availability !== 'AVAILABLE') throw new Error('Invalid fixture');
  return row.data as Extract<
    InvestigationReadBundle[K],
    { availability: 'AVAILABLE' }
  >['data'];
}
const run = (bundle: unknown, input = selection, ctx = context()) =>
  createTrustedInvestigationAdapter(
    { read: () => Promise.resolve(bundle) },
    () => time(30),
  )(ctx, input);
const verdict = (
  output: Awaited<
    ReturnType<ReturnType<typeof createTrustedInvestigationAdapter>>
  >,
  code: string,
) => output.projection.checks.find((x) => x.code === code)?.result;

describe('trusted investigation adapter', () => {
  it('preserves missing exclusion arrays as UNKNOWN in a partial C1 case result', async () => {
    const b = fixture();
    data(b, 'manifest').excludedDriverIds = null;
    const output = await run(b);
    expect(verdict(output, 'SOURCE_TARGET_ALLOWED')).toBe('UNKNOWN');
    expect(output.caseResult.status).toBe('PARTIAL');
    expect(output.projection.eligibility).toBe('UNKNOWN');
  });
  it('derives handoff exclusion from private source coordinates without exporting them', async () => {
    const b = fixture();
    const row = data(b, 'localOrder');
    row.handoffLat = 10.123456;
    row.handoffLng = 106.123456;
    const output = await run(b);
    expect(verdict(output, 'SLICE_SCOPE')).toBe('FAIL');
    expect(JSON.stringify(output)).not.toContain('10.123456');
    expect(JSON.stringify(output)).not.toContain('106.123456');
  });
  it('rejects unit references attached to a different parent', async () => {
    const b = fixture();
    data(b, 'manifest').stops[0].parentOrderId = id(99);
    await expect(run(b)).rejects.toThrow('UNIT_PARENT_MISMATCH');
  });
  it('preserves UNKNOWN service type and cancellation state', async () => {
    const b = fixture();
    data(b, 'order').serviceType = 'UNKNOWN';
    data(b, 'localOrder').dispatchStatus = null;
    const output = await run(b);
    expect(verdict(output, 'SLICE_SCOPE')).toBe('UNKNOWN');
    expect(verdict(output, 'NOT_CANCELED')).toBe('UNKNOWN');
    expect(output.orderResult.status).toBe('ERROR');
  });
  it('fails closed when pending add-on snapshots are incomplete', async () => {
    const b = fixture();
    data(b, 'reservations').addons.push({
      id: id(50),
      status: 'PENDING',
      newOrderIds: [id(51)],
      newOrderSnapshots: [],
    });
    expect(verdict(await run(b), 'RESERVATION_CLEAR')).toBe('UNKNOWN');
  });
  it('ignores reservations for other units of the same parent', async () => {
    const b = fixture();
    data(b, 'reservations').addons.push({
      id: id(50),
      status: 'PENDING',
      newOrderIds: [id(51)],
      newOrderSnapshots: [
        { orderId: id(51), parentOrderId: id(2), shipmentUnitId: id(51) },
      ],
    });
    expect(verdict(await run(b), 'RESERVATION_CLEAR')).toBe('PASS');
  });
  it('rejects conflicting retained-event parent scope', async () => {
    const b = fixture();
    data(b, 'exhaustion').parentOrderIds = [id(99)];
    await expect(run(b)).rejects.toThrow('CONFLICTING_EXHAUSTION_EVIDENCE');
  });
  it('rejects future unit timestamps', async () => {
    const b = fixture();
    data(b, 'order').shipmentUnits[0].updatedAt = time(31);
    await expect(run(b)).rejects.toThrow('INVALID_UNIT_CLOCK');
  });
  it('rejects duplicate units and duplicate reservation objects', async () => {
    const b = fixture();
    const unit = data(b, 'order').shipmentUnits[0];
    data(b, 'order').shipmentUnits.push({ ...unit });
    await expect(run(b)).rejects.toThrow('DUPLICATE_UNIT_EVIDENCE');
    const c = fixture();
    data(c, 'reservations').addons.push(
      ...[1, 2].map(() => ({
        id: id(50),
        status: 'EXPIRED',
        newOrderIds: [],
        newOrderSnapshots: [],
      })),
    );
    await expect(run(c)).rejects.toThrow('DUPLICATE_RESERVATION_EVIDENCE');
  });
  it('rejects clock rollback after collection', async () => {
    const clock = jest
      .fn()
      .mockReturnValueOnce(time(30))
      .mockReturnValueOnce(time(29));
    await expect(
      createTrustedInvestigationAdapter(
        { read: () => Promise.resolve(fixture()) },
        clock,
      )(context(), selection),
    ).rejects.toThrow('CLOCK_ROLLBACK');
  });
  it('rechecks execution authority after collection', async () => {
    const clock = jest
      .fn()
      .mockReturnValueOnce(time(30))
      .mockReturnValueOnce(time(111));
    await expect(
      createTrustedInvestigationAdapter(
        { read: () => Promise.resolve(fixture()) },
        clock,
      )(context(), selection),
    ).rejects.toThrow('RUN_DEADLINE_EXCEEDED');
  });
  it('derives normalized investigation from complete synthetic raw reads', async () => {
    const output = await run(fixture());
    expect(output.projection.eligibility).toBe('YES');
    expect(output.snapshot.source.maxRedispatchAttempts).toBe(3);
    expect(output.caseResult.status).toBe('OK');
    expect(output.orderResult.status).toBe('OK');
    expect(
      output.projection.receipts.find((x) => x.source === 'driver')
        ?.sourceUpdatedAt,
    ).toBeNull();
    expect(output.projection.observedAt).toBe(time(30));
    expect(output.projection.receipts[0].observedAt).toBe(time(29));
    expect(output.projection.executionAuthority).toBe(false);
  });
  it('preserves unknown historical limit without deriving from attempt', async () => {
    const b = fixture();
    b.exhaustion = {
      availability: 'UNKNOWN',
      readId: id(26),
      observedAt: time(29),
      sourceUpdatedAt: null,
      complete: false,
      data: null,
    };
    const output = await run(b);
    expect(output.snapshot.source.maxRedispatchAttempts).toBeNull();
    expect(verdict(output, 'SOURCE_EXHAUSTED')).toBe('UNKNOWN');
    expect(output.caseResult.status).toBe('ERROR');
  });
  it.each([
    'manifest',
    'order',
    'localOrder',
    'reservations',
    'driver',
    'vehicle',
    'exhaustion',
  ] as const)('fails closed on unavailable %s', async (key) => {
    const b = fixture();
    b[key] = {
      availability: 'UNAVAILABLE',
      readId: b[key].readId,
      observedAt: time(29),
      sourceUpdatedAt: null,
      complete: false,
      data: null,
    };
    expect((await run(b)).projection.eligibility).toBe('UNKNOWN');
  });
  it.each([
    'manifest',
    'order',
    'localOrder',
    'reservations',
    'driver',
    'vehicle',
    'exhaustion',
  ] as const)('fails closed on incomplete %s', async (key) => {
    const b = fixture();
    b[key].complete = false;
    expect((await run(b)).projection.eligibility).toBe('UNKNOWN');
  });
  it('does not reinterpret UNKNOWN pickup', async () => {
    const b = fixture();
    const o = data(b, 'order');
    if (!('shipmentUnits' in o)) throw new Error('Fixture');
    o.shipmentUnits[0].pickupProgress = 'UNKNOWN';
    expect(verdict(await run(b), 'NOT_PICKED_UP')).toBe('UNKNOWN');
  });
  it.each(['driverId', 'vehicleId'] as const)(
    'enforces final source %s with empty exclusions',
    async (field) => {
      const b = fixture();
      const m = data(b, 'manifest');
      if (!('excludedDriverIds' in m)) throw new Error('Fixture');
      m[field] = selection[field];
      const output = await run(b);
      expect(verdict(output, 'SOURCE_TARGET_ALLOWED')).toBe('FAIL');
      expect(output.projection.eligibility).toBe('NO');
    },
  );
  it.each(['driver', 'vehicle'] as const)(
    'checks %s pairing direction',
    async (key) => {
      const b = fixture();
      const value = data(b, key);
      if ('currentVehicleId' in value) value.currentVehicleId = id(99);
      if ('currentDriverId' in value) value.currentDriverId = id(99);
      expect(verdict(await run(b), 'PAIRING_VALID')).toBe('FAIL');
    },
  );
  it.each(['PAYMENT_PENDING', 'CANCELED'] as const)(
    'proves %s ineligibility',
    async (status) => {
      const b = fixture();
      const o = data(b, 'order');
      o.status = status;
      expect((await run(b)).projection.eligibility).toBe('NO');
    },
  );
  it('preserves proven failure alongside missing retry evidence', async () => {
    const b = fixture();
    b.exhaustion.complete = false;
    data(b, 'order').status = 'PAYMENT_PENDING';
    const output = await run(b);
    expect(output.projection.eligibility).toBe('NO');
    expect(verdict(output, 'SOURCE_EXHAUSTED')).toBe('UNKNOWN');
    expect(verdict(output, 'PAYMENT_CLEAR')).toBe('FAIL');
  });
  it('fails closed on exactly 120 second observation age', async () => {
    const b = fixture();
    b.reservations.observedAt = time(-90);
    b.reservations.sourceUpdatedAt = time(-100);
    expect(verdict(await run(b), 'RESERVATION_CLEAR')).toBe('UNKNOWN');
  });
  it('does not treat unchanged old source timestamps as stale reads', async () => {
    const b = fixture();
    b.manifest.sourceUpdatedAt = time(-100000);
    expect(verdict(await run(b), 'SOURCE_EXHAUSTED')).toBe('PASS');
  });
  it.each(['active', 'legacy', 'addon'])(
    'detects %s reservation',
    async (kind) => {
      const b = fixture();
      const r = data(b, 'reservations');
      if (!('manifests' in r)) throw new Error('Fixture');
      if (kind === 'addon')
        r.addons.push({
          id: id(50),
          status: 'PENDING',
          newOrderIds: [id(3)],
          newOrderSnapshots: [
            { orderId: id(3), parentOrderId: id(2), shipmentUnitId: id(3) },
          ],
        });
      else
        r.manifests.push({
          id: id(50),
          status: 'OFFERED',
          driverId: id(60),
          vehicleId: id(61),
          stops: [
            {
              parentOrderId: id(2),
              shipmentUnitIds: kind === 'legacy' ? [] : [id(3)],
              stopType: 'PICKUP',
              status: 'PENDING',
            },
          ],
        });
      expect(verdict(await run(b), 'RESERVATION_CLEAR')).toBe('FAIL');
    },
  );
  it('rejects parent read identity mismatch', async () => {
    const b = fixture();
    const o = data(b, 'order');
    if ('id' in o) o.id = id(99);
    await expect(run(b)).rejects.toThrow('READ_IDENTITY_MISMATCH');
  });
  it('renders missing unit membership ineligible', async () => {
    const b = fixture();
    const o = data(b, 'order');
    if ('shipmentUnits' in o) o.shipmentUnits = [];
    expect(verdict(await run(b), 'SLICE_SCOPE')).toBe('FAIL');
  });
  it('rejects duplicate and conflicting evidence', async () => {
    const b = fixture();
    b.driver.readId = b.vehicle.readId;
    await expect(run(b)).rejects.toThrow('DUPLICATE_READ_EVIDENCE');
    const c = fixture();
    const e = data(c, 'exhaustion');
    if ('offerAttempt' in e) e.offerAttempt = 5;
    await expect(run(c)).rejects.toThrow('CONFLICTING_EXHAUSTION_EVIDENCE');
  });
  it('rejects future dependency timestamps', async () => {
    const b = fixture();
    b.order.sourceUpdatedAt = time(31);
    await expect(run(b)).rejects.toThrow('INVALID_SOURCE_CLOCK');
  });
  it('rejects parsed/copied context and cross-scope references before reading', async () => {
    const read = jest.fn(() => Promise.resolve(fixture()));
    const adapter = createTrustedInvestigationAdapter({ read }, () => time(30));
    await expect(
      adapter(
        JSON.parse(JSON.stringify(context())) as AgentExecutionContext,
        selection,
      ),
    ).rejects.toThrow('UNTRUSTED_EXECUTION_CONTEXT');
    await expect(
      adapter(context(), { ...selection, orderRef: 'order_other' }),
    ).rejects.toThrow('INVESTIGATION_SCOPE_MISMATCH');
    expect(read).not.toHaveBeenCalled();
  });
  it('propagates port failure without creating empty success', async () => {
    await expect(
      createTrustedInvestigationAdapter(
        { read: () => Promise.reject(new Error('READ_FAILED')) },
        () => time(30),
      )(context(), selection),
    ).rejects.toThrow('READ_FAILED');
  });
  it('exports only sanitized aliases and metadata in projection', async () => {
    const json = JSON.stringify((await run(fixture())).projection);
    expect(json).not.toContain('00000000-');
    for (const field of [
      'address',
      'phone',
      'plateNumber',
      'password',
      'latitude',
      'longitude',
    ])
      expect(json).not.toContain(field);
  });
  it('rejects raw PII instead of copying it into output', async () => {
    const b = fixture();
    const o = data(b, 'order');
    await expect(
      run({
        ...b,
        order: { ...b.order, data: { ...o, contact: { phone: 'private' } } },
      }),
    ).rejects.toThrow();
  });
  it('has a transitive import boundary without infrastructure or executable module initialization', () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      for (const statement of source.statements) {
        if (
          !ts.isImportDeclaration(statement) ||
          !ts.isStringLiteral(statement.moduleSpecifier)
        )
          continue;
        const name = statement.moduleSpecifier.text;
        if (name.startsWith('.')) visit(resolve(file, '..', `${name}.ts`));
        else expect(['zod', 'node:crypto']).toContain(name);
      }
    };
    visit(resolve(__dirname, 'trusted-investigation.adapter.ts'));
    expect(
      [...seen].every((file) => file.includes(`${resolve(__dirname, '..')}`)),
    ).toBe(true);
  });
});
