import { z } from 'zod';
import {
  FingerprintSchema,
  UuidSchema,
  UtcTimestampSchema,
  uniqueArray,
} from './agent.schemas';

export const RedispatchExhaustedEventStructuralSchema = z.strictObject({
  eventId: UuidSchema,
  eventVersion: z.literal(1),
  eventType: z.literal('dispatch.redispatch_exhausted.v1'),
  aggregateType: z.literal('Manifest'),
  manifestId: UuidSchema,
  parentOrderIds: uniqueArray(UuidSchema, 100).min(1),
  offerAttempt: z
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 1),
  maxRedispatchAttempts: z
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 1),
  finalCloseReason: z.enum(['DRIVER_REJECTED', 'OFFER_TIMEOUT']),
  occurredAt: UtcTimestampSchema,
  correlationId: UuidSchema,
  causationId: UuidSchema.nullable(),
});
export const RedispatchExhaustedEventSchema =
  RedispatchExhaustedEventStructuralSchema.refine((event) => {
    // Source: nextAttempt=(offerAttempt||1)+1; maxOfferAttempt=maxRedispatchAttempts+1.
    // New events require a positive persisted attempt. Legacy unknowns use reconciliation.
    const nextAttempt = event.offerAttempt + 1;
    const maxOfferAttempt = event.maxRedispatchAttempts + 1;
    return nextAttempt > maxOfferAttempt;
  }, 'The source retry-exhaustion boundary has not been reached');
export type RedispatchExhaustedEvent = z.infer<
  typeof RedispatchExhaustedEventSchema
>;

export const RedispatchReconciliationObservationSchema = z
  .strictObject({
    source: z.literal('RECONCILIATION'),
    manifestId: UuidSchema,
    parentOrderIds: uniqueArray(UuidSchema, 100).min(1),
    observedAt: UtcTimestampSchema,
    historicalOccurredAt: UtcTimestampSchema.nullable(),
    finalCloseReason: z.enum(['DRIVER_REJECTED', 'OFFER_TIMEOUT']).nullable(),
  })
  .refine(
    (value) =>
      value.historicalOccurredAt === null ||
      Date.parse(value.historicalOccurredAt) <= Date.parse(value.observedAt),
    'Historical occurrence cannot follow observation',
  );

export function redispatchEpisodeKey(manifestId: string): string {
  return `redispatch-exhausted:${UuidSchema.parse(manifestId)}`;
}

export const CASCADING_REJECTION_WINDOW_SECONDS = 900;

export function cascadingRejectionEpisodeKey(warningId: string): string {
  return `cascading-rejection:${UuidSchema.parse(warningId).toLowerCase()}`;
}

/** References and counts only: no driver free text and no claimed root cause. */
export const CascadingRejectionEventStructuralSchema = z.strictObject({
  eventId: UuidSchema,
  eventVersion: z.literal(1),
  eventType: z.literal('dispatch.cascading_rejection.v1'),
  aggregateType: z.literal('RejectionWarning'),
  warningId: UuidSchema,
  manifestId: UuidSchema,
  parentOrderId: UuidSchema,
  shipmentUnitIds: uniqueArray(UuidSchema, 100).min(1),
  scopeFingerprint: FingerprintSchema,
  streakStartOutcomeId: UuidSchema,
  thresholdOutcomeIds: uniqueArray(UuidSchema, 100).min(2),
  rejectionCount: z.int().positive().max(100),
  distinctDriverCount: z.int().min(2).max(100),
  windowSeconds: z.literal(CASCADING_REJECTION_WINDOW_SECONDS),
  offerAttempt: z
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 1),
  maxRedispatchAttempts: z
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 1),
  occurredAt: UtcTimestampSchema,
  correlationId: UuidSchema,
  causationId: UuidSchema.nullable(),
});
export const CascadingRejectionEventSchema =
  CascadingRejectionEventStructuralSchema.refine(
    (event) =>
      [...event.shipmentUnitIds].sort().join() === event.shipmentUnitIds.join(),
    'Shipment units must be sorted',
  )
    .refine(
      (event) =>
        event.thresholdOutcomeIds[0] === event.streakStartOutcomeId &&
        event.rejectionCount === event.thresholdOutcomeIds.length &&
        event.distinctDriverCount <= event.rejectionCount,
      'Counts must match the threshold evidence',
    )
    // An early warning exists only while at least one retry remains.
    .refine(
      (event) => event.offerAttempt < event.maxRedispatchAttempts + 1,
      'The retry-exhaustion boundary has already been reached',
    );
export type CascadingRejectionEvent = z.infer<
  typeof CascadingRejectionEventSchema
>;
