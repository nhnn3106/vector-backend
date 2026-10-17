import { z } from 'zod';

export const AGENT_HARD_CAPS = Object.freeze({
  toolExecutions: 8,
  toolProjectionBytes: 8192,
  inputProjectionBytes: 49152,
  infrastructureAttempts: 3,
  modelAttempts: 4,
  runTimeoutMs: 90000,
  leaseMs: 120000,
  heartbeatMs: 20000,
  modelTimeoutMs: 20000,
  readTimeoutMs: 3000,
  simulationTimeoutMs: 10000,
  dailyQuota: 30,
  proactiveQuota: 20,
  reactiveQuota: 10,
  attemptsPerMinute: 10,
});

export const UuidSchema = z.uuid();
export const UtcTimestampSchema = z.iso.datetime();
export const LeaseTokenSchema = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine(
    (value) =>
      /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n,
    'Invalid lease token',
  );
const LeaseVersionSchema = z.union([z.literal('0'), LeaseTokenSchema]);
export const FingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const CodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/);
const reference = <T extends string>(kind: T) =>
  z.string().regex(new RegExp(`^${kind}_[A-Za-z0-9]{1,64}$`));
export const CaseReferenceSchema = reference('case');
export const OrderReferenceSchema = reference('order');
export const CandidateReferenceSchema = reference('candidate');
export const OptionReferenceSchema = reference('option');
export const EvidenceReferenceSchema = reference('evidence');
export const AgentReferenceSchema = z.union([
  CaseReferenceSchema,
  OrderReferenceSchema,
  CandidateReferenceSchema,
  OptionReferenceSchema,
  EvidenceReferenceSchema,
]);
export const uniqueArray = <T extends z.ZodType>(schema: T, max: number) =>
  z
    .array(schema)
    .max(max)
    .refine(
      (values) => new Set(values).size === values.length,
      'Duplicate references',
    );

export const UnitRefSchema = z
  .strictObject({
    parentOrderId: UuidSchema,
    shipmentUnitId: UuidSchema.nullable(),
    legacyWholeOrder: z.boolean(),
  })
  .refine(
    (value) => value.legacyWholeOrder === (value.shipmentUnitId === null),
    'Legacy identity must match the unit reference',
  );

