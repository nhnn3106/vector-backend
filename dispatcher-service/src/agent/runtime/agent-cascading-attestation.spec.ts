import { AgentProducerEventReader } from './agent-producer-event.reader';

const warningId = '11111111-1111-4111-8111-111111111111';
const manifestId = '22222222-2222-4222-8222-222222222222';
const orderId = '33333333-3333-4333-8333-333333333333';
const unitId = '44444444-4444-4444-8444-444444444444';
const outA = '55555555-5555-4555-8555-555555555555';
const outB = '66666666-6666-4666-8666-666666666666';
const outC = '77777777-7777-4777-8777-777777777777';
const driverA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const driverB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const fp = 'a'.repeat(64);
const event = {
  eventId: '88888888-8888-4888-8888-888888888888',
  eventVersion: 1 as const,
  eventType: 'dispatch.cascading_rejection.v1' as const,
  aggregateType: 'RejectionWarning' as const,
  warningId,
  manifestId,
  parentOrderId: orderId,
  shipmentUnitIds: [unitId],
  scopeFingerprint: fp,
  streakStartOutcomeId: outA,
  thresholdOutcomeIds: [outA, outB],
  rejectionCount: 2,
  distinctDriverCount: 2,
  windowSeconds: 900 as const,
  offerAttempt: 2,
  maxRedispatchAttempts: 3,
  occurredAt: '2026-10-25T00:00:00.000Z',
  correlationId: '88888888-8888-4888-8888-888888888888',
  causationId: null,
};
const warningRow = () => ({
  id: warningId,
  source_manifest_id: manifestId,
  parent_order_id: orderId,
  shipment_unit_ids: [unitId],
  scope_fingerprint: fp,
  streak_start_outcome_id: outA,
  threshold_outcome_ids: [outA, outB],
  threshold_snapshot: {
    rejectionCount: 2,
    distinctDriverCount: 2,
    windowSeconds: 900,
    offerAttempt: 2,
    maxRedispatchAttempts: 3,
    streakStartedAt: '2026-10-25T00:00:00.000Z',
  },
  created_at: new Date('2026-10-25T00:00:00.000Z'),
  db_now: new Date('2026-10-25T00:01:00.000Z'),
});
type Outcome = {
  id: string;
  seq: string;
  parent_order_id: string;
  scope_fingerprint: string | null;
  driver_id: string | null;
  outcome: 'DRIVER_REJECTED' | 'OFFER_TIMEOUT' | 'ACCEPTED';
  reason_code: string | null;
};
const outcome = (
  id: string,
  seq: number,
  driver: string | null,
  extra: Partial<Outcome> = {},
): Outcome => ({
  id,
  seq: String(seq),
  parent_order_id: orderId,
  scope_fingerprint: fp,
  driver_id: driver,
  outcome: 'DRIVER_REJECTED',
  reason_code: 'UNSPECIFIED',
  ...extra,
});

function source(
  overrides: {
    payload?: unknown[];
    warning?: unknown[];
    thresholdOutcomes?: Outcome[];
    episode?: Outcome[];
    facts?: Record<string, unknown>;
  } = {},
) {
  const calls: string[] = [];
  const read = jest.fn((sql: string) => {
    calls.push(sql);
    if (sql.includes('stop_status_event_outbox'))
      return Promise.resolve(overrides.payload ?? [{ payload: event }]);
    if (sql.includes('AS dispatch_status'))
      return Promise.resolve([
        {
          dispatch_status: 'PENDING',
          exhausted: false,
          newer_warning: false,
          db_now: new Date('2026-10-25T00:01:00.000Z'),
          ...overrides.facts,
        },
      ]);
    if (sql.includes('FROM public.dispatch_rejection_warnings w WHERE w.id'))
      return Promise.resolve(overrides.warning ?? [warningRow()]);
    if (sql.includes('id = ANY'))
      return Promise.resolve(
        overrides.thresholdOutcomes ?? [
          outcome(outA, 1, driverA),
          outcome(outB, 2, driverB),
        ],
      );
    if (sql.includes('parent_order_id=$1 AND seq >='))
      return Promise.resolve(
        overrides.episode ?? [
          outcome(outA, 1, driverA),
          outcome(outB, 2, driverB),
        ],
      );
    return Promise.reject(new Error(`unexpected ${sql}`));
  });
  return { reader: new AgentProducerEventReader(read), calls };
}

