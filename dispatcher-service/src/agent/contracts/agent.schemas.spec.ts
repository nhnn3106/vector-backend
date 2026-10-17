import {
  AgentModelInputSchema,
  AgentRecommendationSchema,
  AgentRecommendationStructuralSchema,
  AgentRunSnapshotSchema,
  ProviderPrivacyPolicySchema,
  ToolCallSchema,
  ToolEvidenceSchema,
  ToolResultSchema,
  ToolResultStructuralSchema,
  UnitRefSchema,
  SimulationOptionProjectionSchema,
  LeaseTokenSchema,
  UtcTimestampSchema,
  assertSerializedByteLimit,
  serializedUtf8Bytes,
  toProviderJsonSchema,
  validateRunTransition,
} from './agent.schemas';

const uuid = '11111111-1111-4111-8111-111111111111';
const start = '2026-10-10T00:00:00.000Z';
const deadline = '2026-10-10T00:01:30.000Z';
const queued = () => ({
  schemaVersion: 1,
  policyVersion: '1',
  runId: uuid,
  caseId: uuid,
  generation: 0,
  trigger: 'PROACTIVE',
  status: 'QUEUED',
  phase: null,
  outcome: 'NONE',
  reasoningMode: 'DETERMINISTIC',
  infrastructureAttempts: 0,
  modelHttpAttempts: 0,
  toolExecutions: 0,
  leaseVersion: '0',
  leaseOwner: null,
  leaseToken: null,
  leaseExpiresAt: null,
  heartbeatAt: null,
  createdAt: start,
  executionStartedAt: null,
  runDeadlineAt: null,
  nextAttemptAt: null,
  finishedAt: null,
  errorCode: null,
});
const running = () => ({
  ...queued(),
  status: 'RUNNING',
  phase: 'VALIDATING',
  infrastructureAttempts: 1,
  leaseVersion: '1',
  leaseOwner: uuid,
  leaseToken: '1',
  heartbeatAt: start,
  leaseExpiresAt: '2026-10-10T00:02:00.000Z',
  executionStartedAt: start,
  runDeadlineAt: deadline,
});
const check = (result = 'PASS', mandatory = true) => ({
  code: 'PAYMENT',
  result,
  mandatory,
  evidenceRefs: ['evidence_one'],
});
const ok = () => ({
  schemaVersion: 1,
  toolCallId: uuid,
  status: 'OK',
  evidenceRefs: ['evidence_one'],
  data: {
    toolName: 'get_redispatch_case',
    caseRef: 'case_one',
    offerAttempt: 4,
    maxRedispatchAttempts: 3,
    orderRefs: ['order_one'],
    checks: [check()],
  },
});

// Independent evaluator for the JSON Schema subset emitted by these contracts.
// It intentionally does not execute Zod's cross-field/contextual refinements.
type JsonSchema = {
  type?: string | string[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  pattern?: string;
};
function conforms(schema: JsonSchema, value: unknown): boolean {
  if (schema.anyOf && !schema.anyOf.some((child) => conforms(child, value)))
    return false;
  if (
    schema.oneOf &&
    schema.oneOf.filter((child) => conforms(child, value)).length !== 1
  )
    return false;
  if ('const' in schema && schema.const !== value) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  const types = Array.isArray(schema.type)
    ? schema.type
    : schema.type
      ? [schema.type]
      : [];
  const matches = (type: string) =>
    ({
      null: value === null,
      string: typeof value === 'string',
      number: typeof value === 'number' && Number.isFinite(value),
      integer: typeof value === 'number' && Number.isSafeInteger(value),
      boolean: typeof value === 'boolean',
      array: Array.isArray(value),
      object:
        value !== null && typeof value === 'object' && !Array.isArray(value),
    })[type];
  if (types.length && !types.some(matches)) return false;
  if (
    typeof value === 'string' &&
    ((schema.minLength !== undefined && value.length < schema.minLength) ||
      (schema.maxLength !== undefined && value.length > schema.maxLength) ||
      (schema.pattern && !new RegExp(schema.pattern).test(value)))
  )
    return false;
  if (
    typeof value === 'number' &&
    ((schema.minimum !== undefined && value < schema.minimum) ||
      (schema.maximum !== undefined && value > schema.maximum) ||
      (schema.exclusiveMinimum !== undefined &&
        value <= schema.exclusiveMinimum))
  )
    return false;
  if (Array.isArray(value)) {
    if (
      (schema.minItems !== undefined && value.length < schema.minItems) ||
      (schema.maxItems !== undefined && value.length > schema.maxItems)
    )
      return false;
    if (schema.items && !value.every((item) => conforms(schema.items!, item)))
      return false;
  } else if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    if (schema.required?.some((key) => !(key in object))) return false;
    if (
      schema.additionalProperties === false &&
      Object.keys(object).some((key) => !schema.properties?.[key])
    )
      return false;
    for (const [key, child] of Object.entries(schema.properties ?? {}))
      if (key in object && !conforms(child, object[key])) return false;
  }
  return true;
}