export const AgentRunStatusSchema = z.enum([
  'QUEUED',
  'RUNNING',
  'RETRY_WAIT',
  'SUCCEEDED',
  'SKIPPED',
  'FAILED',
  'TIMED_OUT',
]);
export const AgentPhaseSchema = z.enum([
  'VALIDATING',
  'INVESTIGATING',
  'SIMULATING',
  'RECOMMENDING',
  'PERSISTING',
]);
const terminalStates = new Set(['SUCCEEDED', 'SKIPPED', 'FAILED', 'TIMED_OUT']);
export const AgentRunSnapshotSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    policyVersion: z.string().regex(/^[a-zA-Z0-9.-]{1,64}$/),
    runId: UuidSchema,
    caseId: UuidSchema,
    generation: z.int().min(0),
    trigger: z.enum(['PROACTIVE', 'REACTIVE', 'SMOKE']),
    status: AgentRunStatusSchema,
    phase: AgentPhaseSchema.nullable(),
    outcome: z.enum(['PROPOSAL', 'ADVISORY', 'NONE']),
    reasoningMode: z.enum(['LLM', 'DETERMINISTIC']),
    infrastructureAttempts: z.int().min(0).max(3),
    modelHttpAttempts: z.int().min(0).max(4),
    toolExecutions: z.int().min(0).max(8),
    leaseVersion: LeaseVersionSchema,
    leaseOwner: UuidSchema.nullable(),
    leaseToken: LeaseTokenSchema.nullable(),
    leaseExpiresAt: UtcTimestampSchema.nullable(),
    heartbeatAt: UtcTimestampSchema.nullable(),
    createdAt: UtcTimestampSchema,
    executionStartedAt: UtcTimestampSchema.nullable(),
    runDeadlineAt: UtcTimestampSchema.nullable(),
    nextAttemptAt: UtcTimestampSchema.nullable(),
    finishedAt: UtcTimestampSchema.nullable(),
    errorCode: CodeSchema.nullable(),
  })
  .superRefine((run, ctx) => {
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', message });
    const ownership = [
      run.leaseOwner,
      run.leaseToken,
      run.leaseExpiresAt,
      run.heartbeatAt,
    ];
    const activeLease = ownership.every((value) => value !== null);
    const noLease = ownership.every((value) => value === null);
    if (!activeLease && !noLease) issue('Lease ownership must be complete');
    const started =
      run.executionStartedAt !== null && run.runDeadlineAt !== null;
    if ((run.executionStartedAt === null) !== (run.runDeadlineAt === null))
      issue('Incomplete execution clock');
    if (started) {
      const start = Date.parse(run.executionStartedAt!);
      const deadline = Date.parse(run.runDeadlineAt!);
      if (
        start < Date.parse(run.createdAt) ||
        deadline <= start ||
        deadline - start > 90000
      )
        issue('Invalid execution deadline');
      if (run.finishedAt && Date.parse(run.finishedAt) < start)
        issue('Finish precedes execution');
      if (
        activeLease &&
        (Date.parse(run.heartbeatAt!) < start ||
          Date.parse(run.heartbeatAt!) >= deadline ||
          Date.parse(run.leaseExpiresAt!) <= Date.parse(run.heartbeatAt!) ||
          Date.parse(run.leaseExpiresAt!) - Date.parse(run.heartbeatAt!) >
            120000)
      )
        issue('Invalid heartbeat or lease duration');
    }
    if (run.leaseToken && run.leaseToken !== run.leaseVersion)
      issue('Lease token must match fencing version');
    if (
      run.status === 'RUNNING' &&
      (!started ||
        !activeLease ||
        !run.phase ||
        run.infrastructureAttempts < 1 ||
        run.leaseVersion === '0' ||
        run.nextAttemptAt !== null)
    )
      issue('RUNNING requires a claimed execution');
    if (
      run.status === 'QUEUED' &&
      (!noLease ||
        started ||
        run.phase !== null ||
        run.leaseVersion !== '0' ||
        run.infrastructureAttempts !== 0 ||
        run.modelHttpAttempts !== 0 ||
        run.toolExecutions !== 0 ||
        run.nextAttemptAt !== null)
    )
      issue('QUEUED cannot contain execution state');
    if (
      run.status === 'RETRY_WAIT' &&
      (!started ||
        !noLease ||
        !run.nextAttemptAt ||
        run.phase !== null ||
        run.infrastructureAttempts < 1 ||
        run.infrastructureAttempts >= 3 ||
        run.leaseVersion === '0' ||
        !run.errorCode ||
        Date.parse(run.nextAttemptAt) < Date.parse(run.executionStartedAt!) ||
        Date.parse(run.nextAttemptAt) >= Date.parse(run.runDeadlineAt!))
    )
      issue(
        'RETRY_WAIT must relinquish ownership and retry before the original deadline',
      );
    const terminal = terminalStates.has(run.status);
    if (terminal !== (run.finishedAt !== null))
      issue('Terminal status must match finish time');
    if (
      terminal &&
      (!noLease || run.phase !== null || run.nextAttemptAt !== null)
    )
      issue('Terminal runs cannot hold an active lease or retry');
    if (
      run.finishedAt &&
      Date.parse(run.finishedAt) < Date.parse(run.createdAt)
    )
      issue('Finish precedes creation');
    if (['SUCCEEDED', 'TIMED_OUT'].includes(run.status) && !started)
      issue('Execution clock required');
    if (
      run.status === 'TIMED_OUT' &&
      run.runDeadlineAt &&
      run.finishedAt &&
      Date.parse(run.finishedAt) < Date.parse(run.runDeadlineAt)
    )
      issue('Deadline has not elapsed');
    if (run.status !== 'SUCCEEDED' && run.outcome !== 'NONE')
      issue('Only successful runs may have output');
    if (
      run.status === 'SUCCEEDED' &&
      run.finishedAt &&
      run.runDeadlineAt &&
      Date.parse(run.finishedAt) >= Date.parse(run.runDeadlineAt)
    )
      issue('Successful output must precede the execution deadline');
  });
