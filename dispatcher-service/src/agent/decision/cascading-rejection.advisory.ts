import {
  CascadingRejectionAdvisorySchema,
  InvestigationSuggestionSchema,
  UnknownFieldSchema,
  VerifiedFactFieldSchema,
  type CascadingRejectionAdvisory,
  type InvestigationSuggestion,
  type RejectionReasonCode,
  type RejectionWarningLifecycle,
  type UnknownField,
  type VerifiedFactField,
} from '../contracts/cascading-rejection-advisory.schemas';

/** Trusted re-read of the producer ledger plus at most one Order detail read. */
export type CascadingEvidence = {
  warning: { id: string; parentOrderId: string; shipmentUnitIds: string[] };
  /** Current streak of DRIVER_REJECTED outcomes, in committed sequence order. */
  rejections: {
    id: string;
    driverId: string | null;
    reasonCode: RejectionReasonCode;
  }[];
  timeoutCount: number;
  evidenceSnapshotAt: string;
  /** null when the Order read failed; a null field was not reported by Order. */
  order: Partial<Record<VerifiedFactField, string | null>> | null;
  lifecycle: {
    lifecycle: RejectionWarningLifecycle | null;
    observedAt: string;
  };
};

const SUGGESTION_BY_CODE: Record<RejectionReasonCode, InvestigationSuggestion> =
  {
    PICKUP_ACCESS_DIFFICULT: 'VERIFY_PICKUP_ACCESS',
    PICKUP_TOO_FAR: 'REVIEW_PICKUP_DISTANCE',
    DELIVERY_TOO_FAR: 'REVIEW_DELIVERY_DISTANCE',
    INSUFFICIENT_ESCROW: 'REVIEW_ESCROW_REQUIREMENT',
    SCHEDULE_CONFLICT: 'REVIEW_SCHEDULE',
    VEHICLE_CARGO_MISMATCH: 'VERIFY_VEHICLE_CARGO',
    UNSPECIFIED: 'ASK_DRIVER_FOR_REASON',
    OTHER: 'ASK_DRIVER_FOR_REASON',
  };
// Never inferred from a rejection pattern or an Order read.
const ALWAYS_UNKNOWN: UnknownField[] = [
  'WALLET_BALANCE',
  'ESCROW_SUFFICIENCY',
  'CUSTOMER_RATING',
  'PICKUP_ACCESSIBILITY',
];

/** Pure and deterministic: counts and suggestions never come from a model. A
 * repeated driver report is a reported pattern, not a verified root cause. */
export function buildCascadingRejectionAdvisory(
  input: CascadingEvidence,
): CascadingRejectionAdvisory {
  const outcomeRef = (id: string) => `outcome:${id.toLowerCase()}`;
  const warningRef = `warning:${input.warning.id.toLowerCase()}`;
  const orderRef = `order:${input.warning.parentOrderId.toLowerCase()}`;
  const allOutcomeRefs = input.rejections.map((r) => outcomeRef(r.id));

  const reportedReasonCounts: Partial<Record<RejectionReasonCode, number>> = {};
  for (const { reasonCode } of input.rejections)
    reportedReasonCounts[reasonCode] =
      (reportedReasonCounts[reasonCode] ?? 0) + 1;
  const reported = Object.entries(reportedReasonCounts).filter(
    ([code]) => code !== 'UNSPECIFIED',
  ) as [RejectionReasonCode, number][];

  let diagnosis: CascadingRejectionAdvisory['diagnoses'][number];
  if (!reported.length)
    diagnosis = {
      code: 'REJECTION_CAUSE_UNKNOWN',
      basis: 'UNKNOWN',
      reasonCode: null,
      evidenceRefs: allOutcomeRefs,
    };
  else if (reported.length === 1 && reported[0][1] >= 2)
    diagnosis = {
      code: 'REPEATED_REPORTED_REASON',
      basis: 'DRIVER_REPORTED',
      reasonCode: reported[0][0],
      evidenceRefs: input.rejections
        .filter((r) => r.reasonCode === reported[0][0])
        .map((r) => outcomeRef(r.id)),
    };
  else
    // Different codes, or one code beside unspecified reports, do not agree.
    diagnosis = {
      code: 'MIXED_REPORTED_REASONS',
      basis: 'DRIVER_REPORTED',
      reasonCode: null,
      evidenceRefs: allOutcomeRefs,
    };

  const refsBySuggestion = new Map<InvestigationSuggestion, string[]>();
  for (const rejection of input.rejections) {
    const code = SUGGESTION_BY_CODE[rejection.reasonCode];
    refsBySuggestion.set(code, [
      ...(refsBySuggestion.get(code) ?? []),
      outcomeRef(rejection.id),
    ]);
  }
  // The warning itself is a verified ledger fact: distinct drivers rejected.
  refsBySuggestion.set('MANUAL_DISPATCH_REVIEW', [warningRef]);
  const suggestions = InvestigationSuggestionSchema.options
    .filter((code) => refsBySuggestion.has(code))
    .map((code) => ({
      code,
      basis:
        code === 'MANUAL_DISPATCH_REVIEW'
          ? ('SYSTEM_VERIFIED' as const)
          : code === 'ASK_DRIVER_FOR_REASON'
            ? ('UNKNOWN' as const)
            : ('DRIVER_REPORTED' as const),
      evidenceRefs: refsBySuggestion.get(code)!,
    }));

  const verifiedFacts: CascadingRejectionAdvisory['verifiedFacts'] = [];
  const unknownFields: UnknownField[] = [];
  for (const field of VerifiedFactFieldSchema.options) {
    const value = input.order?.[field];
    if (typeof value === 'string' && value.length > 0 && value.length <= 64)
      verifiedFacts.push({
        field,
        value,
        basis: 'SYSTEM_VERIFIED',
        evidenceRef: orderRef,
      });
    else unknownFields.push(field);
  }
  unknownFields.push(...ALWAYS_UNKNOWN);

  return CascadingRejectionAdvisorySchema.parse({
    warningId: input.warning.id.toLowerCase(),
    parentOrderId: input.warning.parentOrderId.toLowerCase(),
    shipmentUnitIds: input.warning.shipmentUnitIds.map((id) =>
      id.toLowerCase(),
    ),
    evidenceSnapshotAt: input.evidenceSnapshotAt,
    countedOutcomeIds: input.rejections.map((r) => r.id.toLowerCase()),
    rejectionCount: input.rejections.length,
    distinctDriverCount: new Set(
      input.rejections
        .map((r) => r.driverId?.toLowerCase())
        .filter((id): id is string => !!id),
    ).size,
    timeoutCount: input.timeoutCount,
    reportedReasonCounts,
    diagnoses: [diagnosis],
    verifiedFacts,
    unknownFields: UnknownFieldSchema.options.filter((field) =>
      unknownFields.includes(field),
    ),
    suggestions,
    lifecycleAtCompletion: {
      lifecycle: input.lifecycle.lifecycle,
      verified: input.lifecycle.lifecycle !== null,
      observedAt: input.lifecycle.observedAt,
    },
  });
}
