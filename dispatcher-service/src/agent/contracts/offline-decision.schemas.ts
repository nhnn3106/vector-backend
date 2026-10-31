import { z } from 'zod';
import { DispatchReasoningResultSchema } from './dispatch-reasoning.schemas';
import {
  VrpSimulationSummarySchema,
  MultiVehicleSplitSummarySchema,
} from './vrp-proposal.schemas';
import { RedispatchExhaustedEventStructuralSchema } from './agent-events';
import { CascadingRejectionAdvisorySchema } from './cascading-rejection-advisory.schemas';
import {
  AgentRecommendationSchema,
  CandidateReferenceSchema,
  CaseReferenceSchema,
  EvidenceReferenceSchema,
  FingerprintSchema,
  OrderReferenceSchema,
  SimulationOptionProjectionSchema,
  ToolEvidenceSchema,
  ToolResultStructuralSchema,
  UnitRefSchema,
  UuidSchema,
  UtcTimestampSchema,
  uniqueArray,
} from './agent.schemas';

// These are slice policy codes, not names of existing service methods or DB fields.
export const OFFLINE_SOURCE_CHECKS = [
  'SOURCE_EXHAUSTED',
  'SOURCE_TARGET_ALLOWED',
] as const;
export const OFFLINE_ORDER_CHECKS = [
  'PAYMENT_CLEAR',
  'NOT_CANCELED',
  'NOT_PICKED_UP',
  'RESERVATION_CLEAR',
] as const;
export const OFFLINE_SIMULATION_CHECKS = [
  'FLEET_ELIGIBLE',
  'PAIRING_VALID',
  'LOCATION_FRESH',
  'CAPACITY_FIT',
  'PACKING_FIT',
  'ROUTING_VERIFIED',
  'UNIT_COVERAGE',
] as const;
export const OFFLINE_PROPOSAL_TTL_MS = 120_000;
export const OFFLINE_MIN_REMAINING_MS = 30_000;
// Conservative offline freshness ceiling; adapters must still verify live state.
export const OFFLINE_EVIDENCE_MAX_AGE_MS = OFFLINE_PROPOSAL_TTL_MS;

/** Private normalized facts supplied by a trusted adapter, never model/client input. */
export const OfflineDecisionSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  caseRef: CaseReferenceSchema,
  orderRef: OrderReferenceSchema,
  parentOrderId: UuidSchema,
  observedAt: UtcTimestampSchema,
  source: z.strictObject({
    manifestId: UuidSchema,
    status: z.literal('REJECTED').nullable(),
    offerResolution: z
      .enum(['RETRY_EXHAUSTED', 'NO_SINGLE_VEHICLE_CAPACITY'])
      .nullable(),
    offerAttempt:
      RedispatchExhaustedEventStructuralSchema.shape.offerAttempt.nullable(),
    maxRedispatchAttempts:
      RedispatchExhaustedEventStructuralSchema.shape.maxRedispatchAttempts.nullable(),
    driverId: UuidSchema.nullable(),
    vehicleId: UuidSchema.nullable(),
    excludedDriverIds: uniqueArray(UuidSchema, 100).nullable(),
    excludedVehicleIds: uniqueArray(UuidSchema, 100).nullable(),
  }),
  selectedUnits: z.array(UnitRefSchema).max(100),
  taskKind: z.enum(['OUTBOUND', 'RETURN', 'HANDOFF', 'UNKNOWN']),
  candidate: z.strictObject({
    candidateRef: CandidateReferenceSchema,
    kind: SimulationOptionProjectionSchema.shape.kind,
    driverId: UuidSchema.nullable(),
    vehicleId: UuidSchema.nullable(),
  }),
});

export const OfflineEvidenceEntrySchema = z.strictObject({
  evidenceRef: EvidenceReferenceSchema,
  evidence: ToolEvidenceSchema,
});

export const OfflineSuppliedSimulationSchema = z.strictObject({
  snapshotFingerprint: FingerprintSchema,
  candidate: OfflineDecisionSnapshotSchema.shape.candidate,
  coveredUnits: z.array(UnitRefSchema).max(100),
  remainingUnits: z.array(UnitRefSchema).max(100),
  offerCount: z.int().nonnegative().max(100),
  simulationStartedAt: UtcTimestampSchema,
  simulationCompletedAt: UtcTimestampSchema,
  result: OfflineEvidenceEntrySchema,
});