describe('Agent primitive and run contracts', () => {
  it('validates explicit legacy identities without coercion', () => {
    expect(
      UnitRefSchema.safeParse({
        parentOrderId: uuid,
        shipmentUnitId: null,
        legacyWholeOrder: true,
      }).success,
    ).toBe(true);
    expect(
      UnitRefSchema.safeParse({
        parentOrderId: uuid,
        shipmentUnitId: uuid,
        legacyWholeOrder: false,
      }).success,
    ).toBe(true);
    expect(
      UnitRefSchema.safeParse({
        parentOrderId: uuid,
        shipmentUnitId: null,
        legacyWholeOrder: false,
      }).success,
    ).toBe(false);
  });
  it.each(['0', '-1', '1.1', '01', '9223372036854775808'])(
    'rejects invalid lease token %s',
    (value) => {
      expect(LeaseTokenSchema.safeParse(value).success).toBe(false);
    },
  );
  it('retains bigint accuracy and rejects invalid/non-UTC dates', () => {
    expect(LeaseTokenSchema.parse('9007199254740993')).toBe('9007199254740993');
    expect(
      UtcTimestampSchema.safeParse('2026-02-30T00:00:00.000Z').success,
    ).toBe(false);
    expect(
      UtcTimestampSchema.safeParse('2026-10-10T00:00:00.000+07:00').success,
    ).toBe(false);
  });
  it('accepts queue and first claim, rejecting missing ownership and deadline', () => {
    expect(AgentRunSnapshotSchema.safeParse(queued()).success).toBe(true);
    expect(validateRunTransition(queued(), running()).status).toBe('RUNNING');
    for (const field of [
      'leaseOwner',
      'leaseToken',
      'leaseExpiresAt',
      'heartbeatAt',
      'runDeadlineAt',
      'phase',
    ])
      expect(
        AgentRunSnapshotSchema.safeParse({ ...running(), [field]: null })
          .success,
      ).toBe(false);
  });
  it.each([
    { generation: -1 },
    { modelHttpAttempts: 5 },
    { toolExecutions: 9 },
    { infrastructureAttempts: 4 },
    { leaseToken: '2' },
    { finishedAt: deadline },
  ])('rejects invalid run %j', (change) => {
    expect(
      AgentRunSnapshotSchema.safeParse({ ...running(), ...change }).success,
    ).toBe(false);
  });
  it('retries with a new fence while preserving execution clock and counters', () => {
    const previous = { ...running(), modelHttpAttempts: 2, toolExecutions: 1 };
    const retry = {
      ...previous,
      status: 'RETRY_WAIT',
      phase: null,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      nextAttemptAt: '2026-10-10T00:00:10.000Z',
      errorCode: 'READ_TIMEOUT',
    };
    expect(validateRunTransition(previous, retry).status).toBe('RETRY_WAIT');
    const next = {
      ...previous,
      infrastructureAttempts: 2,
      leaseVersion: '2',
      leaseToken: '2',
      heartbeatAt: retry.nextAttemptAt,
      leaseExpiresAt: '2026-10-10T00:02:10.000Z',
    };
    expect(validateRunTransition(retry, next).modelHttpAttempts).toBe(2);
    expect(() =>
      validateRunTransition(retry, {
        ...next,
        runDeadlineAt: '2026-10-10T00:01:20.000Z',
      }),
    ).toThrow('RUN_DEADLINE_CHANGED');
    expect(() =>
      validateRunTransition(retry, { ...next, modelHttpAttempts: 0 }),
    ).toThrow('RUN_COUNTER_RESET');
    expect(() =>
      validateRunTransition(retry, {
        ...next,
        leaseVersion: '1',
        leaseToken: '1',
      }),
    ).toThrow('INVALID_LEASE_CLAIM');
    expect(() =>
      validateRunTransition(retry, {
        ...next,
        heartbeatAt: start,
        leaseExpiresAt: '2026-10-10T00:02:00.000Z',
      }),
    ).toThrow('RETRY_NOT_DUE');
    expect(
      AgentRunSnapshotSchema.safeParse({ ...retry, nextAttemptAt: deadline })
        .success,
    ).toBe(false);
    expect(
      AgentRunSnapshotSchema.safeParse({ ...retry, infrastructureAttempts: 3 })
        .success,
    ).toBe(false);
  });
  it('terminalizes expired runs without permitting resurrection or active lease', () => {
    const terminal = {
      ...running(),
      status: 'TIMED_OUT',
      phase: null,
      finishedAt: deadline,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
    };
    expect(validateRunTransition(running(), terminal).status).toBe('TIMED_OUT');
    expect(() => validateRunTransition(terminal, running())).toThrow(
      'INVALID_RUN_TRANSITION',
    );
    expect(
      AgentRunSnapshotSchema.safeParse({ ...terminal, leaseOwner: uuid })
        .success,
    ).toBe(false);
    expect(
      AgentRunSnapshotSchema.safeParse({ ...terminal, finishedAt: start })
        .success,
    ).toBe(false);
  });
  it('rejects successful output after deadline or the previous ownership lease', () => {
    const terminal = {
      ...running(),
      status: 'SUCCEEDED',
      phase: null,
      outcome: 'ADVISORY',
      finishedAt: deadline,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
    };
    expect(AgentRunSnapshotSchema.safeParse(terminal).success).toBe(false);
    const short = { ...running(), leaseExpiresAt: '2026-10-10T00:00:10.000Z' };
    expect(() =>
      validateRunTransition(short, {
        ...terminal,
        finishedAt: '2026-10-10T00:00:10.000Z',
      }),
    ).toThrow('LEASE_LOST');
    expect(
      validateRunTransition(running(), {
        ...terminal,
        finishedAt: '2026-10-10T00:00:10.000Z',
      }).status,
    ).toBe('SUCCEEDED');
  });
});

