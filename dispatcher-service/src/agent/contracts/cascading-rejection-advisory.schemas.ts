import { z } from 'zod';
import { UuidSchema, UtcTimestampSchema, uniqueArray } from './agent.schemas';

export const CASCADING_REJECTION_POLICY_VERSION = 'cascading-rejection-mvp.v1';

/** Driver reason codes accepted by POST /api/v1/manifests/:id/reject. */
export const RejectionReasonCodeSchema = z.enum([
  'UNSPECIFIED',
  'PICKUP_ACCESS_DIFFICULT',
  'PICKUP_TOO_FAR',
  'DELIVERY_TOO_FAR',
  'INSUFFICIENT_ESCROW',
  'SCHEDULE_CONFLICT',
  'VEHICLE_CARGO_MISMATCH',
  'OTHER',
]);
export type RejectionReasonCode = z.infer<typeof RejectionReasonCodeSchema>;

export const EvidenceBasisSchema = z.enum([
  'DRIVER_REPORTED',
  'SYSTEM_VERIFIED',
  'UNKNOWN',
]);
export const DiagnosisCodeSchema = z.enum([
  'REJECTION_CAUSE_UNKNOWN',
  'MIXED_REPORTED_REASONS',
  'REPEATED_REPORTED_REASON',
]);
export const InvestigationSuggestionSchema = z.enum([
  'VERIFY_PICKUP_ACCESS',
  'REVIEW_PICKUP_DISTANCE',
  'REVIEW_DELIVERY_DISTANCE',
  'REVIEW_ESCROW_REQUIREMENT',
  'REVIEW_SCHEDULE',
  'VERIFY_VEHICLE_CARGO',
  'ASK_DRIVER_FOR_REASON',
  'MANUAL_DISPATCH_REVIEW',
]);
export type InvestigationSuggestion = z.infer<
  typeof InvestigationSuggestionSchema
>;
export const RejectionWarningLifecycleSchema = z.enum([
  'ACTIVE',
  'RESOLVED',
  'EXHAUSTED',
  'SUPERSEDED',
  'STALE',
]);
export type RejectionWarningLifecycle = z.infer<
  typeof RejectionWarningLifecycleSchema
>;
export const VerifiedFactFieldSchema = z.enum([
  'ORDER_STATUS',
  'PAYMENT_STATUS',
  'SERVICE_TYPE',
  'DECLARED_VALUE_TOTAL',
]);
export type VerifiedFactField = z.infer<typeof VerifiedFactFieldSchema>;
/** Facts this feature never infers: they stay unknown unless a trusted source proves them. */
export const UnknownFieldSchema = z.enum([
  ...VerifiedFactFieldSchema.options,
  'WALLET_BALANCE',
  'ESCROW_SUFFICIENCY',
  'CUSTOMER_RATING',
  'PICKUP_ACCESSIBILITY',
]);
export type UnknownField = z.infer<typeof UnknownFieldSchema>;

/** Ledger references verifiable against the dispatcher tables, not model claims. */
export const CascadingEvidenceRefSchema = z
  .string()
  .regex(
    /^(warning|outcome|order):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
const refs = uniqueArray(CascadingEvidenceRefSchema, 102).min(1);

export const CascadingRejectionAdvisorySchema = z
  .strictObject({
    warningId: UuidSchema,
    parentOrderId: UuidSchema,
    shipmentUnitIds: uniqueArray(UuidSchema, 100).min(1),
    evidenceSnapshotAt: UtcTimestampSchema,
    // Driver rejections of the recorded streak, in committed sequence order.
    countedOutcomeIds: uniqueArray(UuidSchema, 100).min(2),
    rejectionCount: z.int().min(2).max(100),
    distinctDriverCount: z.int().min(2).max(100),
    // Timeouts in the same scope since the streak start; never driver intent.
    timeoutCount: z.int().min(0).max(100),
    // Codes and counts only: a driver's free-text note is never copied here.
    reportedReasonCounts: z.partialRecord(
      RejectionReasonCodeSchema,
      z.int().positive().max(100),
    ),
    diagnoses: z
      .array(
        z.strictObject({
          code: DiagnosisCodeSchema,
          // A rejection pattern is reported by drivers; it is never system-verified.
          basis: EvidenceBasisSchema.exclude(['SYSTEM_VERIFIED']),
          reasonCode: RejectionReasonCodeSchema.nullable(),
          evidenceRefs: refs,
        }),
      )
      .length(1),
    verifiedFacts: z
      .array(
        z.strictObject({
          field: VerifiedFactFieldSchema,
          value: z.string().min(1).max(64),
          basis: z.literal('SYSTEM_VERIFIED'),
          evidenceRef: CascadingEvidenceRefSchema,
        }),
      )
      .max(VerifiedFactFieldSchema.options.length),
    unknownFields: uniqueArray(UnknownFieldSchema, 8),
    suggestions: z
      .array(
        z.strictObject({
          code: InvestigationSuggestionSchema,
          basis: EvidenceBasisSchema,
          evidenceRefs: refs,
        }),
      )
      .min(1)
      .max(InvestigationSuggestionSchema.options.length),
    lifecycleAtCompletion: z.strictObject({
      lifecycle: RejectionWarningLifecycleSchema.nullable(),
      verified: z.boolean(),
      observedAt: UtcTimestampSchema,
    }),
  })
  .superRefine((advisory, ctx) => {
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', message });
    const allowed = new Set([
      `warning:${advisory.warningId}`,
      `order:${advisory.parentOrderId}`,
      ...advisory.countedOutcomeIds.map((id) => `outcome:${id}`),
    ]);
    const used = [
      ...advisory.diagnoses.flatMap((d) => d.evidenceRefs),
      ...advisory.suggestions.flatMap((s) => s.evidenceRefs),
      ...advisory.verifiedFacts.map((f) => f.evidenceRef),
    ];
    if (used.some((ref) => !allowed.has(ref)))
      issue('Evidence reference outside the attested warning');
    const codes = advisory.suggestions.map((s) => s.code);
    if (new Set(codes).size !== codes.length) issue('Duplicate suggestion');
    if (!codes.includes('MANUAL_DISPATCH_REVIEW'))
      issue('MANUAL_DISPATCH_REVIEW is mandatory');
    const reported = Object.values(advisory.reportedReasonCounts).reduce(
      (sum, count) => sum + (count ?? 0),
      0,
    );
    if (
      reported !== advisory.rejectionCount ||
      advisory.rejectionCount !== advisory.countedOutcomeIds.length ||
      advisory.distinctDriverCount > advisory.rejectionCount
    )
      issue('Counts do not match the counted outcomes');
    const fields = advisory.verifiedFacts.map((f) => f.field);
    if (
      new Set(fields).size !== fields.length ||
      fields.some((field) => advisory.unknownFields.includes(field))
    )
      issue('A field is both verified and unknown');
    if (
      advisory.lifecycleAtCompletion.verified !==
      (advisory.lifecycleAtCompletion.lifecycle !== null)
    )
      issue('Unverified lifecycle must be null');
  });
export type CascadingRejectionAdvisory = z.infer<
  typeof CascadingRejectionAdvisorySchema
>;
