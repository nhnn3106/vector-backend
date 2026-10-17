import { createHash } from 'node:crypto';
import {
  ADMISSION_GUARANTEE_MS,
  AgentAdmissionReceiptSnapshotSchema,
  agentAdmissionReceiptFromSnapshot,
  agentAdmissionReceiptToSnapshot,
  classifyAgentAdmissionReplay,
  hashAgentAdmissionIdentity,
} from './agent-admission-receipt.mapper';

const caseId = '11111111-1111-4111-8111-111111111111';
const principalId = '22222222-2222-4222-8222-222222222222';
const input = () => ({
  operation: 'ADMIT_RUN',
  scope: { caseId, principalId },
  idempotencyKey: 'synthetic-test-key',
  request: {
    trigger: 'REACTIVE',
    analysisKind: 'REANALYSIS',
    policyVersion: 'v1',
    configFingerprint: 'a'.repeat(64),
  },
});
const snapshot = () => ({
  ...hashAgentAdmissionIdentity(input()),
  id: '33333333-3333-4333-8333-333333333333',
  schemaVersion: 1,
  hashVersion: 1,
  caseId,
  runId: '44444444-4444-4444-8444-444444444444',
  admittedGeneration: '9007199254740991',
  admittedAt: '2026-10-10T00:00:00.000Z',
  createdAt: '2026-10-10T00:00:00.000Z',
  guaranteeUntil: '2027-01-08T00:00:00.000Z',
});
describe('AgentAdmissionReceipt hashing and pure mapping', () => {
  it('round trips safe generation bigint as an exact decimal string', () => {
    const row = agentAdmissionReceiptFromSnapshot(snapshot());
    expect(row.admittedGeneration).toBe('9007199254740991');
    expect(typeof row.admittedGeneration).toBe('string');
    expect(agentAdmissionReceiptToSnapshot(row)).toEqual(snapshot());
  });
  it.each(['0', '1', '9007199254740991'])(
    'accepts valid generation %s',
    (admittedGeneration) => {
      expect(
        agentAdmissionReceiptFromSnapshot({ ...snapshot(), admittedGeneration })
          .admittedGeneration,
      ).toBe(admittedGeneration);
    },
  );
  it.each([
    1,
    '-1',
    '01',
    '1.0',
    '9007199254740992',
    '9223372036854775807',
    '',
  ])(
    'rejects invalid or C1-incompatible generation %s',
    (admittedGeneration) => {
      expect(() =>
        agentAdmissionReceiptFromSnapshot({
          ...snapshot(),
          admittedGeneration,
        }),
      ).toThrow();
    },
  );
  it.each(['scopeHash', 'keyHash', 'requestFingerprint'])(
    'rejects malformed digest %s',
    (key) => {
      expect(() =>
        agentAdmissionReceiptFromSnapshot({
          ...snapshot(),
          [key]: 'A'.repeat(64),
        }),
      ).toThrow();
    },
  );
  it.each(['id', 'caseId', 'runId'])('requires valid UUID %s', (key) => {
    expect(() =>
      agentAdmissionReceiptFromSnapshot({ ...snapshot(), [key]: null }),
    ).toThrow();
  });
  it.each(['APPROVE', 'REANALYZE', ''])(
    'rejects unknown operation %s',
    (operation) => {
      expect(() =>
        hashAgentAdmissionIdentity({ ...input(), operation }),
      ).toThrow();
      expect(() =>
        agentAdmissionReceiptFromSnapshot({ ...snapshot(), operation }),
      ).toThrow();
    },
  );
  it.each(['schemaVersion', 'hashVersion'])('rejects unsupported %s', (key) => {
    expect(() =>
      agentAdmissionReceiptFromSnapshot({ ...snapshot(), [key]: 2 }),
    ).toThrow();
  });
  it('computes independent domain-separated hashes from fixed-order canonical tuples', () => {
    const result = hashAgentAdmissionIdentity(input());
    const digest = (tuple: string[]) =>
      createHash('sha256').update(JSON.stringify(tuple), 'utf8').digest('hex');
    const scopeHash = digest([
      'vector.agent.admission.scope.v1',
      'ADMIT_RUN',
      caseId,
      principalId,
    ]);
    expect(result.scopeHash).toBe(scopeHash);
    expect(result.keyHash).toBe(
      digest([
        'vector.agent.admission.key.v1',
        'ADMIT_RUN',
        scopeHash,
        'synthetic-test-key',
      ]),
    );
    expect(result.requestFingerprint).toBe(
      digest([
        'vector.agent.admission.request.v1',
        'ADMIT_RUN',
        scopeHash,
        'REACTIVE',
        'REANALYSIS',
        'v1',
        'a'.repeat(64),
      ]),
    );
    expect(
      new Set([result.scopeHash, result.keyHash, result.requestFingerprint])
        .size,
    ).toBe(3);
  });
  it('ignores object property order, normalizes UUID casing and returns no raw identity', () => {
    const base = input();
    const ordered = {
      request: {
        configFingerprint: base.request.configFingerprint,
        policyVersion: 'v1',
        analysisKind: 'REANALYSIS',
        trigger: 'REACTIVE',
      },
      idempotencyKey: base.idempotencyKey,
      scope: { principalId, caseId },
      operation: 'ADMIT_RUN',
    };
    expect(hashAgentAdmissionIdentity(ordered)).toEqual(
      hashAgentAdmissionIdentity(base),
    );
    const mixedCaseId = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
    expect(
      hashAgentAdmissionIdentity({
        ...base,
        scope: { caseId: mixedCaseId.toUpperCase(), principalId },
      }),
    ).toEqual(
      hashAgentAdmissionIdentity({
        ...base,
        scope: { caseId: mixedCaseId, principalId },
      }),
    );
    expect(Object.keys(hashAgentAdmissionIdentity(base)).sort()).toEqual(
      ['operation', 'scopeHash', 'keyHash', 'requestFingerprint'].sort(),
    );
  });
  it('isolates keys/fingerprints across scope and distinguishes opaque key whitespace', () => {
    const base = hashAgentAdmissionIdentity(input());
    const other = hashAgentAdmissionIdentity({
      ...input(),
      scope: { caseId: principalId, principalId: caseId },
    });
    expect(other.scopeHash).not.toBe(base.scopeHash);
    expect(other.keyHash).not.toBe(base.keyHash);
    expect(
      hashAgentAdmissionIdentity({
        ...input(),
        idempotencyKey: ' synthetic-test-key',
      }).keyHash,
    ).not.toBe(base.keyHash);
  });
  it('does not normalize opaque Unicode keys', () => {
    expect(
      hashAgentAdmissionIdentity({ ...input(), idempotencyKey: 'é' }).keyHash,
    ).not.toBe(
      hashAgentAdmissionIdentity({ ...input(), idempotencyKey: 'e\u0301' })
        .keyHash,
    );
  });
  it.each(['x'.repeat(256), 'é'.repeat(128), '😀'.repeat(64)])(
    'accepts exact 256-byte key boundary',
    (idempotencyKey) => {
      expect(
        hashAgentAdmissionIdentity({ ...input(), idempotencyKey }).keyHash,
      ).toMatch(/^[a-f0-9]{64}$/);
    },
  );
  it.each([
    'x'.repeat(257),
    'é'.repeat(129),
    '😀'.repeat(65),
    '',
    '   ',
    '\u0000key',
    'key\n',
    '\ud800',
  ])('rejects unbounded/control/ill-formed keys', (idempotencyKey) => {
    expect(() =>
      hashAgentAdmissionIdentity({ ...input(), idempotencyKey }),
    ).toThrow();
  });
  it('rejects raw payload and unknown request/scope fields', () => {
    expect(() =>
      hashAgentAdmissionIdentity({ ...input(), prompt: 'not permitted' }),
    ).toThrow();
    expect(() =>
      hashAgentAdmissionIdentity({
        ...input(),
        request: { ...input().request, httpPayload: {} },
      }),
    ).toThrow();
    expect(() =>
      hashAgentAdmissionIdentity({
        ...input(),
        scope: { ...input().scope, email: 'not permitted' },
      }),
    ).toThrow();
  });
  it.each(['trigger', 'analysisKind', 'policyVersion', 'configFingerprint'])(
    'changed %s affects fingerprint without changing scoped lookup',
    (key) => {
      const replacements: Record<string, string> = {
        trigger: 'SMOKE',
        analysisKind: 'INITIAL',
        policyVersion: 'v2',
        configFingerprint: 'b'.repeat(64),
      };
      const changed = hashAgentAdmissionIdentity({
        ...input(),
        request: { ...input().request, [key]: replacements[key] },
      });
      const base = hashAgentAdmissionIdentity(input());
      expect(changed.scopeHash).toBe(base.scopeHash);
      expect(changed.keyHash).toBe(base.keyHash);
      expect(changed.requestFingerprint).not.toBe(base.requestFingerprint);
    },
  );
  it('maps an exact 90-day guarantee and permits an explicit longer guarantee', () => {
    expect(
      Date.parse(snapshot().guaranteeUntil) - Date.parse(snapshot().createdAt),
    ).toBe(ADMISSION_GUARANTEE_MS);
    expect(
      agentAdmissionReceiptFromSnapshot({
        ...snapshot(),
        guaranteeUntil: '2027-02-08T00:00:00.000Z',
      }).guaranteeUntil,
    ).toBeInstanceOf(Date);
  });
  it('rejects shortened guarantee, including a 1ms shortfall', () => {
    expect(() =>
      agentAdmissionReceiptFromSnapshot({
        ...snapshot(),
        guaranteeUntil: '2027-01-07T23:59:59.999Z',
      }),
    ).toThrow();
  });
  it('anchors guarantee to receipt creation rather than earlier admission', () => {
    expect(() =>
      agentAdmissionReceiptFromSnapshot({
        ...snapshot(),
        createdAt: '2026-10-10T00:00:00.001Z',
      }),
    ).toThrow();
    expect(() =>
      agentAdmissionReceiptFromSnapshot({
        ...snapshot(),
        admittedAt: '2026-10-10T00:00:00.001Z',
      }),
    ).toThrow();
  });
  it.each([
    '2026-10-10T00:00:00.0001Z',
    '2026-10-10T07:00:00+07:00',
    'invalid',
  ])('rejects lossy/non-UTC timestamp %s', (admittedAt) => {
    expect(() =>
      agentAdmissionReceiptFromSnapshot({ ...snapshot(), admittedAt }),
    ).toThrow();
  });
  it.each([null, undefined, new Date(NaN), '2026-10-10T00:00:00.000Z'])(
    'rejects invalid persisted Date values',
    (createdAt) => {
      const row = agentAdmissionReceiptFromSnapshot(snapshot());
      Object.assign(row, { createdAt });
      expect(() => agentAdmissionReceiptToSnapshot(row)).toThrow(
        'PERSISTENCE_TIMESTAMP_INVALID',
      );
    },
  );
  it('returns the original identity for replay without consulting terminal run status', () => {
    const row = agentAdmissionReceiptFromSnapshot(snapshot());
    Object.assign(row, { run: { status: 'SUCCEEDED' } });
    const before = agentAdmissionReceiptToSnapshot(row);
    expect(
      classifyAgentAdmissionReplay(
        row,
        hashAgentAdmissionIdentity(input()),
        '2027-01-07T23:59:59.999Z',
      ),
    ).toEqual({
      kind: 'REPLAY',
      receiptId: row.id,
      caseId: row.caseId,
      runId: row.runId,
      admittedGeneration: row.admittedGeneration,
    });
    expect(agentAdmissionReceiptToSnapshot(row)).toEqual(before);
  });
  it('returns fingerprint conflict rather than allocating a new run', () => {
    const changed = hashAgentAdmissionIdentity({
      ...input(),
      request: { ...input().request, policyVersion: 'v2' },
    });
    expect(
      classifyAgentAdmissionReplay(
        agentAdmissionReceiptFromSnapshot(snapshot()),
        changed,
        snapshot().createdAt,
      ),
    ).toEqual({ kind: 'CONFLICT', errorCode: 'IDEMPOTENCY_CONFLICT' });
  });
  it.each(['2027-01-08T00:00:00.000Z', '2027-01-09T00:00:00.000Z'])(
    'does not promise replay at or after guarantee deadline %s',
    (serverNow) => {
      expect(
        classifyAgentAdmissionReplay(
          agentAdmissionReceiptFromSnapshot(snapshot()),
          hashAgentAdmissionIdentity(input()),
          serverNow,
        ),
      ).toEqual({ kind: 'EXPIRED', errorCode: 'ADMISSION_RECEIPT_EXPIRED' });
    },
  );
  it.each(['scopeHash', 'keyHash'])(
    'does not treat another %s as a replay',
    (key) => {
      expect(
        classifyAgentAdmissionReplay(
          agentAdmissionReceiptFromSnapshot(snapshot()),
          { ...hashAgentAdmissionIdentity(input()), [key]: 'c'.repeat(64) },
          snapshot().createdAt,
        ),
      ).toEqual({ kind: 'NOT_MATCHED' });
    },
  );
  it('rejects replay clock preceding receipt creation', () => {
    expect(() =>
      classifyAgentAdmissionReplay(
        agentAdmissionReceiptFromSnapshot(snapshot()),
        hashAgentAdmissionIdentity(input()),
        '2026-10-09T23:59:59.999Z',
      ),
    ).toThrow('ADMISSION_REPLAY_CLOCK_INVALID');
  });
  it('does not deserialize extra content or a loaded run into the compact receipt', () => {
    expect(
      AgentAdmissionReceiptSnapshotSchema.safeParse({
        ...snapshot(),
        rawIdempotencyKey: 'not permitted',
      }).success,
    ).toBe(false);
    const row = agentAdmissionReceiptFromSnapshot(snapshot());
    Object.assign(row, {
      run: { prompt: 'excluded' },
      agentCase: { privateData: 'excluded' },
    });
    expect(agentAdmissionReceiptToSnapshot(row)).toEqual(snapshot());
  });
  it('fresh imports never load dotenv configuration or initialize a DataSource', () => {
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
          typeof import('./agent-admission-receipt.mapper')
        >('./agent-admission-receipt.mapper');
        expect(mapper.hashAgentAdmissionIdentity(input())).toEqual(
          hashAgentAdmissionIdentity(input()),
        );
        expect(config).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      } finally {
        config.mockRestore();
        initialize.mockRestore();
      }
    });
  });
});