export const OfflineDecisionInputSchema = z.strictObject({
  snapshot: OfflineDecisionSnapshotSchema,
  investigation: z.array(OfflineEvidenceEntrySchema).max(2),
  simulation: OfflineSuppliedSimulationSchema.nullable(),
});

export const OfflineDecisionReasonSchema = z.enum([
  'OUT_OF_SCOPE',
  'SOURCE_INCOMPLETE',
  'SOURCE_NOT_EXHAUSTED',
  'SOURCE_TARGET_EXCLUDED',
  'ORDER_INELIGIBLE',
  'PAYMENT_CLEAR_FAILED',
  'NOT_CANCELED_FAILED',
  'NOT_PICKED_UP_FAILED',
  'RESERVATION_CLEAR_FAILED',
  'EVIDENCE_MISSING',
  'EVIDENCE_STALE',
  'EVIDENCE_INCONSISTENT',
  'MANDATORY_CHECK_MISSING',
  'MANDATORY_CHECK_UNKNOWN',
  'VRP_PROPOSALS_AVAILABLE',
  'VRP_NO_FEASIBLE_PLAN',
  'VRP_UNAVAILABLE',
  'VRP_INPUT_INCOMPLETE',
  'SIMULATION_MISSING',
  'SIMULATION_UNVERIFIED',
  'SIMULATION_INFEASIBLE',
  'SIMULATION_INCOMPLETE',
  'SIMULATION_SCOPE_MISMATCH',
  'INSUFFICIENT_TTL',
  'MULTI_VEHICLE_SPLIT_PROPOSALS_AVAILABLE',
  'MULTI_VEHICLE_SPLIT_NO_FEASIBLE_PLAN',
  'CASCADING_REJECTION_REVIEW',
]);

const resultCommon = {
  schemaVersion: z.literal(1),
  caseRef: CaseReferenceSchema,
  reasoningMode: z.literal('DETERMINISTIC'),
  executionAuthority: z.literal(false),
  persistent: z.literal(false),
  requiresHumanApproval: z.literal(true),
  liveInferenceGate: z.enum(['BLOCKED_LIVE_INFERENCE', 'OPERATOR_APPROVED']),
  preparedAt: UtcTimestampSchema,
  evidenceRefs: uniqueArray(EvidenceReferenceSchema, 3),
  missingFields: ToolResultStructuralSchema.options[1].shape.missingFields,
  unknownMandatoryConstraints: uniqueArray(
    z.enum([
      ...OFFLINE_SOURCE_CHECKS,
      ...OFFLINE_ORDER_CHECKS,
      ...OFFLINE_SIMULATION_CHECKS,
    ]),
    13,
  ),
};