describe('Agent tool and projection contracts', () => {
  it.each(['assign_driver', 'approve_proposal', 'release_escrow'])(
    'rejects write tool %s',
    (toolName) => {
      expect(
        ToolCallSchema.safeParse({
          toolName,
          arguments: { caseRef: 'case_one' },
        }).success,
      ).toBe(false);
    },
  );
  it('rejects nested unknown fields, arbitrary URLs and duplicate arguments', () => {
    expect(
      ToolCallSchema.safeParse({
        toolName: 'find_dispatch_candidates',
        arguments: {
          caseRef: 'case_one',
          radius: 100,
          url: 'https://example.com',
        },
      }).success,
    ).toBe(false);
    expect(
      ToolCallSchema.safeParse({
        toolName: 'get_order_context',
        arguments: {
          caseRef: 'case_one',
          orderRefs: ['order_one', 'order_one'],
        },
      }).success,
    ).toBe(false);
  });
  it('has strict, exclusive OK/PARTIAL/ERROR branches', () => {
    expect(ToolResultSchema.safeParse(ok()).success).toBe(true);
    expect(
      ToolResultSchema.safeParse({
        ...ok(),
        error: { code: 'FAIL', retryable: false },
      }).success,
    ).toBe(false);
    const partial = {
      ...ok(),
      status: 'PARTIAL',
      missingFields: [],
      unknownMandatoryConstraints: ['PAYMENT'],
      data: { ...ok().data, checks: [check('UNKNOWN')] },
    };
    expect(ToolResultSchema.safeParse(partial).success).toBe(true);
    expect(
      ToolResultSchema.safeParse({
        ...partial,
        unknownMandatoryConstraints: [],
      }).success,
    ).toBe(false);
    expect(
      ToolResultSchema.safeParse({ ...ok(), data: partial.data }).success,
    ).toBe(false);
    expect(
      ToolResultSchema.safeParse({
        schemaVersion: 1,
        toolCallId: uuid,
        status: 'ERROR',
        evidenceRefs: [],
        toolName: 'get_redispatch_case',
        error: { code: 'READ_TIMEOUT', retryable: true },
      }).success,
    ).toBe(true);
  });
  it('rejects success concealing nested unknown order eligibility', () => {
    expect(
      ToolResultSchema.safeParse({
        ...ok(),
        data: {
          toolName: 'get_order_context',
          caseRef: 'case_one',
          checks: [],
          orders: [
            {
              orderRef: 'order_one',
              serviceType: 'STANDARD',
              eligible: 'UNKNOWN',
              checks: [],
            },
          ],
        },
      }).success,
    ).toBe(false);
  });
  it.each(['phone', 'gps', 'jwt', 'rawResponse', 'hiddenReasoning'])(
    'rejects undeclared sensitive field %s',
    (field) => {
      expect(
        ToolResultSchema.safeParse({
          ...ok(),
          data: { ...ok().data, [field]: 'private' },
        }).success,
      ).toBe(false);
    },
  );
  it('measures serialized UTF-8 bytes including the entire envelope without truncation', () => {
    const payload = { summary: 'Việt 🚚' };
    const size = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    expect(serializedUtf8Bytes(payload)).toBe(size);
    expect(size).toBeGreaterThan(JSON.stringify(payload).length);
    expect(() => assertSerializedByteLimit(payload, size)).not.toThrow();
    expect(() => assertSerializedByteLimit(payload, size - 1)).toThrow(
      'PROJECTION_TOO_LARGE',
    );
    expect(payload.summary).toBe('Việt 🚚');
  });
  it('rejects oversized tool and input envelopes', () => {
    const large = {
      ...ok(),
      data: {
        ...ok().data,
        checks: Array.from({ length: 70 }, (_, i) => ({
          ...check(),
          code: `CONSTRAINT_${i}_${'A'.repeat(50)}`,
        })),
      },
    };
    expect(serializedUtf8Bytes(large)).toBeGreaterThan(8192);
    expect(ToolResultSchema.safeParse(large).success).toBe(false);
    const almost = {
      ...ok(),
      data: { ...ok().data, checks: large.data.checks.slice(0, 35) },
    };
    expect(ToolResultSchema.safeParse(almost).success).toBe(true);
    const input = {
      schemaVersion: 1,
      caseRef: 'case_one',
      projections: Array(8).fill(almost),
      options: [],
    };
    // Add enough facts per tool to remain individually valid but exceed the total cap.
    const bounded = {
      ...almost,
      data: { ...almost.data, checks: large.data.checks.slice(0, 48) },
    };
    expect(ToolResultSchema.safeParse(bounded).success).toBe(true);
    input.projections = Array(8).fill(bounded);
    expect(serializedUtf8Bytes(input)).toBeGreaterThan(49152);
    expect(AgentModelInputSchema.safeParse(input).success).toBe(false);
  });
  it('binds evidence to its invocation and rejects invalid numeric metrics', () => {
    const evidence = {
      schemaVersion: 1,
      evidenceId: uuid,
      runId: uuid,
      toolCallId: uuid,
      toolName: 'get_redispatch_case',
      leaseToken: '1',
      observedAt: start,
      sourceUpdatedAt: null,
      inputFingerprint: 'a'.repeat(64),
      outputFingerprint: 'b'.repeat(64),
      redactionVersion: 1,
      durationMs: 3,
      projection: ok(),
    };
    expect(ToolEvidenceSchema.safeParse(evidence).success).toBe(true);
    expect(
      ToolEvidenceSchema.safeParse({
        ...evidence,
        toolName: 'get_order_context',
      }).success,
    ).toBe(false);
    expect(
      ProviderPrivacyPolicySchema.safeParse({
        require_parameters: true,
        data_collection: 'allow',
        zdr: false,
      }).success,
    ).toBe(false);
  });
  const option = () => ({
    optionRef: 'option_one',
    candidateRef: 'candidate_one',
    kind: 'NEW_MANIFEST',
    feasible: true,
    quality: 'VERIFIED',
    checks: [check()],
    metrics: {
      totalDistanceKm: 5,
      estimatedMinutes: 10,
      additionalDistanceKm: null,
      additionalMinutes: null,
      maxOldDeliveryDelayMin: null,
      weightKg: 20,
      volumeCbm: 1,
    },
  });
  it.each([NaN, Infinity, -1])('rejects invalid solver metric %s', (value) => {
    expect(
      SimulationOptionProjectionSchema.safeParse({
        ...option(),
        metrics: { ...option().metrics, totalDistanceKm: value },
      }).success,
    ).toBe(false);
  });
  it('does not certify a feasible option without mandatory proofs', () => {
    expect(SimulationOptionProjectionSchema.safeParse(option()).success).toBe(
      true,
    );
    expect(
      SimulationOptionProjectionSchema.safeParse({ ...option(), checks: [] })
        .success,
    ).toBe(false);
    expect(
      SimulationOptionProjectionSchema.safeParse({
        ...option(),
        checks: [check('UNKNOWN')],
      }).success,
    ).toBe(false);
    expect(
      SimulationOptionProjectionSchema.safeParse({
        ...option(),
        quality: 'DEGRADED',
      }).success,
    ).toBe(false);
  });
  it('requires PARTIAL for missing simulation metrics and includes those missing fields', () => {
    const data = {
      toolName: 'simulate_dispatch_options',
      caseRef: 'case_one',
      checks: [],
      options: [
        {
          ...option(),
          feasible: false,
          quality: 'UNKNOWN',
          metrics: {
            ...option().metrics,
            totalDistanceKm: null,
          },
        },
      ],
    };
    expect(ToolResultSchema.safeParse({ ...ok(), data }).success).toBe(false);
    expect(
      ToolResultSchema.safeParse({
        ...ok(),
        status: 'PARTIAL',
        data,
        missingFields: ['METRICS', 'ROUTING_METADATA'],
        unknownMandatoryConstraints: [],
      }).success,
    ).toBe(true);
  });
});

