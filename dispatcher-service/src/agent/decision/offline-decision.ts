import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  assertExecutionAuthority,
  authorizeRecommendation,
  authorizeToolCall,
  authorizeToolResult,
  type AgentExecutionContext,
} from '../contracts/agent-context';
import {
  AGENT_HARD_CAPS,
  assertSerializedByteLimit,
  type ConstraintCheckSchema,
  type ToolCallSchema,
  UtcTimestampSchema,
} from '../contracts/agent.schemas';
import {
  OFFLINE_EVIDENCE_MAX_AGE_MS,
  OFFLINE_MIN_REMAINING_MS,
  OFFLINE_ORDER_CHECKS,
  OFFLINE_PROPOSAL_TTL_MS,
  OFFLINE_SIMULATION_CHECKS,
  OFFLINE_SOURCE_CHECKS,
  OfflineDecisionInputSchema,
  OfflineDecisionResultSchema,
  OfflineDecisionSnapshotSchema,
  type OfflineDecisionReason,
  type OfflineDecisionResult,
} from '../contracts/offline-decision.schemas';

export interface OfflineDecisionClock {
  /** Future adapters must use trusted server time, never request/model time. */
  now(): string;
}

export function offlineSnapshotFingerprint(input: unknown): string {
  return fingerprint(OfflineDecisionSnapshotSchema.parse(input));
}

