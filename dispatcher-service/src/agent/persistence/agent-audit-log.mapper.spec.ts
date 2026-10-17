import { AGENT_AUDIT_DETAIL_KEYS } from '../entities/agent-audit-log.entity';
import {
  AUDIT_ENVELOPE_MAX_BYTES,
  AUDIT_HISTORY_MS,
  AgentAuditLogSnapshotSchema,
  agentAuditLogFromSnapshot,
  agentAuditLogToSnapshot,
  pseudonymousAgentAuditActor,
  validateAgentAuditLogUnchanged,
} from './agent-audit-log.mapper';

const caseId = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';
const binding = { id: runId, caseId };
const id = '33333333-3333-4333-8333-333333333333';
const base = () => ({
  id,
  schemaVersion: 1,
  caseId,
  actorRef: pseudonymousAgentAuditActor({ kind: 'SYSTEM', principalId: id }),
  occurredAt: '2026-10-10T00:00:00.000Z',
  createdAt: '2026-10-10T00:00:00.000Z',
  historyExpiresAt: '2027-01-08T00:00:00.000Z',
});
const fixtures = () => [
  {
    ...base(),
    eventCode: 'CASE_REGISTERED',
    runId: null,
    details: { caseKind: 'SYNTHETIC' },
  },
  {
    ...base(),
    eventCode: 'RUN_ADMITTED',
    runId,
    details: { generation: '9007199254740991', trigger: 'PROACTIVE' },
  },
  {
    ...base(),
    eventCode: 'RUN_STATE_CHANGED',
    runId,
    details: { fromStatus: 'QUEUED', toStatus: 'RUNNING' },
  },
  {
    ...base(),
    eventCode: 'BUDGET_RESERVED',
    runId,
    details: {
      reservationId: id,
      pool: 'REACTIVE',
      utcDay: '2026-10-10',
      grantedCalls: 2,
    },
  },
  {
    ...base(),
    eventCode: 'MODEL_ATTEMPT_RECORDED',
    runId,
    details: {
      attemptNo: 1,
      outcome: 'COMPLETED',
      model: 'apodex/apodex-1.1-mini:free',
      provider: 'novita/bf16',
      actualModel: 'apodex/apodex-1.1-mini:free',
      actualProvider: 'novita/bf16',
      reason: null,
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
      costUsd: '0',
    },
  },
  {
    ...base(),
    eventCode: 'RETENTION_HOLD_CHANGED',
    runId,
    details: { holderType: 'RECOVERY', holderId: id, state: 'ACTIVE' },
  },
  {
    ...base(),
    eventCode: 'ADMISSION_REPLAY',
    runId: null,
    details: { receiptId: id, outcome: 'REPLAY' },
  },
];
describe('AgentAuditLog pure privacy/integrity mapping', () => {
  // Backend fixtures remain offline; these do not execute the SQL CHECK expressions.
  it.each(fixtures())(
    'rejects every missing mandatory detail for $eventCode',
    (input) => {
      for (const key of Object.keys(input.details)) {
        const details: Record<string, unknown> = { ...input.details };
        delete details[key];
        expect(
          AgentAuditLogSnapshotSchema.safeParse({ ...input, details }).success,
        ).toBe(false);
      }
    },
  );
  it.each(fixtures())(
    'rejects wrong JSON primitive types for $eventCode',
    (input) => {
      for (const [key, sample] of Object.entries(input.details)) {
        const invalid =
          typeof sample === 'number'
            ? String(sample)
            : sample === null
              ? false
              : 42;
        expect(
          AgentAuditLogSnapshotSchema.safeParse({
            ...input,
            details: { ...input.details, [key]: invalid },
          }).success,
        ).toBe(false);
      }
    },
  );
  it.each(fixtures())(
    'rejects JSON null for every nonnullable detail in $eventCode',
    (input) => {
      const nullable =
        input.eventCode === 'MODEL_ATTEMPT_RECORDED'
          ? [
              'actualModel',
              'actualProvider',
              'reason',
              'inputTokens',
              'outputTokens',
              'totalTokens',
              'costUsd',
            ]
          : [];
      for (const key of Object.keys(input.details).filter(
        (key) => !nullable.includes(key),
      )) {
        expect(
          AgentAuditLogSnapshotSchema.safeParse({
            ...input,
            details: { ...input.details, [key]: null },
          }).success,
        ).toBe(false);
      }
    },
  );
  it.each([
    ['0', true],
    ['9007199254740991', true],
    ['9007199254740992', false],
    ['01', false],
    ['-1', false],
    ['1.0', false],
  ])('validates admitted generation boundary %s (%s)', (generation, valid) => {
    expect(
      AgentAuditLogSnapshotSchema.safeParse({
        ...fixtures()[1],
        details: { generation, trigger: 'PROACTIVE' },
      }).success,
    ).toBe(valid);
  });
  it.each([
    ['2000-02-29', true],
    ['0000-02-29', true],
    ['1900-02-29', false],
    ['2026-02-29', false],
    ['2026-04-31', false],
    ['2026-1-01', false],
  ])('validates audit calendar boundary %s (%s)', (utcDay, valid) => {
    const input = fixtures()[3];
    expect(
      AgentAuditLogSnapshotSchema.safeParse({
        ...input,
        details: { ...input.details, utcDay },
      }).success,
    ).toBe(valid);
  });
  it.each([
    [0, 0, 0, true],
    [1000000, 1000000, 2000000, true],
    [1000001, 0, 1000001, false],
    [1, 2, 4, false],
    [0.5, 0.5, 1, false],
    [null, 0, 0, false],
  ])(
    'validates usage boundaries %s/%s/%s (%s)',
    (inputTokens, outputTokens, totalTokens, valid) => {
      const input = fixtures()[4];
      expect(
        AgentAuditLogSnapshotSchema.safeParse({
          ...input,
          details: { ...input.details, inputTokens, outputTokens, totalTokens },
        }).success,
      ).toBe(valid);
    },
  );
  it('accepts a completed attempt without actual provider, usage or cost', () => {
    const input = fixtures()[4];
    const row = agentAuditLogFromSnapshot(
      {
        ...input,
        details: {
          ...input.details,
          actualModel: null,
          actualProvider: null,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          costUsd: null,
        },
      },
      binding,
    );
    expect(agentAuditLogToSnapshot(row, binding).details).toMatchObject({
      outcome: 'COMPLETED',
      inputTokens: null,
    });
  });
  it.each(['99999999.999999999999', '100000000', '0.0000000000001', '1e-12'])(
    'validates lexical policy-failure cost %s without numeric coercion',
    (costUsd) => {
      const input = fixtures()[4];
      expect(
        AgentAuditLogSnapshotSchema.safeParse({
          ...input,
          details: {
            ...input.details,
            outcome: 'PROVIDER_ERROR',
            reason: 'COST_POLICY_VIOLATION',
            costUsd,
          },
        }).success,
      ).toBe(costUsd === '99999999.999999999999');
    },
  );
  it.each(fixtures())(
    'rejects UTF-8 sensitive/unknown fields in $eventCode without truncation',
    (input) => {
      const injected = {
        ...input,
        details: { ...input.details, rawPrompt: '🔒'.repeat(2049) },
      };
      expect(
        Buffer.byteLength(JSON.stringify(injected), 'utf8'),
      ).toBeGreaterThan(AUDIT_ENVELOPE_MAX_BYTES);
      expect(AgentAuditLogSnapshotSchema.safeParse(injected).success).toBe(
        false,
      );
      expect(injected.details.rawPrompt).toHaveLength(4098);
    },
  );
  it.each(fixtures())(
    'round trips $eventCode with bounded strict details',
    (input) => {
      const scope = input.runId === null ? undefined : binding;
      const row = agentAuditLogFromSnapshot(input, scope);
      expect(agentAuditLogToSnapshot(row, scope)).toEqual(input);
      expect(
        Buffer.byteLength(JSON.stringify(input), 'utf8'),
      ).toBeLessThanOrEqual(AUDIT_ENVELOPE_MAX_BYTES);
      expect(Object.keys(input.details).sort()).toEqual(
        [
          ...AGENT_AUDIT_DETAIL_KEYS[
            input.eventCode as keyof typeof AGENT_AUDIT_DETAIL_KEYS
          ],
        ].sort(),
      );
    },
  );
  it.each(['APPROVED', 'ASSIGNED', 'UNKNOWN', '', null])(
    'rejects unsupported audit event %s',
    (eventCode) => {
      expect(() =>
        agentAuditLogFromSnapshot({ ...fixtures()[0], eventCode }),
      ).toThrow();
    },
  );
  it.each(fixtures())(
    'rejects unknown details and missing fields for $eventCode',
    (input) => {
      const scope = input.runId === null ? undefined : binding;
      expect(() =>
        agentAuditLogFromSnapshot(
          { ...input, details: { ...input.details, extra: true } },
          scope,
        ),
      ).toThrow();
      expect(() =>
        agentAuditLogFromSnapshot({ ...input, details: {} }, scope),
      ).toThrow();
    },
  );
  it.each([
    'prompt',
    'response',
    'gps',
    'phone',
    'address',
    'jwt',
    'apiKey',
    'stackTrace',
    'reasoning',
  ])('rejects sensitive details field %s', (key) => {
    for (const input of fixtures())
      expect(() =>
        agentAuditLogFromSnapshot(
          {
            ...input,
            details: { ...input.details, [key]: 'sensitive data forbidden' },
          },
          input.runId === null ? undefined : binding,
        ),
      ).toThrow();
  });
  it.each([
    '+84901234567',
    '10.123456,106.123456',
    'Bearer synthetic-token',
    'Customer street address',
    'Error: stack trace',
    'hidden reasoning',
  ])('rejects sensitive text smuggled into an allowed field', (caseKind) => {
    expect(() =>
      agentAuditLogFromSnapshot({ ...fixtures()[0], details: { caseKind } }),
    ).toThrow();
  });
  it('rejects oversized Unicode content without truncating the input', () => {
    const input = {
      ...fixtures()[0],
      details: { caseKind: '😀'.repeat(3000) },
    };
    const before = JSON.stringify(input);
    expect(Buffer.byteLength(before, 'utf8')).toBeGreaterThan(
      AUDIT_ENVELOPE_MAX_BYTES,
    );
    expect(() => agentAuditLogFromSnapshot(input)).toThrow();
    expect(JSON.stringify(input)).toBe(before);
  });
  it.each([null, [], 'text', 123])(
    'rejects non-object details %s',
    (details) => {
      expect(() =>
        agentAuditLogFromSnapshot({ ...fixtures()[0], details }),
      ).toThrow();
    },
  );
  it('requires selected details rather than treating missing JSONB as empty audit data', () => {
    const row = agentAuditLogFromSnapshot(fixtures()[0]);
    Object.assign(row, { details: undefined });
    expect(() => agentAuditLogToSnapshot(row)).toThrow();
  });
  it('uses domain-separated actor pseudonyms without returning raw actor UUID', () => {
    const actor = pseudonymousAgentAuditActor({
      kind: 'DISPATCHER',
      principalId: id,
    });
    expect(actor).toMatch(/^actor_[a-f0-9]{64}$/);
    expect(actor).not.toContain(id);
    expect(actor).not.toBe(base().actorRef);
    const uuid = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
    expect(
      pseudonymousAgentAuditActor({
        kind: 'SYSTEM',
        principalId: uuid.toUpperCase(),
      }),
    ).toBe(pseudonymousAgentAuditActor({ kind: 'SYSTEM', principalId: uuid }));
  });
  it.each([id, 'actor_user@example.test', `actor_${'A'.repeat(64)}`, 'SYSTEM'])(
    'rejects raw/invalid actor reference %s',
    (actorRef) => {
      expect(() =>
        agentAuditLogFromSnapshot({ ...fixtures()[0], actorRef }),
      ).toThrow();
    },
  );
  it('rejects unknown actor kinds or extra principal data', () => {
    expect(() =>
      pseudonymousAgentAuditActor({ kind: 'MODEL', principalId: id }),
    ).toThrow();
    expect(() =>
      pseudonymousAgentAuditActor({
        kind: 'SYSTEM',
        principalId: id,
        phone: 'forbidden',
      }),
    ).toThrow();
  });
  it('validates optional run/case binding explicitly without trusting loaded relations', () => {
    expect(() => agentAuditLogFromSnapshot(fixtures()[1])).toThrow(
      'AUDIT_RUN_BINDING_REQUIRED',
    );
    expect(() =>
      agentAuditLogFromSnapshot(fixtures()[1], { id: runId, caseId: id }),
    ).toThrow('AUDIT_RUN_CASE_MISMATCH');
    expect(() =>
      agentAuditLogFromSnapshot(fixtures()[1], { id, caseId }),
    ).toThrow('AUDIT_RUN_CASE_MISMATCH');
    expect(() => agentAuditLogFromSnapshot(fixtures()[0], binding)).toThrow(
      'AUDIT_UNEXPECTED_RUN_BINDING',
    );
  });
  it.each([1, 2, 3, 4, 5])(
    'requires a run for run-scoped event #%s',
    (index) => {
      expect(() =>
        agentAuditLogFromSnapshot({ ...fixtures()[index], runId: null }),
      ).toThrow();
    },
  );
  it.each([0, 6])(
    'keeps case-only event #%s without a run history FK',
    (index) => {
      expect(() =>
        agentAuditLogFromSnapshot({ ...fixtures()[index], runId }, binding),
      ).toThrow();
    },
  );
  it('rejects missing case identity even when run is optional', () => {
    expect(() =>
      agentAuditLogFromSnapshot({ ...fixtures()[0], caseId: null }),
    ).toThrow();
  });
  it('anchors 90 days to event time, never delayed persistence or read', () => {
    const row = agentAuditLogFromSnapshot({
      ...fixtures()[0],
      createdAt: '2026-10-11T00:00:00.000Z',
    });
    expect(row.historyExpiresAt.getTime() - row.occurredAt.getTime()).toBe(
      AUDIT_HISTORY_MS,
    );
    expect(agentAuditLogToSnapshot(row).historyExpiresAt).toBe(
      base().historyExpiresAt,
    );
    expect(agentAuditLogToSnapshot(row).historyExpiresAt).toBe(
      base().historyExpiresAt,
    );
  });
  it('permits late historical persistence without inventing another 90-day window', () => {
    expect(
      agentAuditLogFromSnapshot({
        ...fixtures()[0],
        createdAt: '2027-01-10T00:00:00.000Z',
      }).historyExpiresAt.toISOString(),
    ).toBe(base().historyExpiresAt);
  });
  it.each([-1, 1, 86400000])(
    'rejects shifted history deadline %s ms',
    (offset) => {
      expect(() =>
        agentAuditLogFromSnapshot({
          ...fixtures()[0],
          historyExpiresAt: new Date(
            Date.parse(base().historyExpiresAt) + offset,
          ).toISOString(),
        }),
      ).toThrow();
    },
  );
  it('rejects creation before event occurrence', () => {
    expect(() =>
      agentAuditLogFromSnapshot({
        ...fixtures()[0],
        createdAt: '2026-10-09T23:59:59.999Z',
      }),
    ).toThrow();
  });
  it.each(['occurredAt', 'createdAt', 'historyExpiresAt'])(
    'rejects non-UTC/lossy timestamp %s',
    (key) => {
      expect(() =>
        agentAuditLogFromSnapshot({
          ...fixtures()[0],
          [key]: '2026-10-10T07:00:00+07:00',
        }),
      ).toThrow();
      expect(() =>
        agentAuditLogFromSnapshot({
          ...fixtures()[0],
          [key]: '2026-10-10T00:00:00.0001Z',
        }),
      ).toThrow();
    },
  );
  it.each([undefined, null, 'invalid', new Date(NaN)])(
    'rejects unmapped/invalid persisted Date values',
    (occurredAt) => {
      const row = agentAuditLogFromSnapshot(fixtures()[0]);
      Object.assign(row, { occurredAt });
      expect(() => agentAuditLogToSnapshot(row)).toThrow(
        'PERSISTENCE_TIMESTAMP_INVALID',
      );
    },
  );
  it('rejects unknown schema version and extra envelope fields', () => {
    expect(() =>
      agentAuditLogFromSnapshot({ ...fixtures()[0], schemaVersion: 2 }),
    ).toThrow();
    expect(() =>
      agentAuditLogFromSnapshot({ ...fixtures()[0], rawResponse: 'forbidden' }),
    ).toThrow();
  });
  it('validates model/provider, usage completeness and counter bounds', () => {
    const input = fixtures()[4];
    for (const details of [
      { ...input.details, provider: 'nvidia' },
      { ...input.details, model: 'paid-model' },
      { ...input.details, inputTokens: null },
      { ...input.details, totalTokens: 31 },
      { ...input.details, inputTokens: -1 },
      { ...input.details, attemptNo: 5 },
      { ...input.details, costUsd: '0.01' },
      { ...input.details, costUsd: 'API-secret' },
      { ...input.details, outcome: 'ADMITTED' },
    ])
      expect(() =>
        agentAuditLogFromSnapshot({ ...input, details }, binding),
      ).toThrow();
  });
  it('records nonzero observed cost only as provider error, without authorizing paid calls', () => {
    const input = fixtures()[4];
    const row = agentAuditLogFromSnapshot(
      {
        ...input,
        details: {
          ...input.details,
          outcome: 'PROVIDER_ERROR',
          reason: 'COST_POLICY_VIOLATION',
          costUsd: '0.01',
        },
      },
      binding,
    );
    expect(agentAuditLogToSnapshot(row, binding).details).toMatchObject({
      outcome: 'PROVIDER_ERROR',
      costUsd: '0.01',
    });
  });
  it('rejects unconfirmed outcomes with invented usage or actual provider', () => {
    const input = fixtures()[4];
    for (const outcome of ['TIMED_OUT', 'OUTCOME_UNKNOWN'])
      expect(() =>
        agentAuditLogFromSnapshot(
          { ...input, details: { ...input.details, outcome } },
          binding,
        ),
      ).toThrow();
  });
  it('rejects inconsistent actual provider or unbounded error messages', () => {
    const input = fixtures()[4];
    for (const details of [
      { ...input.details, actualProvider: null },
      {
        ...input.details,
        actualModel: 'nvidia/nemotron-3-super-120b-a12b:free',
      },
      { ...input.details, reason: 'raw provider stack trace' },
    ])
      expect(() =>
        agentAuditLogFromSnapshot({ ...input, details }, binding),
      ).toThrow();
  });
  it('requires explicit cost-policy classification for nonzero cost', () => {
    const input = fixtures()[4];
    expect(() =>
      agentAuditLogFromSnapshot(
        {
          ...input,
          details: {
            ...input.details,
            outcome: 'PROVIDER_ERROR',
            reason: 'RATE_LIMITED',
            costUsd: '0.01',
          },
        },
        binding,
      ),
    ).toThrow();
  });
  it('can record timeout/unknown outcome with no provider usage', () => {
    const input = fixtures()[4];
    for (const outcome of ['ADMITTED', 'TIMED_OUT', 'OUTCOME_UNKNOWN'])
      expect(() =>
        agentAuditLogFromSnapshot(
          {
            ...input,
            details: {
              ...input.details,
              outcome,
              inputTokens: null,
              outputTokens: null,
              totalTokens: null,
              costUsd: null,
              actualModel: null,
              actualProvider: null,
              reason:
                outcome === 'ADMITTED'
                  ? null
                  : outcome === 'TIMED_OUT'
                    ? 'MODEL_TIMEOUT'
                    : 'OUTCOME_UNKNOWN',
            },
          },
          binding,
        ),
      ).not.toThrow();
  });
  it('preserves semantic details equality across JSONB key reordering', () => {
    const input = fixtures()[4];
    const previous = agentAuditLogFromSnapshot(input, binding);
    const reordered = Object.fromEntries(
      Object.entries(previous.details).reverse(),
    );
    const next = agentAuditLogFromSnapshot(
      { ...input, details: reordered },
      binding,
    );
    expect(() =>
      validateAgentAuditLogUnchanged(previous, next, binding),
    ).not.toThrow();
    expect(agentAuditLogToSnapshot(next, binding)).toEqual(input);
  });
  it('rejects business mutation despite both snapshots being structurally valid', () => {
    const previous = agentAuditLogFromSnapshot(fixtures()[0]);
    const next = agentAuditLogFromSnapshot({
      ...fixtures()[0],
      details: { caseKind: 'REDISPATCH_EXHAUSTED' },
    });
    expect(() => validateAgentAuditLogUnchanged(previous, next)).toThrow(
      'AUDIT_APPEND_ONLY',
    );
  });
  it('does not serialize loaded run/case entities into audit details', () => {
    const row = agentAuditLogFromSnapshot(fixtures()[0]);
    Object.assign(row, {
      agentCase: { privateData: 'excluded' },
      run: { secret: 'excluded' },
    });
    expect(agentAuditLogToSnapshot(row)).toEqual(fixtures()[0]);
  });
  it('fresh imports never load dotenv or initialize a database', () => {
    jest.isolateModules(() => {
      const dotenv = jest.requireActual<typeof import('dotenv')>('dotenv');
      const typeorm = jest.requireActual<typeof import('typeorm')>('typeorm');
      const config = jest.spyOn(dotenv, 'config').mockImplementation(() => {
        throw new Error('Configuration loading forbidden');
      });
      const initialize = jest
        .spyOn(typeorm.DataSource.prototype, 'initialize')
        .mockImplementation(() => {
          throw new Error('Database startup forbidden');
        });
      try {
        const mapper = jest.requireActual<
          typeof import('./agent-audit-log.mapper')
        >('./agent-audit-log.mapper');
        expect(
          mapper.AgentAuditLogSnapshotSchema.safeParse(fixtures()[0]).success,
        ).toBe(true);
        expect(config).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      } finally {
        config.mockRestore();
        initialize.mockRestore();
      }
    });
  });
  it('rejects JSON serialization that attempts to hide unknown details', () => {
    expect(
      AgentAuditLogSnapshotSchema.safeParse({
        ...fixtures()[0],
        details: {
          caseKind: 'SYNTHETIC',
          toJSON: () => ({ caseKind: 'SYNTHETIC' }),
        },
      }).success,
    ).toBe(false);
  });
});