describe('cascading producer attestation (spec T11)', () => {
  it('accepts an event that matches outbox, warning and ledger', async () => {
    const { reader, calls } = source();
    await expect(reader.attestCascadingEvent(event)).resolves.toBeUndefined();
    expect(calls[0]).toContain("aggregate_type='RejectionWarning'");
    expect(calls.join('\n')).not.toContain('reason_note');
  });

  it('rejects a forged payload that differs from the retained outbox event', async () => {
    const { reader } = source();
    await expect(
      reader.attestCascadingEvent({ ...event, offerAttempt: 1 }),
    ).rejects.toThrow('AGENT_PRODUCER_EVENT_MISMATCH');
  });

  it.each([
    ['absent', []],
    ['ambiguous', [{ payload: event }, { payload: event }]],
  ])('fails closed for an %s outbox row', async (_, payload) => {
    await expect(
      source({ payload }).reader.attestCascadingEvent(event),
    ).rejects.toThrow();
  });

  it.each([
    ['missing warning', { warning: [] }],
    [
      'different manifest',
      {
        warning: [
          {
            ...warningRow(),
            source_manifest_id: '99999999-9999-4999-8999-999999999999',
          },
        ],
      },
    ],
    [
      'different threshold snapshot',
      {
        warning: [
          {
            ...warningRow(),
            threshold_snapshot: {
              ...warningRow().threshold_snapshot,
              distinctDriverCount: 3,
            },
          },
        ],
      },
    ],
    ['missing outcome', { thresholdOutcomes: [outcome(outA, 1, driverA)] }],
    [
      'wrong fingerprint',
      {
        thresholdOutcomes: [
          outcome(outA, 1, driverA),
          outcome(outB, 2, driverB, { scope_fingerprint: 'b'.repeat(64) }),
        ],
      },
    ],
    [
      'a timeout instead of a rejection',
      {
        thresholdOutcomes: [
          outcome(outA, 1, driverA),
          outcome(outB, 2, driverB, {
            outcome: 'OFFER_TIMEOUT',
            reason_code: null,
          }),
        ],
      },
    ],
    [
      'a single driver',
      {
        thresholdOutcomes: [
          outcome(outA, 1, driverA),
          outcome(outB, 2, driverA),
        ],
      },
    ],
    [
      'out-of-order sequence',
      {
        thresholdOutcomes: [
          outcome(outB, 1, driverB),
          outcome(outA, 2, driverA),
        ],
      },
    ],
  ])('rejects %s', async (_, overrides) => {
    await expect(
      source(
        overrides as Parameters<typeof source>[0],
      ).reader.attestCascadingEvent(event),
    ).rejects.toThrow('AGENT_PRODUCER_EVENT_MISMATCH');
  });
});

describe('cascading evidence re-read (spec T13 agent side, T15)', () => {
  it('returns the current streak, codes only and an ACTIVE lifecycle', async () => {
    const { reader } = source({
      episode: [
        outcome(outA, 1, driverA, { reason_code: 'INSUFFICIENT_ESCROW' }),
        outcome(outB, 2, driverB, { reason_code: 'INSUFFICIENT_ESCROW' }),
        outcome(outC, 3, null, { outcome: 'OFFER_TIMEOUT', reason_code: null }),
      ],
    });
    const evidence = await reader.cascadingEvidence(warningId);
    expect(evidence.rejections.map((r) => r.reasonCode)).toEqual([
      'INSUFFICIENT_ESCROW',
      'INSUFFICIENT_ESCROW',
    ]);
    expect(evidence.timeoutCount).toBe(1);
    expect(evidence.lifecycle.lifecycle).toBe('ACTIVE');
  });

  it.each([
    [
      'RESOLVED by a later acceptance',
      {
        episode: [
          outcome(outA, 1, driverA),
          outcome(outB, 2, driverB),
          outcome(outC, 3, driverA, { outcome: 'ACCEPTED', reason_code: null }),
        ],
      },
      'RESOLVED',
    ],
    [
      'RESOLVED by cancellation',
      { facts: { dispatch_status: 'CANCELED' } },
      'RESOLVED',
    ],
    ['EXHAUSTED', { facts: { exhausted: true } }, 'EXHAUSTED'],
    ['SUPERSEDED', { facts: { newer_warning: true } }, 'SUPERSEDED'],
    [
      'STALE',
      { facts: { db_now: new Date('2026-10-25T00:15:00.001Z') } },
      'STALE',
    ],
    [
      'unverified without an order row',
      { facts: { dispatch_status: null } },
      null,
    ],
  ])('projects %s', async (_, overrides, expected) => {
    const evidence = await source(
      overrides as Parameters<typeof source>[0],
    ).reader.cascadingEvidence(warningId);
    expect(evidence.lifecycle.lifecycle).toBe(expected);
  });

  it('refuses to claim complete history beyond 100 outcomes', async () => {
    const drivers = [driverA, driverB];
    const many = Array.from({ length: 101 }, (_, i) =>
      outcome(
        i === 0
          ? outA
          : i === 1
            ? outB
            : `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`,
        i + 1,
        drivers[i % 2],
      ),
    );
    await expect(
      source({ episode: many }).reader.cascadingEvidence(warningId),
    ).rejects.toThrow('REJECTION_HISTORY_INCOMPLETE');
  });
});
