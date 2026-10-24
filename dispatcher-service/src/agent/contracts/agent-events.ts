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

export const NoSingleVehicleCapacityEventSchema = z.strictObject({
  eventId: UuidSchema,
  eventVersion: z.literal(1),
  eventType: z.literal('dispatch.no_single_vehicle_capacity.v1'),
  aggregateType: z.literal('Order'),
  orderId: UuidSchema,
  shipmentUnitIds: uniqueArray(UuidSchema, 100).min(2),
  totalWeightKg: z.number().finite().positive(),
  totalVolumeCbm: z.number().finite().positive(),
  maxFleetWeightKg: z.number().finite().positive(),
  maxFleetVolumeCbm: z.number().finite().positive(),
  occurredAt: UtcTimestampSchema,
  correlationId: UuidSchema,
  causationId: UuidSchema.nullable(),
});
export type NoSingleVehicleCapacityEvent = z.infer<
  typeof NoSingleVehicleCapacityEventSchema
>;

export type AgentEventInput =
  | RedispatchExhaustedEvent
  | NoSingleVehicleCapacityEvent;

export function parseAgentEvent(input: unknown): AgentEventInput {
  const peek = z.object({ eventType: z.string() }).safeParse(input);
  if (!peek.success) throw new Error('AGENT_EVENT_MISSING_TYPE');
  switch (peek.data.eventType) {
    case 'dispatch.redispatch_exhausted.v1':
      return RedispatchExhaustedEventSchema.parse(input);
    case 'dispatch.no_single_vehicle_capacity.v1':
      return NoSingleVehicleCapacityEventSchema.parse(input);
    default:
      throw new Error(`AGENT_EVENT_UNKNOWN_TYPE: ${peek.data.eventType}`);
  }
}

export function redispatchEpisodeKey(manifestId: string): string {
  return `redispatch-exhausted:${UuidSchema.parse(manifestId)}`;
}

export function multiVehicleSplitEpisodeKey(orderId: string): string {
  return `multi-vehicle-split:${UuidSchema.parse(orderId)}`;
}
