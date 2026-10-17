import { z } from 'zod';
import { UuidSchema, UtcTimestampSchema, uniqueArray } from './agent.schemas';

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