function fingerprint(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

const sameId = (left: string | null, right: string | null) =>
  left !== null && right !== null && left.toLowerCase() === right.toLowerCase();
type Check = z.infer<typeof ConstraintCheckSchema>;

function checkProblem(
  checks: Check[],
  required: readonly string[],
  availableEvidence: readonly string[],
): OfflineDecisionReason | null {
  if (
    checks.some(
      (check) =>
        !required.includes(check.code) ||
        !check.mandatory ||
        !check.evidenceRefs.length ||
        check.evidenceRefs.some((ref) => !availableEvidence.includes(ref)),
    ) ||
    new Set(checks.map((check) => check.code)).size !== checks.length
  )
    return 'EVIDENCE_INCONSISTENT';
  if (required.some((code) => !checks.some((check) => check.code === code)))
    return 'MANDATORY_CHECK_MISSING';
  if (checks.some((check) => check.result === 'UNKNOWN'))
    return 'MANDATORY_CHECK_UNKNOWN';
  return null;
}

/**
 * Pure policy over trusted normalized observations. No I/O, persistence or worker.
 * Supplied fingerprints bind observations; they do not authenticate upstream facts.
 */
export function decideOfflineDispatch(
  input: unknown,
  context: AgentExecutionContext,
  clock: OfflineDecisionClock,
): OfflineDecisionResult {
  const now = UtcTimestampSchema.parse(clock.now());
  const nowMs = Date.parse(now);
  assertExecutionAuthority(context, now);
  const parsed = OfflineDecisionInputSchema.parse(input);
  assertSerializedByteLimit(parsed, AGENT_HARD_CAPS.inputProjectionBytes);
  const { snapshot, investigation, simulation } = parsed;
  const { source, candidate } = snapshot;
  const entries = [
    ...investigation,
    ...(simulation ? [simulation.result] : []),
  ];
  const refs = entries.map((entry) => entry.evidenceRef);
  const policyCodes: readonly string[] = [
    ...OFFLINE_SOURCE_CHECKS,
    ...OFFLINE_ORDER_CHECKS,
    ...OFFLINE_SIMULATION_CHECKS,
  ];
  const partialResults = entries
    .map((entry) => entry.evidence.projection)
    .filter((result) => result.status === 'PARTIAL');
  const resultBase = {
    schemaVersion: 1 as const,
    caseRef: snapshot.caseRef,
    reasoningMode: 'DETERMINISTIC' as const,
    executionAuthority: false as const,
    persistent: false as const,
    requiresHumanApproval: true as const,
    liveInferenceGate: 'BLOCKED_LIVE_INFERENCE' as const,
    preparedAt: now,
    missingFields: [
      ...new Set(partialResults.flatMap((result) => result.missingFields)),
    ],
    unknownMandatoryConstraints: [
      ...new Set(
        partialResults.flatMap((result) => result.unknownMandatoryConstraints),
      ),
    ].filter((code) => policyCodes.includes(code)),
  };
  const stop = (
    reason: OfflineDecisionReason,
    kind: 'ADVISORY' | 'SKIPPED' = 'ADVISORY',
    evidenceRefs: string[] = [],
  ): OfflineDecisionResult =>
    OfflineDecisionResultSchema.parse({
      ...resultBase,
      kind,
      actionable: false,
      reason,
      evidenceRefs,
    });

  authorizeToolCall(
    context,
    {
      toolName: 'get_order_context',
      arguments: {
        caseRef: snapshot.caseRef,
        orderRefs: [snapshot.orderRef],
      },
    },
    now,
  );
  authorizeToolCall(
    context,
    {
      toolName: 'simulate_dispatch_options',
      arguments: {
        caseRef: snapshot.caseRef,
        candidateRefs: [candidate.candidateRef],
      },
    },
    now,
  );

  // Reject forged/cross-scope evidence even if a later eligibility branch skips.
  for (const entry of entries) {
    const evidence = entry.evidence;
    if (!context.references.evidenceRefs.includes(entry.evidenceRef))
      throw new Error('UNKNOWN_REFERENCE');
    if (
      !sameId(evidence.runId, context.run.runId) ||
      evidence.leaseToken !== context.run.leaseToken
    )
      throw new Error('EVIDENCE_SCOPE_MISMATCH');
    let call: z.infer<typeof ToolCallSchema>;
    switch (evidence.toolName) {
      case 'get_redispatch_case':
        call = {
          toolName: evidence.toolName,
          arguments: { caseRef: snapshot.caseRef },
        };
        break;
      case 'get_order_context':
        call = {
          toolName: evidence.toolName,
          arguments: {
            caseRef: snapshot.caseRef,
            orderRefs: [snapshot.orderRef],
          },
        };
        break;
      case 'simulate_dispatch_options':
        call = {
          toolName: evidence.toolName,
          arguments: {
            caseRef: snapshot.caseRef,
            candidateRefs: [candidate.candidateRef],
          },
        };
        break;
      default:
        return stop('EVIDENCE_INCONSISTENT');
    }
    authorizeToolResult(context, call, evidence.projection, now);
  }
  if (
    new Set(refs).size !== refs.length ||
    new Set(entries.map((entry) => entry.evidence.evidenceId.toLowerCase()))
      .size !== entries.length ||
    new Set(entries.map((entry) => entry.evidence.toolCallId.toLowerCase()))
      .size !== entries.length ||
    investigation.some(
      (entry) => entry.evidence.toolName === 'simulate_dispatch_options',
    ) ||
    (simulation &&
      simulation.result.evidence.toolName !== 'simulate_dispatch_options')
  )
    return stop('EVIDENCE_INCONSISTENT');

  const snapshotMs = Date.parse(snapshot.observedAt);
  if (snapshotMs > nowMs) return stop('EVIDENCE_INCONSISTENT');
  if (nowMs - snapshotMs >= OFFLINE_EVIDENCE_MAX_AGE_MS)
    return stop('EVIDENCE_STALE');
  const snapshotHash = offlineSnapshotFingerprint(snapshot);
  for (const { evidence, evidenceRef } of entries) {
    const observed = Date.parse(evidence.observedAt);
    const updated =
      evidence.sourceUpdatedAt === null
        ? null
        : Date.parse(evidence.sourceUpdatedAt);
    if (updated === null) return stop('EVIDENCE_MISSING');
    if (observed > nowMs || updated > observed || observed < snapshotMs)
      return stop('EVIDENCE_INCONSISTENT');
    if (nowMs - observed >= OFFLINE_EVIDENCE_MAX_AGE_MS)
      return stop('EVIDENCE_STALE');
    if (
      evidence.inputFingerprint !== snapshotHash ||
      evidence.outputFingerprint !== fingerprint(evidence.projection) ||
      evidence.durationMs >
        (evidence.toolName === 'simulate_dispatch_options'
          ? AGENT_HARD_CAPS.simulationTimeoutMs
          : AGENT_HARD_CAPS.readTimeoutMs) ||
      evidence.projection.evidenceRefs.length !== 1 ||
      evidence.projection.evidenceRefs[0] !== evidenceRef ||
      (evidence.projection.status === 'PARTIAL' &&
        evidence.projection.unknownMandatoryConstraints.some(
          (code) => !policyCodes.includes(code),
        )) ||
      (evidence.toolName !== 'simulate_dispatch_options' &&
        observed !== snapshotMs)
    )
      return stop('EVIDENCE_INCONSISTENT');
  }

  const unit = snapshot.selectedUnits[0];
  if (
    snapshot.selectedUnits.length !== 1 ||
    !unit ||
    unit.legacyWholeOrder ||
    snapshot.taskKind !== 'OUTBOUND' ||
    candidate.kind !== 'NEW_MANIFEST'
  )
    return stop('OUT_OF_SCOPE');
  if (!sameId(unit.parentOrderId, snapshot.parentOrderId))
    return stop('EVIDENCE_INCONSISTENT');
  if (
    source.status === null ||
    source.offerResolution === null ||
    source.offerAttempt === null ||
    source.maxRedispatchAttempts === null ||
    source.driverId === null ||
    source.vehicleId === null ||
    source.excludedDriverIds === null ||
    source.excludedVehicleIds === null ||
    candidate.driverId === null ||
    candidate.vehicleId === null
  )
    return stop('SOURCE_INCOMPLETE');
  // Same arithmetic as the source; never substitute runtime fallback configuration.
  if (source.offerAttempt + 1 <= source.maxRedispatchAttempts + 1)
    return stop('EVIDENCE_INCONSISTENT');

  const caseEntry = investigation.find(
    (entry) => entry.evidence.toolName === 'get_redispatch_case',
  );
  const orderEntry = investigation.find(
    (entry) => entry.evidence.toolName === 'get_order_context',
  );
  if (!caseEntry || !orderEntry) return stop('EVIDENCE_MISSING');
  const caseResult = caseEntry.evidence.projection;
  const orderResult = orderEntry.evidence.projection;
  if (caseResult.status === 'ERROR' || orderResult.status === 'ERROR')
    return stop('EVIDENCE_MISSING');
  if (
    caseResult.data.toolName !== 'get_redispatch_case' ||
    orderResult.data.toolName !== 'get_order_context'
  )
    return stop('EVIDENCE_INCONSISTENT');
  if (
    caseResult.data.offerAttempt !== source.offerAttempt ||
    caseResult.data.maxRedispatchAttempts !== source.maxRedispatchAttempts ||
    caseResult.data.orderRefs.length !== 1 ||
    caseResult.data.orderRefs[0] !== snapshot.orderRef ||
    orderResult.data.orders.length !== 1 ||
    orderResult.data.orders[0].orderRef !== snapshot.orderRef ||
    !caseResult.evidenceRefs.includes(caseEntry.evidenceRef) ||
    !orderResult.evidenceRefs.includes(orderEntry.evidenceRef)
  )
    return stop('EVIDENCE_INCONSISTENT');
  const order = orderResult.data.orders[0];
  if (order.serviceType !== 'STANDARD') return stop('OUT_OF_SCOPE');
  const caseChecks = caseResult.data.checks;
  const orderChecks = [...orderResult.data.checks, ...order.checks];
  for (const [checks, required, ownRef] of [
    [caseChecks, OFFLINE_SOURCE_CHECKS, caseEntry.evidenceRef],
    [orderChecks, OFFLINE_ORDER_CHECKS, orderEntry.evidenceRef],
  ] as const) {
    const problem = checkProblem(checks, required, [ownRef]);
    if (problem)
      return stop(problem, 'ADVISORY', [
        caseEntry.evidenceRef,
        orderEntry.evidenceRef,
      ]);
  }
  const excluded =
    sameId(candidate.driverId, source.driverId) ||
    sameId(candidate.vehicleId, source.vehicleId) ||
    source.excludedDriverIds.some((id) => sameId(id, candidate.driverId)) ||
    source.excludedVehicleIds.some((id) => sameId(id, candidate.vehicleId));
  const targetCheck = caseChecks.find(
    (check) => check.code === 'SOURCE_TARGET_ALLOWED',
  )!;
  if (
    caseChecks.find((check) => check.code === 'SOURCE_EXHAUSTED')!.result !==
    'PASS'
  )
    return stop('EVIDENCE_INCONSISTENT');
  // A normalized exclusion match alone proves this candidate cannot be offered.
  if (excluded)
    return stop('SOURCE_TARGET_EXCLUDED', 'SKIPPED', [caseEntry.evidenceRef]);
  if (targetCheck.result !== 'PASS') return stop('EVIDENCE_INCONSISTENT');
  const investigationRefs = [caseEntry.evidenceRef, orderEntry.evidenceRef];
  if (order.eligible === 'NO')
    return stop('ORDER_INELIGIBLE', 'SKIPPED', investigationRefs);
  const failed = orderChecks.find((check) => check.result === 'FAIL');
  if (failed) {
    const reason = `${failed.code}_FAILED` as OfflineDecisionReason;
    return stop(reason, 'SKIPPED', investigationRefs);
  }
  if (
    order.eligible !== 'YES' ||
    caseResult.status !== 'OK' ||
    orderResult.status !== 'OK'
  )
    return stop('MANDATORY_CHECK_UNKNOWN', 'ADVISORY', investigationRefs);
  if (!simulation)
    return stop('SIMULATION_MISSING', 'ADVISORY', investigationRefs);
  const simulationResult = simulation.result.evidence.projection;
  if (simulationResult.status === 'ERROR')
    return stop('SIMULATION_UNVERIFIED', 'ADVISORY', investigationRefs);
  if (simulationResult.data.toolName !== 'simulate_dispatch_options')
    return stop('EVIDENCE_INCONSISTENT');
  const option = simulationResult.data.options[0];
  const covered = simulation.coveredUnits[0];
  if (
    simulation.snapshotFingerprint !== snapshotHash ||
    simulation.candidate.candidateRef !== candidate.candidateRef ||
    simulation.candidate.kind !== candidate.kind ||
    !sameId(simulation.candidate.driverId, candidate.driverId) ||
    !sameId(simulation.candidate.vehicleId, candidate.vehicleId) ||
    simulation.offerCount !== 1 ||
    simulationResult.data.options.length !== 1 ||
    !option ||
    option.candidateRef !== candidate.candidateRef ||
    option.kind !== 'NEW_MANIFEST' ||
    simulation.coveredUnits.length !== 1 ||
    !covered ||
    covered.legacyWholeOrder ||
    !sameId(covered.parentOrderId, unit.parentOrderId) ||
    !sameId(covered.shipmentUnitId, unit.shipmentUnitId) ||
    simulation.remainingUnits.length !== 0
  )
    return stop('SIMULATION_SCOPE_MISMATCH');
  const started = Date.parse(simulation.simulationStartedAt);
  const completed = Date.parse(simulation.simulationCompletedAt);
  if (
    started < snapshotMs ||
    completed < started ||
    completed > nowMs ||
    completed - started > AGENT_HARD_CAPS.simulationTimeoutMs ||
    Date.parse(simulation.result.evidence.observedAt) !== completed ||
    !simulationResult.evidenceRefs.includes(simulation.result.evidenceRef)
  )
    return stop('EVIDENCE_INCONSISTENT');
  const simulationChecks = [...simulationResult.data.checks, ...option.checks];
  const problem = checkProblem(simulationChecks, OFFLINE_SIMULATION_CHECKS, [
    simulation.result.evidenceRef,
  ]);
  if (problem) return stop(problem, 'ADVISORY', refs);
  if (option.quality !== 'VERIFIED' || simulationResult.status !== 'OK')
    return stop('SIMULATION_UNVERIFIED', 'ADVISORY', refs);
  if (
    !option.feasible ||
    simulationChecks.some((check) => check.result !== 'PASS')
  )
    return stop('SIMULATION_INFEASIBLE', 'ADVISORY', refs);
  if (
    option.metrics.totalDistanceKm === null ||
    option.metrics.estimatedMinutes === null ||
    option.metrics.weightKg === null ||
    option.metrics.volumeCbm === null
  )
    return stop('SIMULATION_INCOMPLETE', 'ADVISORY', refs);
  const preparedAt = UtcTimestampSchema.parse(clock.now());
  const preparedMs = Date.parse(preparedAt);
  if (preparedMs < nowMs) throw new Error('INVALID_EXECUTION_CLOCK');
  assertExecutionAuthority(context, preparedAt);
  resultBase.preparedAt = preparedAt;
  if (
    entries.some(
      ({ evidence }) =>
        preparedMs - Date.parse(evidence.observedAt) >=
        OFFLINE_EVIDENCE_MAX_AGE_MS,
    )
  )
    return stop('EVIDENCE_STALE', 'ADVISORY', refs);
  const expiresMs = completed + OFFLINE_PROPOSAL_TTL_MS;
  if (expiresMs - preparedMs < OFFLINE_MIN_REMAINING_MS)
    return stop('INSUFFICIENT_TTL', 'ADVISORY', refs);
  const recommendation = authorizeRecommendation(
    context,
    {
      caseRef: snapshot.caseRef,
      evidenceRefs: refs,
      recommendedOptionRef: option.optionRef,
      summary: 'One verified option is available for dispatcher review.',
      claims: [
        {
          text: 'The supplied option covers the selected unit and passes the required checks.',
          evidenceRefs: refs,
        },
      ],
    },
    preparedAt,
  );
  return OfflineDecisionResultSchema.parse({
    ...resultBase,
    kind: 'PROPOSAL_DRAFT',
    actionable: true,
    evidenceRefs: refs,
    simulationCompletedAt: simulation.simulationCompletedAt,
    expiresAt: new Date(expiresMs).toISOString(),
    option: { ...option, checks: simulationChecks },
    recommendation,
  });
}
