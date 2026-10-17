import { parseAgentConfig } from '../agent-config';
import { AgentModelAttempt } from '../entities/agent-budget.entity';
import {
  agentBudgetDayFromConfig,
  agentBudgetDayToSnapshot,
  agentBudgetReservationFromSnapshot,
  agentBudgetReservationToSnapshot,
  agentModelAttemptFromSnapshot,
  agentModelAttemptToSnapshot,
  validateAgentAttemptReservationBinding,
  validateAgentModelAttemptTransition,
  validateAgentBudgetDayTransition,
  validateAgentBudgetReservationTransition,
} from './agent-budget.mapper';

const id = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';
const anotherId = '33333333-3333-4333-8333-333333333333';
const day = '2026-10-10';
const time = `${day}T00:00:00.000Z`;
const finish = `${day}T00:00:01.000Z`;
const expiry = (days: number) =>
  new Date(Date.parse(time) + days * 86400000).toISOString();
const token = '9223372036854775807';
function grant() {
  return {
    id,
    runId,
    budgetDay: day,
    pool: 'PROACTIVE',
    reservationRequestId: anotherId,
    leaseVersion: token,
    grantedCalls: 2,
    consumedCalls: 0,
    releasedCalls: 0,
    createdAt: time,
    closedAt: null,
    historyExpiresAt: expiry(90),
  };
}
function attempt() {
  return {
    id: anotherId,
    runId,
    reservationId: id,
    pool: 'PROACTIVE',
    budgetDay: day,
    leaseVersion: token,
    leaseOwner: anotherId,
    workerFenceVersion: token,
    attemptNo: 1,
    modelId: 'nvidia/nemotron-3-super-120b-a12b:free',
    providerId: 'nvidia',
    requestFingerprint: 'a'.repeat(64),
    status: 'ADMITTED',
    admittedAt: time,
    finishedAt: null,
    errorCode: null,
    httpStatus: null,
    latencyMs: null,
    actualModelId: null,
    actualProviderId: null,
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    costUsd: null,
    inputProjection: {
      schemaVersion: 1,
      caseRef: 'case_one',
      projections: [],
      options: [],
    },
    projectionExpiresAt: expiry(30),
    projectionPurgedAt: null,
    historyExpiresAt: expiry(90),
  };
}
function completed() {
  return {
    ...attempt(),
    status: 'COMPLETED',
    finishedAt: finish,
    httpStatus: 200,
    latencyMs: 1000,
    actualModelId: 'nvidia/nemotron-3-super-120b-a12b:free',
    actualProviderId: 'nvidia',
    inputTokens: 10,
    outputTokens: 20,
    totalTokens: 30,
    costUsd: '0.000000000000',
  };
}
describe('AgentBudget pure mappings', () => {
  it('rejects changing already-valid immutable daily snapshots', () => {
    const original = agentBudgetDayFromConfig(day, time, parseAgentConfig({}));
    for (const patch of [
      { proactiveLimit: 19 },
      { reactiveLimit: 9 },
      { createdAt: new Date(finish) },
    ])
      expect(() =>
        validateAgentBudgetDayTransition(
          original,
          Object.assign(
            agentBudgetDayFromConfig(day, time, parseAgentConfig({})),
            patch,
          ),
        ),
      ).toThrow('BUDGET_DAY_IDENTITY_CHANGED');
  });
  it('permits reserved-to-consumed movement but forbids consumed counter resets', () => {
    const before = Object.assign(
      agentBudgetDayFromConfig(day, time, parseAgentConfig({})),
      { proactiveReserved: 2 },
    );
    const after = Object.assign(
      agentBudgetDayFromConfig(day, time, parseAgentConfig({})),
      { proactiveReserved: 1, proactiveConsumed: 1 },
    );
    expect(() => validateAgentBudgetDayTransition(before, after)).not.toThrow();
    expect(() => validateAgentBudgetDayTransition(after, before)).toThrow(
      'BUDGET_DAY_CONSUMPTION_RESET',
    );
  });
  it.each([
    { pool: 'REACTIVE' },
    { runId: anotherId },
    { leaseVersion: '1' },
    { grantedCalls: 1 },
    { reservationRequestId: id },
  ])('rejects valid but altered reservation identity %j', (patch) => {
    expect(() =>
      validateAgentBudgetReservationTransition(
        agentBudgetReservationFromSnapshot(grant()),
        agentBudgetReservationFromSnapshot({ ...grant(), ...patch }),
      ),
    ).toThrow('BUDGET_RESERVATION_IDENTITY_CHANGED');
  });
  it('forbids consumption/release resets and closed-marker changes', () => {
    for (const patch of [{ consumedCalls: 1 }, { releasedCalls: 1 }])
      expect(() =>
        validateAgentBudgetReservationTransition(
          agentBudgetReservationFromSnapshot({ ...grant(), ...patch }),
          agentBudgetReservationFromSnapshot(grant()),
        ),
      ).toThrow('BUDGET_RESERVATION_COUNTER_RESET');
    const closed = { ...grant(), consumedCalls: 2, closedAt: finish };
    expect(() =>
      validateAgentBudgetReservationTransition(
        agentBudgetReservationFromSnapshot(closed),
        agentBudgetReservationFromSnapshot({
          ...closed,
          closedAt: '2026-10-10T00:00:02Z',
        }),
      ),
    ).toThrow('BUDGET_RESERVATION_CLOSED_CHANGED');
  });
  it('snapshots initial day limits without coupling to later configuration', () => {
    const row = agentBudgetDayFromConfig(day, time, parseAgentConfig({}));
    parseAgentConfig({
      AGENT_DAILY_QUOTA: '10',
      AGENT_PROACTIVE_QUOTA: '6',
      AGENT_REACTIVE_QUOTA: '4',
    });
    expect(agentBudgetDayToSnapshot(row)).toMatchObject({
      day,
      globalLimit: 30,
      proactiveLimit: 20,
      reactiveLimit: 10,
    });
    expect(row.historyExpiresAt.toISOString()).toBe(expiry(91));
  });
  it('accepts exhausted quotas, lowered initial quotas and zero quotas', () => {
    const row = agentBudgetDayFromConfig(day, time, parseAgentConfig({}));
    expect(() =>
      agentBudgetDayToSnapshot(
        Object.assign(row, {
          proactiveReserved: 10,
          proactiveConsumed: 10,
          reactiveReserved: 5,
          reactiveConsumed: 5,
        }),
      ),
    ).not.toThrow();
    expect(
      agentBudgetDayFromConfig(
        day,
        time,
        parseAgentConfig({
          AGENT_DAILY_QUOTA: '0',
          AGENT_PROACTIVE_QUOTA: '0',
          AGENT_REACTIVE_QUOTA: '0',
        }),
      ).globalLimit,
    ).toBe(0);
  });
  it.each([
    { proactiveReserved: -1 },
    { proactiveConsumed: 21 },
    { proactiveReserved: 11, proactiveConsumed: 10 },
    { reactiveReserved: 6, reactiveConsumed: 5 },
    { globalLimit: 29 },
    { globalLimit: 31 },
    { proactiveLimit: 21 },
    { reactiveLimit: 11 },
    { reactiveConsumed: 0.5 },
  ])('rejects invalid daily counter/limit snapshot %j', (patch) => {
    expect(() =>
      agentBudgetDayToSnapshot(
        Object.assign(
          agentBudgetDayFromConfig(day, time, parseAgentConfig({})),
          patch,
        ),
      ),
    ).toThrow();
  });
  it.each(['2026-02-30', '2026-10-10T00:00:00Z', '2026-1-1'])(
    'rejects non-date or invalid UTC date %s',
    (value) => {
      expect(() =>
        agentBudgetDayFromConfig(value, time, parseAgentConfig({})),
      ).toThrow();
    },
  );
  it('rejects Date objects, mismatched creation day, offsets and precision loss', () => {
    expect(() =>
      agentBudgetDayToSnapshot(
        Object.assign(
          agentBudgetDayFromConfig(day, time, parseAgentConfig({})),
          { day: new Date(time) },
        ),
      ),
    ).toThrow();
    expect(() =>
      agentBudgetDayFromConfig('2026-10-11', time, parseAgentConfig({})),
    ).toThrow();
    expect(() =>
      agentBudgetDayFromConfig(
        day,
        '2026-10-10T00:00:00+00:00',
        parseAgentConfig({}),
      ),
    ).toThrow();
    expect(() =>
      agentBudgetDayFromConfig(
        day,
        '2026-10-10T00:00:00.0001Z',
        parseAgentConfig({}),
      ),
    ).toThrow('BUDGET_TIMESTAMP_PRECISION');
  });
  it('handles leap-year UTC date and UTC end-of-day retention', () => {
    const row = agentBudgetDayFromConfig(
      '2024-02-29',
      '2024-02-29T23:59:59.999Z',
      parseAgentConfig({}),
    );
    expect(row.day).toBe('2024-02-29');
    expect(row.historyExpiresAt.getTime()).toBe(
      Date.parse('2024-03-01T00:00:00Z') + 90 * 86400000,
    );
  });
  it('round-trips reservation accounting and max bigint token', () => {
    const row = agentBudgetReservationFromSnapshot(grant());
    expect(agentBudgetReservationToSnapshot(row)).toEqual(grant());
    expect(row.leaseVersion).toBe(token);
    expect(() => JSON.stringify(row)).not.toThrow();
    for (const counts of [
      { consumedCalls: 2, releasedCalls: 0 },
      { consumedCalls: 1, releasedCalls: 1 },
      { consumedCalls: 0, releasedCalls: 2 },
    ])
      expect(() =>
        agentBudgetReservationFromSnapshot({
          ...grant(),
          ...counts,
          closedAt: finish,
        }),
      ).not.toThrow();
  });
  it.each([
    { grantedCalls: 0 },
    { grantedCalls: 3 },
    { consumedCalls: -1 },
    { consumedCalls: 2, releasedCalls: 1 },
    { pool: 'SMOKE' },
    { closedAt: finish },
    { consumedCalls: 2 },
    { leaseVersion: 1 },
    { leaseVersion: '0' },
    { leaseVersion: '9223372036854775808' },
    { historyExpiresAt: finish },
  ])('rejects reservation invariant violation %j', (patch) => {
    expect(() =>
      agentBudgetReservationFromSnapshot({ ...grant(), ...patch }),
    ).toThrow();
  });
  it('records admission without HTTP result or refund metadata', () => {
    const row = agentModelAttemptFromSnapshot(attempt());
    expect(agentModelAttemptToSnapshot(row)).toEqual(attempt());
    expect(row).not.toHaveProperty('inputProjection');
    expect(row).not.toHaveProperty('refunded');
    expect(() => JSON.stringify(row)).not.toThrow();
  });
  it.each([
    'COMPLETED',
    'TIMED_OUT',
    'PROVIDER_ERROR',
    'OUTCOME_UNKNOWN',
  ] as const)(
    'round-trips terminal attempt %s with unchanged consumed identity',
    (status) => {
      const snapshot =
        status === 'COMPLETED'
          ? completed()
          : {
              ...attempt(),
              status,
              finishedAt: finish,
              errorCode:
                status === 'TIMED_OUT'
                  ? 'MODEL_TIMEOUT'
                  : status === 'OUTCOME_UNKNOWN'
                    ? 'OUTCOME_UNKNOWN'
                    : 'HTTP_429',
              httpStatus: status === 'PROVIDER_ERROR' ? 429 : null,
            };
      const row = agentModelAttemptFromSnapshot(snapshot);
      expect(agentModelAttemptToSnapshot(row)).toEqual(snapshot);
      expect(() =>
        validateAgentModelAttemptTransition(
          agentModelAttemptFromSnapshot(attempt()),
          row,
        ),
      ).not.toThrow();
    },
  );
  it.each([
    { attemptNo: 0 },
    { attemptNo: 5 },
    { status: 'RETRY' },
    { status: 'COMPLETED' },
    { finishedAt: finish },
    { httpStatus: 429 },
    { errorCode: 'ERROR' },
    { pool: 'SMOKE' },
    { leaseVersion: 1 },
    { workerFenceVersion: '9223372036854775808' },
    { modelId: 'paid/model' },
    { providerId: 'novita/bf16' },
    { budgetDay: '2026-10-11' },
    { projectionExpiresAt: finish },
    { historyExpiresAt: finish },
  ])('rejects invalid attempt %j', (patch) => {
    expect(() =>
      agentModelAttemptFromSnapshot({ ...attempt(), ...patch }),
    ).toThrow();
  });
  it.each([
    { inputTokens: null },
    { totalTokens: 31 },
    { inputTokens: -1 },
    { inputTokens: 1000001 },
    { costUsd: 0 },
    { costUsd: '0.0' },
    { costUsd: '-0.000000000001' },
    { costUsd: '1e-12' },
    { costUsd: '100000000.000000000000' },
    { costUsd: '0.000000000001' },
    { actualProviderId: null },
    { actualProviderId: 'novita/bf16' },
    { httpStatus: 429 },
    { latencyMs: 90001 },
    { finishedAt: '2026-10-09T23:59:59Z' },
  ])('rejects unbounded/inconsistent completion metadata %j', (patch) => {
    expect(() =>
      agentModelAttemptFromSnapshot({ ...completed(), ...patch }),
    ).toThrow();
  });
  it('keeps exact numeric cost precision and permits secondary allowlisted pair', () => {
    const row = agentModelAttemptFromSnapshot({
      ...completed(),
      costUsd: '0.000000000001',
      status: 'PROVIDER_ERROR',
      errorCode: 'COST_POLICY_VIOLATION',
    });
    expect(row.costUsd).toBe('0.000000000001');
    expect(() =>
      agentModelAttemptFromSnapshot({
        ...attempt(),
        modelId: 'apodex/apodex-1.1-mini:free',
        providerId: 'novita/bf16',
      }),
    ).not.toThrow();
  });
  it('rejects raw prompt/response/secrets and unknown projection fields', () => {
    for (const key of ['rawPrompt', 'rawResponse', 'apiKey'])
      expect(() =>
        agentModelAttemptFromSnapshot({ ...attempt(), [key]: 'fake' }),
      ).toThrow();
    expect(() =>
      agentModelAttemptFromSnapshot({
        ...attempt(),
        inputProjection: { ...attempt().inputProjection, rawGps: {} },
      }),
    ).toThrow();
    expect(() =>
      agentModelAttemptFromSnapshot({ ...attempt(), inputProjection: null }),
    ).toThrow();
  });
  it('enforces exact reservation membership including day, pool, run and fencing', () => {
    const row = agentModelAttemptFromSnapshot(attempt());
    const reservation = agentBudgetReservationFromSnapshot(grant());
    expect(() =>
      validateAgentAttemptReservationBinding(row, reservation),
    ).not.toThrow();
    for (const patch of [
      { id: anotherId },
      { runId: anotherId },
      { pool: 'REACTIVE' },
      {
        budgetDay: '2026-10-11',
        createdAt: '2026-10-11T00:00:00Z',
        historyExpiresAt: new Date(
          Date.parse('2026-10-11T00:00:00Z') + 90 * 86400000,
        ).toISOString(),
      },
      { leaseVersion: '1' },
    ])
      expect(() =>
        validateAgentAttemptReservationBinding(
          row,
          agentBudgetReservationFromSnapshot({ ...grant(), ...patch }),
        ),
      ).toThrow();
  });
  it('rejects late terminal rewrites and resetting attempt identity', () => {
    const before = agentModelAttemptFromSnapshot(completed());
    expect(() =>
      validateAgentModelAttemptTransition(
        before,
        agentModelAttemptFromSnapshot(attempt()),
      ),
    ).toThrow('MODEL_ATTEMPT_TERMINAL_CHANGED');
    expect(() =>
      validateAgentModelAttemptTransition(
        before,
        agentModelAttemptFromSnapshot({ ...completed(), attemptNo: 2 }),
      ),
    ).toThrow('MODEL_ATTEMPT_IDENTITY_CHANGED');
    expect(() =>
      validateAgentModelAttemptTransition(
        before,
        agentModelAttemptFromSnapshot({
          ...completed(),
          totalTokens: 40,
          outputTokens: 30,
        }),
      ),
    ).toThrow('MODEL_ATTEMPT_TERMINAL_CHANGED');
  });
  it('allows controlled 30-day projection purge without deleting the 90-day attempt ledger', () => {
    const before = agentModelAttemptFromSnapshot(completed());
    const after = agentModelAttemptFromSnapshot({
      ...completed(),
      inputProjection: null,
      projectionPurgedAt: expiry(30),
    });
    expect(() =>
      validateAgentModelAttemptTransition(before, after),
    ).not.toThrow();
    expect(agentModelAttemptToSnapshot(after)).toMatchObject({
      inputProjection: null,
      status: 'COMPLETED',
      attemptNo: 1,
      projectionPurgedAt: expiry(30),
    });
    expect(() => validateAgentModelAttemptTransition(after, before)).toThrow(
      'MODEL_PROJECTION_PURGE_CHANGED',
    );
    expect(() =>
      agentModelAttemptFromSnapshot({
        ...completed(),
        inputProjection: null,
        projectionPurgedAt: finish,
      }),
    ).toThrow();
  });
  it('fails closed on missing, malformed, noncanonical or oversized stored input', () => {
    for (const inputProjectionText of [undefined, '{'])
      expect(() =>
        agentModelAttemptToSnapshot(
          Object.assign(agentModelAttemptFromSnapshot(attempt()), {
            inputProjectionText,
          }),
        ),
      ).toThrow();
    expect(() =>
      agentModelAttemptToSnapshot(
        Object.assign(agentModelAttemptFromSnapshot(attempt()), {
          inputProjectionText: JSON.stringify(
            attempt().inputProjection,
            null,
            2,
          ),
        }),
      ),
    ).toThrow('MODEL_PROJECTION_NOT_CANONICAL');
    const payload = JSON.stringify({ text: '🚚'.repeat(13000) });
    expect(payload.length).toBeLessThan(49152);
    expect(() =>
      agentModelAttemptToSnapshot(
        Object.assign(agentModelAttemptFromSnapshot(attempt()), {
          inputProjectionText: payload,
        }),
      ),
    ).toThrow('MODEL_PROJECTION_TOO_LARGE');
  });
  it('rejects changing sanitized projection on an admitted attempt', () => {
    expect(() =>
      validateAgentModelAttemptTransition(
        agentModelAttemptFromSnapshot(attempt()),
        agentModelAttemptFromSnapshot({
          ...attempt(),
          inputProjection: {
            ...attempt().inputProjection,
            caseRef: 'case_two',
          },
        }),
      ),
    ).toThrow('MODEL_PROJECTION_IMMUTABLE');
  });
  it('preserves unknown terminal rows while rejecting fabricated provider usage', () => {
    expect(() =>
      agentModelAttemptFromSnapshot({
        ...attempt(),
        status: 'TIMED_OUT',
        finishedAt: finish,
        errorCode: 'MODEL_TIMEOUT',
        httpStatus: 429,
      }),
    ).toThrow();
    expect(() =>
      agentModelAttemptFromSnapshot({
        ...attempt(),
        status: 'OUTCOME_UNKNOWN',
        finishedAt: finish,
        errorCode: 'OUTCOME_UNKNOWN',
        costUsd: '0.000000000000',
      }),
    ).toThrow();
  });
  it('does not create implicit counter updates from attempts or reservation snapshots', () => {
    const row = agentBudgetDayFromConfig(day, time, parseAgentConfig({}));
    const before = JSON.stringify(row);
    agentModelAttemptFromSnapshot(completed());
    agentBudgetReservationFromSnapshot(grant());
    expect(JSON.stringify(row)).toBe(before);
  });
  it('rejects invalid hydrated dates and actual missing projection instead of classifying purge', () => {
    expect(() =>
      agentBudgetDayToSnapshot(
        Object.assign(
          agentBudgetDayFromConfig(day, time, parseAgentConfig({})),
          { createdAt: new Date('invalid') },
        ),
      ),
    ).toThrow('BUDGET_TIMESTAMP_INVALID');
    const purged = agentModelAttemptFromSnapshot({
      ...completed(),
      inputProjection: null,
      projectionPurgedAt: expiry(30),
    });
    expect(() =>
      agentModelAttemptToSnapshot(
        Object.assign(purged, { inputProjectionText: undefined }),
      ),
    ).toThrow('MODEL_PROJECTION_NOT_LOADED');
    expect(purged instanceof AgentModelAttempt).toBe(true);
  });
});