export type AgentRunSnapshot = z.infer<typeof AgentRunSnapshotSchema>;

export function validateRunTransition(
  previousInput: unknown,
  nextInput: unknown,
): AgentRunSnapshot {
  const previous = AgentRunSnapshotSchema.parse(previousInput);
  const next = AgentRunSnapshotSchema.parse(nextInput);
  const allowed: Record<AgentRunSnapshot['status'], string[]> = {
    QUEUED: ['RUNNING', 'SKIPPED', 'FAILED'],
    RUNNING: [
      'RUNNING',
      'RETRY_WAIT',
      'SUCCEEDED',
      'SKIPPED',
      'FAILED',
      'TIMED_OUT',
    ],
    RETRY_WAIT: ['RUNNING', 'FAILED', 'TIMED_OUT'],
    SUCCEEDED: [],
    SKIPPED: [],
    FAILED: [],
    TIMED_OUT: [],
  };
  if (!allowed[previous.status].includes(next.status))
    throw new Error('INVALID_RUN_TRANSITION');
  if (
    next.status === 'SUCCEEDED' &&
    previous.leaseExpiresAt &&
    next.finishedAt &&
    Date.parse(next.finishedAt) >= Date.parse(previous.leaseExpiresAt)
  )
    throw new Error('LEASE_LOST');
  for (const key of [
    'runId',
    'caseId',
    'generation',
    'createdAt',
    'trigger',
    'policyVersion',
  ] as const)
    if (previous[key] !== next[key]) throw new Error('RUN_IDENTITY_CHANGED');
  if (
    previous.executionStartedAt !== null &&
    (previous.executionStartedAt !== next.executionStartedAt ||
      previous.runDeadlineAt !== next.runDeadlineAt)
  )
    throw new Error('RUN_DEADLINE_CHANGED');
  for (const key of [
    'modelHttpAttempts',
    'toolExecutions',
    'infrastructureAttempts',
  ] as const)
    if (next[key] < previous[key]) throw new Error('RUN_COUNTER_RESET');
  const newClaim = previous.status !== 'RUNNING' && next.status === 'RUNNING';
  if (newClaim) {
    if (
      BigInt(next.leaseVersion) !== BigInt(previous.leaseVersion) + 1n ||
      next.infrastructureAttempts !== previous.infrastructureAttempts + 1
    )
      throw new Error('INVALID_LEASE_CLAIM');
    if (
      previous.status === 'RETRY_WAIT' &&
      Date.parse(next.heartbeatAt!) < Date.parse(previous.nextAttemptAt!)
    )
      throw new Error('RETRY_NOT_DUE');
  } else if (
    next.leaseVersion !== previous.leaseVersion ||
    next.infrastructureAttempts !== previous.infrastructureAttempts
  )
    throw new Error('INVALID_LEASE_CHANGE');
  if (
    previous.status === 'RUNNING' &&
    next.status === 'RUNNING' &&
    (previous.leaseOwner !== next.leaseOwner ||
      previous.leaseToken !== next.leaseToken ||
      Date.parse(next.heartbeatAt!) < Date.parse(previous.heartbeatAt!))
  )
    throw new Error('INVALID_HEARTBEAT');
  return next;
}