/** A sanitized decision value, not a proposal entity or an execution capability. */
export const OfflineDecisionResultSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      ...resultCommon,
      kind: z.literal('PROPOSAL_DRAFT'),
      actionable: z.literal(true),
      simulationCompletedAt: UtcTimestampSchema,
      expiresAt: UtcTimestampSchema,
      option: SimulationOptionProjectionSchema,
      recommendation: AgentRecommendationSchema,
    }),
    z.strictObject({
      ...resultCommon,
      kind: z.literal('ADVISORY'),
      actionable: z.literal(false),
      reason: OfflineDecisionReasonSchema,
      vrpSimulation: VrpSimulationSummarySchema.optional(),
      multiVehicleSplitSimulation: MultiVehicleSplitSummarySchema.optional(),
      reasoning: DispatchReasoningResultSchema.optional(),
      cascadingRejection: CascadingRejectionAdvisorySchema.optional(),
    }),
    z.strictObject({
      ...resultCommon,
      kind: z.literal('SKIPPED'),
      actionable: z.literal(false),
      reason: OfflineDecisionReasonSchema.extract([
        'SOURCE_TARGET_EXCLUDED',
        'ORDER_INELIGIBLE',
        'PAYMENT_CLEAR_FAILED',
        'NOT_CANCELED_FAILED',
        'NOT_PICKED_UP_FAILED',
        'RESERVATION_CLEAR_FAILED',
      ]),
    }),
  ])
  .superRefine((result, ctx) => {
    if (
      result.kind === 'ADVISORY' &&
      (result.reason === 'CASCADING_REJECTION_REVIEW') !==
        (result.cascadingRejection !== undefined)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Cascading advisory must use its own reason',
      });
    // Deterministic diagnostics only: no VRP proposal and no model text. Its
    // evidence references point at the dispatcher ledger, not agent evidence rows.
    if (
      result.kind === 'ADVISORY' &&
      result.cascadingRejection &&
      (result.vrpSimulation ||
        result.reasoning ||
        result.evidenceRefs.length ||
        result.liveInferenceGate !== 'BLOCKED_LIVE_INFERENCE' ||
        Date.parse(result.cascadingRejection.evidenceSnapshotAt) >
          Date.parse(result.preparedAt) ||
        Date.parse(result.cascadingRejection.lifecycleAtCompletion.observedAt) >
          Date.parse(result.preparedAt))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid cascading rejection advisory scope',
      });
    if (result.kind === 'ADVISORY' && result.vrpSimulation) {
      const summary = result.vrpSimulation;
      if (
        Date.parse(summary.snapshotAt) > Date.parse(result.preparedAt) ||
        summary.proposals.some((p) =>
          p.evidenceRefs.some((ref) => !result.evidenceRefs.includes(ref)),
        )
      )
        ctx.addIssue({
          code: 'custom',
          message: 'VRP evidence binding mismatch',
        });
    }
    if (
      result.kind === 'ADVISORY' &&
      result.reasoning?.status === 'SUCCEEDED'
    ) {
      if (result.liveInferenceGate !== 'OPERATOR_APPROVED')
        ctx.addIssue({ code: 'custom', message: 'Reasoning approval missing' });
      const r = result.reasoning.recommendation;
      const proposals = result.vrpSimulation?.proposals ?? [];
      const options = proposals.map(
        (p) => `option_${p.proposalId.slice(0, 24)}`,
      );
      if (
        !proposals.length ||
        r.caseRef !== result.caseRef ||
        r.rankedOptionRefs.length !== options.length ||
        r.rankedOptionRefs.some((ref) => !options.includes(ref)) ||
        r.evidenceRefs.some((ref) => !result.evidenceRefs.includes(ref)) ||
        proposals.some(
          (p) => Date.parse(p.expiresAt) <= Date.parse(result.preparedAt),
        ) ||
        Date.parse(result.reasoning.completedAt) > Date.parse(result.preparedAt)
      )
        ctx.addIssue({
          code: 'custom',
          message: 'Invalid persisted reasoning scope or TTL',
        });
    }
    if (result.kind !== 'PROPOSAL_DRAFT') return;
    const completed = Date.parse(result.simulationCompletedAt);
    const prepared = Date.parse(result.preparedAt);
    const expires = Date.parse(result.expiresAt);
    const checks = result.option.checks;
    if (
      expires !== completed + OFFLINE_PROPOSAL_TTL_MS ||
      prepared < completed ||
      expires - prepared < OFFLINE_MIN_REMAINING_MS ||
      result.option.kind !== 'NEW_MANIFEST' ||
      !result.option.feasible ||
      result.option.quality !== 'VERIFIED' ||
      result.option.metrics.weightKg === null ||
      result.option.metrics.volumeCbm === null ||
      result.evidenceRefs.length !== 3 ||
      result.missingFields.length !== 0 ||
      result.unknownMandatoryConstraints.length !== 0 ||
      result.recommendation.caseRef !== result.caseRef ||
      result.recommendation.recommendedOptionRef !== result.option.optionRef ||
      result.recommendation.evidenceRefs.length !==
        result.evidenceRefs.length ||
      result.recommendation.evidenceRefs.some(
        (ref) => !result.evidenceRefs.includes(ref),
      ) ||
      checks.length !== OFFLINE_SIMULATION_CHECKS.length ||
      OFFLINE_SIMULATION_CHECKS.some(
        (code) => !checks.some((check) => check.code === code),
      ) ||
      checks.some(
        (check) =>
          !check.mandatory ||
          check.result !== 'PASS' ||
          !check.evidenceRefs.length ||
          check.evidenceRefs.some((ref) => !result.evidenceRefs.includes(ref)),
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid offline proposal draft',
      });
  });

export type OfflineDecisionSnapshot = z.infer<
  typeof OfflineDecisionSnapshotSchema
>;
export type OfflineDecisionInput = z.infer<typeof OfflineDecisionInputSchema>;
export type OfflineEvidenceEntry = z.infer<typeof OfflineEvidenceEntrySchema>;
export type OfflineDecisionResult = z.infer<typeof OfflineDecisionResultSchema>;
export type OfflineDecisionReason = z.infer<typeof OfflineDecisionReasonSchema>;
