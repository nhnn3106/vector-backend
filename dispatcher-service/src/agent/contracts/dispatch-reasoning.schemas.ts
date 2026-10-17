import { VERIFIED_VRP_CONSTRAINTS } from './vrp-proposal.schemas';
import { z } from 'zod';
import {
  CaseReferenceSchema,
  OptionReferenceSchema,
  EvidenceReferenceSchema,
  UtcTimestampSchema,
  SimulationOptionProjectionSchema,
} from './agent.schemas';
export const DispatchReasoningInputSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    caseRef: CaseReferenceSchema,
    incidentSummary: z.literal(
      'RETRY_EXHAUSTED: no accepted offer after bounded dispatch retries',
    ),
    snapshotAt: UtcTimestampSchema,
    expiresAt: UtcTimestampSchema,
    evidenceRefs: z.array(EvidenceReferenceSchema).min(1).max(8),
    options: z.array(SimulationOptionProjectionSchema).min(1).max(3),
  })
  .superRefine((v, ctx) => {
    if (Date.parse(v.expiresAt) !== Date.parse(v.snapshotAt) + 120000)
      ctx.addIssue({ code: 'custom', message: 'Invalid snapshot TTL' });
    if (
      v.options.some(
        (o) =>
          o.kind !== 'NEW_MANIFEST' ||
          o.checks.length !== VERIFIED_VRP_CONSTRAINTS.length ||
          VERIFIED_VRP_CONSTRAINTS.some(
            (code) =>
              !o.checks.some(
                (c) => c.code === code && c.mandatory && c.result === 'PASS',
              ),
          ),
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Incomplete constraint evidence',
      });
    if (
      new Set(v.options.map((o) => o.optionRef)).size !== v.options.length ||
      v.options.some(
        (o) =>
          !o.feasible ||
          o.quality !== 'VERIFIED' ||
          o.checks.some((c) =>
            c.evidenceRefs.some((ref) => !v.evidenceRefs.includes(ref)),
          ),
      )
    )
      ctx.addIssue({ code: 'custom', message: 'Unverified reasoning input' });
  });
export const DispatchReasoningRecommendationSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    caseRef: CaseReferenceSchema,
    recommendedOptionRef: OptionReferenceSchema.nullable(),
    rankedOptionRefs: z.array(OptionReferenceSchema).max(3),
    reasonCodes: z
      .array(
        z.enum([
          'LOWER_ESTIMATED_TIME',
          'SHORTER_DISTANCE',
          'VERIFIED_CONSTRAINTS',
          'NO_PREFERENCE',
        ]),
      )
      .min(1)
      .max(4),
    explanation: z
      .string()
      .min(1)
      .max(1500)
      .refine(
        (text) =>
          !/[\d<>]|https?:|ignore\s+(?:previous|system)|system\s*prompt|execute|api\s*key/i.test(
            text,
          ),
        'Unsafe explanation',
      ),
    evidenceRefs: z.array(EvidenceReferenceSchema).min(1).max(8),
    requiresHumanApproval: z.literal(true),
    executionAuthority: z.literal(false),
  })
  .superRefine((v, ctx) => {
    if (
      new Set(v.rankedOptionRefs).size !== v.rankedOptionRefs.length ||
      new Set(v.evidenceRefs).size !== v.evidenceRefs.length ||
      (v.recommendedOptionRef !== null &&
        v.rankedOptionRefs[0] !== v.recommendedOptionRef)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid recommendation ranking',
      });
  });
export const DispatchReasoningResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('SUCCEEDED'),
    mode: z.literal('LLM'),
    completedAt: UtcTimestampSchema,
    recommendation: DispatchReasoningRecommendationSchema,
  }),
  z.strictObject({
    status: z.literal('UNAVAILABLE'),
    mode: z.literal('LLM'),
    completedAt: UtcTimestampSchema,
    code: z.string().regex(/^[A-Z][A-Z_]{0,79}$/),
  }),
]);
export type DispatchReasoningInput = z.infer<
  typeof DispatchReasoningInputSchema
>;
export type DispatchReasoningResult = z.infer<
  typeof DispatchReasoningResultSchema
>;
export function validateReasoningRecommendation(
  value: unknown,
  input: DispatchReasoningInput,
  now: string,
) {
  const parsed = DispatchReasoningRecommendationSchema.parse(value);
  if (
    Date.parse(now) >= Date.parse(input.expiresAt) ||
    Date.parse(now) < Date.parse(input.snapshotAt)
  )
    throw new Error('REASONING_PROPOSAL_EXPIRED');
  if (
    parsed.caseRef !== input.caseRef ||
    parsed.rankedOptionRefs.length !== input.options.length ||
    parsed.rankedOptionRefs.some(
      (ref) => !input.options.some((o) => o.optionRef === ref),
    ) ||
    parsed.evidenceRefs.some((ref) => !input.evidenceRefs.includes(ref))
  )
    throw new Error('REASONING_REFERENCE_INVALID');
  const selected = input.options.find(
    (o) => o.optionRef === parsed.recommendedOptionRef,
  );
  if (
    selected &&
    ((parsed.reasonCodes.includes('LOWER_ESTIMATED_TIME') &&
      selected.metrics.estimatedMinutes! >
        Math.min(...input.options.map((o) => o.metrics.estimatedMinutes!))) ||
      (parsed.reasonCodes.includes('SHORTER_DISTANCE') &&
        selected.metrics.totalDistanceKm! >
          Math.min(...input.options.map((o) => o.metrics.totalDistanceKm!))))
  )
    throw new Error('REASONING_METRIC_CLAIM_INVALID');
  // Numeric route assertions and instruction-like content are not accepted as an
  // explanation. Metrics remain authoritative backend fields, never model prose.
  if (
    /[\d<>]|https?:|ignore\s+(?:previous|system)|system\s*prompt|execute|api\s*key/i.test(
      parsed.explanation,
    )
  )
    throw new Error('REASONING_EXPLANATION_UNSAFE');
  return parsed;
}