export const AgentToolNameSchema = z.enum([
  'get_redispatch_case',
  'get_order_context',
  'find_dispatch_candidates',
  'get_dispatch_constraints',
  'simulate_dispatch_options',
]);
export const ToolCallSchema = z.discriminatedUnion('toolName', [
  z.strictObject({
    toolName: z.literal('get_redispatch_case'),
    arguments: z.strictObject({ caseRef: CaseReferenceSchema }),
  }),
  z.strictObject({
    toolName: z.literal('get_order_context'),
    arguments: z.strictObject({
      caseRef: CaseReferenceSchema,
      orderRefs: uniqueArray(OrderReferenceSchema, 100).min(1),
    }),
  }),
  z.strictObject({
    toolName: z.literal('find_dispatch_candidates'),
    arguments: z.strictObject({ caseRef: CaseReferenceSchema }),
  }),
  z.strictObject({
    toolName: z.literal('get_dispatch_constraints'),
    arguments: z.strictObject({
      caseRef: CaseReferenceSchema,
      candidateRefs: uniqueArray(CandidateReferenceSchema, 3).min(1),
    }),
  }),
  z.strictObject({
    toolName: z.literal('simulate_dispatch_options'),
    arguments: z.strictObject({
      caseRef: CaseReferenceSchema,
      candidateRefs: uniqueArray(CandidateReferenceSchema, 3).min(1),
    }),
  }),
]);

export const ConstraintCheckSchema = z.strictObject({
  code: CodeSchema,
  result: z.enum(['PASS', 'FAIL', 'UNKNOWN']),
  mandatory: z.boolean(),
  evidenceRefs: uniqueArray(EvidenceReferenceSchema, 100),
});
const MetricsSchema = z.strictObject({
  totalDistanceKm: z.number().nonnegative().nullable(),
  estimatedMinutes: z.number().nonnegative().nullable(),
  additionalDistanceKm: z.number().nonnegative().nullable(),
  additionalMinutes: z.number().nonnegative().nullable(),
  maxOldDeliveryDelayMin: z.number().nonnegative().nullable(),
  weightKg: z.number().nonnegative().nullable(),
  volumeCbm: z.number().nonnegative().nullable(),
});
const QualitySchema = z.enum(['VERIFIED', 'STALE', 'DEGRADED', 'UNKNOWN']);
export const SimulationOptionProjectionSchema = z
  .strictObject({
    optionRef: OptionReferenceSchema,
    candidateRef: CandidateReferenceSchema,
    kind: z.enum(['NEW_MANIFEST', 'ADDON']),
    feasible: z.boolean(),
    metrics: MetricsSchema,
    quality: QualitySchema,
    checks: z.array(ConstraintCheckSchema).max(100),
  })
  .superRefine((option, ctx) => {
    if (
      option.feasible &&
      (option.quality !== 'VERIFIED' ||
        !option.checks.some((check) => check.mandatory) ||
        option.checks.some(
          (check) => check.mandatory && check.result !== 'PASS',
        ) ||
        option.metrics.totalDistanceKm === null ||
        option.metrics.estimatedMinutes === null)
    )
      ctx.addIssue({
        code: 'custom',
        message:
          'Feasible options require verified mandatory evidence and route metrics',
      });
  });