describe('G3 case-scoped retention audit mapping', () => {
  const retention = () => ({
    ...base(),
    eventCode: 'RETENTION_ACTION',
    runId: null,
    details: {
      operationId: id,
      action: 'CONTENT_PURGE',
      target: 'EVIDENCE',
      evidenceCount: 1,
      attemptCount: 0,
      deletedRowCount: 0,
    },
  });
  const combinations = ['CONTENT_PURGE', 'HISTORY_DELETE'].flatMap((action) =>
    ['EVIDENCE', 'MODEL_INPUT', 'RUN_HISTORY'].flatMap((target) =>
      [0, 1].flatMap((evidenceCount) =>
        [0, 1].flatMap((attemptCount) =>
          [0, 1].map((deletedRowCount) => ({
            action,
            target,
            evidenceCount,
            attemptCount,
            deletedRowCount,
          })),
        ),
      ),
    ),
  );
  it.each(combinations)(
    'validates action/target/count tuple $action/$target/$evidenceCount/$attemptCount/$deletedRowCount',
    (details) => {
      const valid =
        (details.action === 'CONTENT_PURGE' &&
          details.deletedRowCount === 0 &&
          ((details.target === 'EVIDENCE' &&
            details.evidenceCount === 1 &&
            details.attemptCount === 0) ||
            (details.target === 'MODEL_INPUT' &&
              details.attemptCount === 1 &&
              details.evidenceCount === 0))) ||
        (details.action === 'HISTORY_DELETE' &&
          details.target === 'RUN_HISTORY' &&
          details.deletedRowCount === 1 &&
          details.evidenceCount === 0 &&
          details.attemptCount === 0);
      expect(
        AgentAuditLogSnapshotSchema.safeParse({
          ...retention(),
          details: { operationId: id, ...details },
        }).success,
      ).toBe(valid);
    },
  );
  it.each([
    ['CONTENT_PURGE', 'EVIDENCE', 'evidenceCount'],
    ['CONTENT_PURGE', 'MODEL_INPUT', 'attemptCount'],
    ['HISTORY_DELETE', 'RUN_HISTORY', 'deletedRowCount'],
  ])(
    'round trips %s/%s with upper boundary and unchanged retention clock',
    (action, target, key) => {
      const input = {
        ...retention(),
        details: {
          operationId: id,
          action,
          target,
          evidenceCount: 0,
          attemptCount: 0,
          deletedRowCount: 0,
          [key]: 1000,
        },
      };
      const row = agentAuditLogFromSnapshot(input);
      expect(agentAuditLogToSnapshot(row)).toEqual(input);
      expect(row.historyExpiresAt.getTime() - row.occurredAt.getTime()).toBe(
        AUDIT_HISTORY_MS,
      );
      expect(agentAuditLogToSnapshot(row).historyExpiresAt).toBe(
        input.historyExpiresAt,
      );
    },
  );
  it.each(['evidenceCount', 'attemptCount', 'deletedRowCount'])(
    'rejects invalid %s values without coercion',
    (key) => {
      for (const value of [
        -1,
        1001,
        0.5,
        '1',
        null,
        true,
        {},
        [],
        NaN,
        Infinity,
      ])
        expect(
          AgentAuditLogSnapshotSchema.safeParse({
            ...retention(),
            details: { ...retention().details, [key]: value },
          }).success,
        ).toBe(false);
    },
  );
  it.each([
    'operationId',
    'action',
    'target',
    'evidenceCount',
    'attemptCount',
    'deletedRowCount',
  ])('rejects missing/null/wrong primitive %s', (key) => {
    const details: Record<string, unknown> = { ...retention().details };
    delete details[key];
    expect(
      AgentAuditLogSnapshotSchema.safeParse({ ...retention(), details })
        .success,
    ).toBe(false);
    for (const value of [null, {}, [], true])
      expect(
        AgentAuditLogSnapshotSchema.safeParse({
          ...retention(),
          details: { ...retention().details, [key]: value },
        }).success,
      ).toBe(false);
  });
  it.each([
    'rawPayload',
    'prompt',
    'response',
    'address',
    'gps',
    'jwt',
    'apiKey',
    'exception',
    'reason',
  ])('rejects unknown/sensitive field %s', (key) => {
    expect(
      AgentAuditLogSnapshotSchema.safeParse({
        ...retention(),
        details: { ...retention().details, [key]: 'synthetic forbidden field' },
      }).success,
    ).toBe(false);
  });
  it.each([undefined, null, 'invalid'])(
    'requires case identity %s',
    (caseId) => {
      expect(
        AgentAuditLogSnapshotSchema.safeParse({ ...retention(), caseId })
          .success,
      ).toBe(false);
    },
  );
  it.each([undefined, runId, 'invalid'])(
    'requires explicit NULL run, rejects %s',
    (runId) => {
      expect(
        AgentAuditLogSnapshotSchema.safeParse({ ...retention(), runId })
          .success,
      ).toBe(false);
    },
  );
  it.each(['invalid', caseId, '', null])(
    'rejects invalid or mismatched operation UUID %s',
    (operationId) => {
      expect(
        AgentAuditLogSnapshotSchema.safeParse({
          ...retention(),
          details: { ...retention().details, operationId },
        }).success,
      ).toBe(false);
    },
  );
  it('compares UUID identity case-insensitively without numeric conversion', () => {
    const uuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    expect(
      AgentAuditLogSnapshotSchema.safeParse({
        ...retention(),
        id: uuid,
        details: { ...retention().details, operationId: uuid.toUpperCase() },
      }).success,
    ).toBe(true);
  });
  it('rejects run binding and invalid persisted rows on deserialization', () => {
    expect(() => agentAuditLogFromSnapshot(retention(), binding)).toThrow(
      'AUDIT_UNEXPECTED_RUN_BINDING',
    );
    const row = agentAuditLogFromSnapshot(retention());
    row.details.operationId = caseId;
    expect(() => agentAuditLogToSnapshot(row)).toThrow();
  });
  it('rejects replay expiry extension, schema changes and top-level payloads', () => {
    for (const patch of [
      { historyExpiresAt: '2027-01-09T00:00:00.000Z' },
      { schemaVersion: 2 },
      { rawPayload: 'forbidden' },
    ])
      expect(
        AgentAuditLogSnapshotSchema.safeParse({ ...retention(), ...patch })
          .success,
      ).toBe(false);
  });
  it('preserves append-only semantic validation for retention events', () => {
    const previous = agentAuditLogFromSnapshot(retention());
    const next = agentAuditLogFromSnapshot({
      ...retention(),
      details: { ...retention().details, evidenceCount: 2 },
    });
    expect(() => validateAgentAuditLogUnchanged(previous, next)).toThrow(
      'AUDIT_APPEND_ONLY',
    );
  });
});