describe('JSON Schema structural parity and backend refinements', () => {
  it.each([
    ok(),
    { ...ok(), status: 'INVALID' },
    { ...ok(), extra: true },
    { ...ok(), data: { ...ok().data, offerAttempt: '4' } },
    { ...ok(), data: { ...ok().data, phone: 'private' } },
  ])('matches structural tool fixture %#', (fixture) => {
    const exported = toProviderJsonSchema(
      ToolResultStructuralSchema,
    ) as JsonSchema;
    expect(conforms(exported, fixture)).toBe(
      ToolResultStructuralSchema.safeParse(fixture).success,
    );
  });
  it('does not treat provider structural acceptance as backend validity', () => {
    const hidden = {
      ...ok(),
      data: { ...ok().data, checks: [check('UNKNOWN')] },
    };
    expect(
      conforms(
        toProviderJsonSchema(ToolResultStructuralSchema) as JsonSchema,
        hidden,
      ),
    ).toBe(true);
    expect(ToolResultSchema.safeParse(hidden).success).toBe(false);
  });
  it('exports strict recommendation shape while enforcing claim references at backend', () => {
    const output = {
      caseRef: 'case_one',
      evidenceRefs: ['evidence_one'],
      recommendedOptionRef: null,
      summary: 'Evidence-backed explanation',
      claims: [{ text: 'Missing GPS', evidenceRefs: ['evidence_other'] }],
    };
    const schema = toProviderJsonSchema(
      AgentRecommendationStructuralSchema,
    ) as JsonSchema;
    expect(schema.additionalProperties).toBe(false);
    expect(conforms(schema, output)).toBe(true);
    expect(AgentRecommendationSchema.safeParse(output).success).toBe(false);
    const valid = {
      ...output,
      claims: [{ text: 'Missing GPS', evidenceRefs: ['evidence_one'] }],
    };
    expect(conforms(schema, valid)).toBe(
      AgentRecommendationSchema.safeParse(valid).success,
    );
  });
});