export const SanitizedToolDataSchema = z.discriminatedUnion('toolName', [
  z.strictObject({
    toolName: z.literal('get_redispatch_case'),
    caseRef: CaseReferenceSchema,
    offerAttempt: z.int().positive(),
    maxRedispatchAttempts: z.int().positive(),
    orderRefs: uniqueArray(OrderReferenceSchema, 100),
    checks: z.array(ConstraintCheckSchema).max(100),
  }),
  z.strictObject({
    toolName: z.literal('get_order_context'),
    caseRef: CaseReferenceSchema,
    orders: z
      .array(
        z.strictObject({
          orderRef: OrderReferenceSchema,
          serviceType: z.enum(['STANDARD', 'EXPRESS']),
          eligible: z.enum(['YES', 'NO', 'UNKNOWN']),
          checks: z.array(ConstraintCheckSchema).max(100),
        }),
      )
      .max(100),
    checks: z.array(ConstraintCheckSchema).max(100),
  }),
  z.strictObject({
    toolName: z.literal('find_dispatch_candidates'),
    caseRef: CaseReferenceSchema,
    candidateRefs: uniqueArray(CandidateReferenceSchema, 100),
    quality: QualitySchema,
    eliminationReasons: uniqueArray(CodeSchema, 100),
    checks: z.array(ConstraintCheckSchema).max(100),
  }),
  z.strictObject({
    toolName: z.literal('get_dispatch_constraints'),
    caseRef: CaseReferenceSchema,
    candidateRefs: uniqueArray(CandidateReferenceSchema, 3),
    checks: z.array(ConstraintCheckSchema).max(100),
  }),
  z.strictObject({
    toolName: z.literal('simulate_dispatch_options'),
    caseRef: CaseReferenceSchema,
    options: z.array(SimulationOptionProjectionSchema).max(3),
    checks: z.array(ConstraintCheckSchema).max(100),
  }),
]);
const ErrorSchema = z.strictObject({
  code: CodeSchema,
  retryable: z.boolean(),
});
const resultCommon = {
  schemaVersion: z.literal(1),
  toolCallId: UuidSchema,
  evidenceRefs: uniqueArray(EvidenceReferenceSchema, 100),
};
export const ToolResultStructuralSchema = z.discriminatedUnion('status', [
  z.strictObject({
    ...resultCommon,
    status: z.literal('OK'),
    data: SanitizedToolDataSchema,
  }),
  z.strictObject({
    ...resultCommon,
    status: z.literal('PARTIAL'),
    data: SanitizedToolDataSchema,
    missingFields: uniqueArray(
      z.enum([
        'ORDER_STATE',
        'UNIT_STATE',
        'FLEET_STATE',
        'LOCATION',
        'ROUTING_METADATA',
        'METRICS',
      ]),
      6,
    ),
    unknownMandatoryConstraints: uniqueArray(CodeSchema, 100),
  }),
  z.strictObject({
    ...resultCommon,
    status: z.literal('ERROR'),
    toolName: AgentToolNameSchema,
    error: ErrorSchema,
  }),
]);

function unknownMandatoryCodes(
  data: z.infer<typeof SanitizedToolDataSchema>,
): string[] {
  const checks = [...data.checks];
  if (data.toolName === 'get_order_context')
    checks.push(...data.orders.flatMap((order) => order.checks));
  if (data.toolName === 'simulate_dispatch_options')
    checks.push(...data.options.flatMap((option) => option.checks));
  return [
    ...new Set(
      checks
        .filter((check) => check.mandatory && check.result === 'UNKNOWN')
        .map((check) => check.code),
    ),
  ];
}
function missingSimulationFacts(
  data: z.infer<typeof SanitizedToolDataSchema>,
): boolean {
  return (
    data.toolName === 'simulate_dispatch_options' &&
    data.options.some(
      (option) =>
        option.quality === 'UNKNOWN' ||
        option.metrics.totalDistanceKm === null ||
        option.metrics.estimatedMinutes === null,
    )
  );
}
export function serializedUtf8Bytes(value: unknown): number {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error('INVALID_JSON_PAYLOAD');
  return Buffer.byteLength(json, 'utf8');
}
export function assertSerializedByteLimit(value: unknown, limit: number): void {
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new Error('INVALID_BYTE_LIMIT');
  if (serializedUtf8Bytes(value) > limit)
    throw new Error('PROJECTION_TOO_LARGE');
}
export const ToolResultSchema = ToolResultStructuralSchema.superRefine(
  (result, ctx) => {
    if (serializedUtf8Bytes(result) > AGENT_HARD_CAPS.toolProjectionBytes)
      ctx.addIssue({ code: 'custom', message: 'PROJECTION_TOO_LARGE' });
    if (result.status === 'ERROR') return;
    const unknown = unknownMandatoryCodes(result.data);
    const hasMissingFacts =
      missingSimulationFacts(result.data) ||
      (result.data.toolName === 'get_order_context' &&
        result.data.orders.some((order) => order.eligible === 'UNKNOWN'));
    const missingQuality =
      result.data.toolName === 'find_dispatch_candidates' &&
      result.data.quality === 'UNKNOWN';
    if (
      result.status === 'OK' &&
      (unknown.length || hasMissingFacts || missingQuality)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'OK cannot hide incomplete mandatory facts',
      });
    if (result.status === 'PARTIAL') {
      if (
        !result.missingFields.length &&
        !result.unknownMandatoryConstraints.length
      )
        ctx.addIssue({
          code: 'custom',
          message: 'PARTIAL requires explicit missing information',
        });
      if (
        unknown.some(
          (code) => !result.unknownMandatoryConstraints.includes(code),
        )
      )
        ctx.addIssue({
          code: 'custom',
          message: 'Undeclared unknown mandatory constraint',
        });
      if ((hasMissingFacts || missingQuality) && !result.missingFields.length)
        ctx.addIssue({
          code: 'custom',
          message: 'Missing facts must be declared',
        });
    }
  },
);
export const SanitizedProjectionSchema = ToolResultSchema;
export const ToolEvidenceSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    evidenceId: UuidSchema,
    runId: UuidSchema,
    toolCallId: UuidSchema,
    toolName: AgentToolNameSchema,
    leaseToken: LeaseTokenSchema,
    observedAt: UtcTimestampSchema,
    sourceUpdatedAt: UtcTimestampSchema.nullable(),
    inputFingerprint: FingerprintSchema,
    outputFingerprint: FingerprintSchema,
    redactionVersion: z.literal(1),
    durationMs: z.int().min(0),
    projection: ToolResultSchema,
  })
  .superRefine((evidence, ctx) => {
    const result = evidence.projection;
    const name =
      result.status === 'ERROR' ? result.toolName : result.data.toolName;
    if (evidence.toolName !== name || evidence.toolCallId !== result.toolCallId)
      ctx.addIssue({
        code: 'custom',
        message: 'Evidence must match its tool invocation',
      });
  });
export const AgentRecommendationStructuralSchema = z.strictObject({
  caseRef: CaseReferenceSchema,
  evidenceRefs: uniqueArray(EvidenceReferenceSchema, 100),
  recommendedOptionRef: OptionReferenceSchema.nullable(),
  summary: z.string().max(2000),
  claims: z
    .array(
      z.strictObject({
        text: z.string().min(1).max(500),
        evidenceRefs: uniqueArray(EvidenceReferenceSchema, 100).min(1),
      }),
    )
    .max(20),
});
export const AgentRecommendationSchema =
  AgentRecommendationStructuralSchema.superRefine((value, ctx) => {
    if (value.recommendedOptionRef !== null && value.evidenceRefs.length === 0)
      ctx.addIssue({
        code: 'custom',
        message: 'A recommendation requires evidence',
      });
    if (
      value.claims.some((claim) =>
        claim.evidenceRefs.some((ref) => !value.evidenceRefs.includes(ref)),
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Claim references must be declared in the recommendation',
      });
  });
export const AgentModelInputSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    caseRef: CaseReferenceSchema,
    projections: z.array(ToolResultSchema).max(8),
    options: z.array(SimulationOptionProjectionSchema).max(3),
  })
  .superRefine((value, ctx) => {
    if (serializedUtf8Bytes(value) > AGENT_HARD_CAPS.inputProjectionBytes)
      ctx.addIssue({ code: 'custom', message: 'INPUT_PROJECTION_TOO_LARGE' });
    if (
      new Set(value.options.map((option) => option.optionRef)).size !==
      value.options.length
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate option references' });
  });
export const ProviderPrivacyPolicySchema = z.strictObject({
  require_parameters: z.literal(true),
  data_collection: z.literal('deny'),
  zdr: z.literal(true),
});

/** Provider schemas describe structure; backend refinements and authorization remain mandatory. */
export function toProviderJsonSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, {
    target: 'draft-07',
    unrepresentable: 'throw',
  });
}
