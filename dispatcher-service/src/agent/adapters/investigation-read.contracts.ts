import { z } from 'zod';
import {
  CandidateReferenceSchema,
  CaseReferenceSchema,
  ConstraintCheckSchema,
  EvidenceReferenceSchema,
  OrderReferenceSchema,
  ToolResultSchema,
  UuidSchema,
  UtcTimestampSchema,
  uniqueArray,
} from '../contracts/agent.schemas';
import { RedispatchExhaustedEventSchema } from '../contracts/agent-events';
import { OfflineDecisionSnapshotSchema } from '../contracts/offline-decision.schemas';

const state = z
  .string()
  .regex(/^[A-Z][A-Z_]{0,49}$/)
  .nullable();
const ids = uniqueArray(UuidSchema, 100);
const stop = z.strictObject({
  parentOrderId: UuidSchema,
  shipmentUnitIds: ids.nullable(),
  stopType: state,
  status: state,
});

/** Minimal private read DTOs. Transport adapters must explicitly discard PII. */
export const ManifestReadSchema = z.strictObject({
  id: UuidSchema,
  status: state,
  serviceType: state,
  offerResolution: state,
  offerAttempt: OfflineDecisionSnapshotSchema.shape.source.shape.offerAttempt,
  driverId: UuidSchema.nullable(),
  vehicleId: UuidSchema.nullable(),
  excludedDriverIds: ids.nullable(),
  excludedVehicleIds: ids.nullable(),
  stops: z.array(stop).max(100),
});
export const OrderReadSchema = z.strictObject({
  id: UuidSchema,
  status: state,
  serviceType: state,
  paymentStatus: state,
  shipmentUnits: z
    .array(
      z.strictObject({
        id: UuidSchema,
        status: state,
        pickupProgress: state,
        driverId: UuidSchema.nullable(),
        updatedAt: UtcTimestampSchema.nullable(),
      }),
    )
    .max(100),
});
export const LocalOrderReadSchema = z.strictObject({
  orderId: UuidSchema,
  dispatchStatus: state,
  // Private source fields, consumed only to detect handoff; never projected.
  handoffLat: z.number().min(-90).max(90).nullable(),
  handoffLng: z.number().min(-180).max(180).nullable(),
});
export const ReservationReadSchema = z.strictObject({
  manifests: z
    .array(
      z.strictObject({
        id: UuidSchema,
        status: state,
        driverId: UuidSchema.nullable(),
        vehicleId: UuidSchema.nullable(),
        stops: z.array(stop).max(100),
      }),
    )
    .max(100),
  addons: z
    .array(
      z.strictObject({
        id: UuidSchema,
        status: state,
        newOrderIds: ids,
        newOrderSnapshots: z
          .array(
            z.strictObject({
              orderId: UuidSchema,
              parentOrderId: UuidSchema.nullable(),
              shipmentUnitId: UuidSchema.nullable(),
            }),
          )
          .max(100),
      }),
    )
    .max(100),
});
export const DriverReadSchema = z.strictObject({
  id: UuidSchema,
  status: z
    .enum(['AVAILABLE', 'BUSY', 'OFFLINE', 'INCIDENT', 'UNKNOWN'])
    .nullable(),
  verifyStatus: z
    .enum(['PENDING', 'APPROVED', 'REJECTED', 'UNKNOWN'])
    .nullable(),
  accountLocked: z.boolean().nullable(),
  currentVehicleId: UuidSchema.nullable(),
});
export const VehicleReadSchema = z.strictObject({
  id: UuidSchema,
  status: z.enum(['ACTIVE', 'MAINTENANCE', 'BROKEN', 'UNKNOWN']).nullable(),
  currentDriverId: UuidSchema.nullable(),
});

function observation<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion('availability', [
    z.strictObject({
      availability: z.literal('AVAILABLE'),
      readId: UuidSchema,
      observedAt: UtcTimestampSchema,
      sourceUpdatedAt: UtcTimestampSchema.nullable(),
      complete: z.boolean(),
      data,
    }),
    z.strictObject({
      availability: z.enum(['NOT_FOUND', 'UNAVAILABLE', 'UNKNOWN']),
      readId: UuidSchema,
      observedAt: UtcTimestampSchema,
      sourceUpdatedAt: z.null(),
      complete: z.literal(false),
      data: z.null(),
    }),
  ]);
}

export const InvestigationReadBundleSchema = z.strictObject({
  manifest: observation(ManifestReadSchema),
  order: observation(OrderReadSchema),
  localOrder: observation(LocalOrderReadSchema),
  reservations: observation(ReservationReadSchema),
  driver: observation(DriverReadSchema),
  vehicle: observation(VehicleReadSchema),
  // Only a trusted retained event can supply the historical limit. Never config.
  exhaustion: observation(RedispatchExhaustedEventSchema),
});
export const InvestigationSelectionSchema = z
  .strictObject({
    caseRef: CaseReferenceSchema,
    orderRef: OrderReferenceSchema,
    candidateRef: CandidateReferenceSchema,
    manifestId: UuidSchema,
    parentOrderId: UuidSchema,
    shipmentUnitId: UuidSchema,
    driverId: UuidSchema,
    vehicleId: UuidSchema,
    caseEvidenceRef: EvidenceReferenceSchema,
    orderEvidenceRef: EvidenceReferenceSchema,
    fleetEvidenceRef: EvidenceReferenceSchema,
    caseToolCallId: UuidSchema,
    orderToolCallId: UuidSchema,
  })
  .superRefine((value, ctx) => {
    if (
      new Set([
        value.caseEvidenceRef,
        value.orderEvidenceRef,
        value.fleetEvidenceRef,
      ]).size !== 3 ||
      value.caseToolCallId.toLowerCase() === value.orderToolCallId.toLowerCase()
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Duplicate investigation identity',
      });
    }
  });

export type InvestigationSelection = z.infer<
  typeof InvestigationSelectionSchema
>;
export type InvestigationReadBundle = z.infer<
  typeof InvestigationReadBundleSchema
>;

/** Internal composition only: implementations must read authenticated backend sources.
 * Schema parsing alone does not attest origin. No transport is installed here.
 */
export interface InvestigationReadPorts {
  read(selection: Readonly<InvestigationSelection>): Promise<unknown>;
}

export const InvestigationProjectionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  caseRef: CaseReferenceSchema,
  orderRef: OrderReferenceSchema,
  candidateRef: CandidateReferenceSchema,
  observedAt: UtcTimestampSchema,
  eligibility: z.enum(['YES', 'NO', 'UNKNOWN']),
  checks: z.array(ConstraintCheckSchema).max(20),
  receipts: z
    .array(
      z.strictObject({
        source: z.enum([
          'manifest',
          'order',
          'localOrder',
          'reservations',
          'driver',
          'vehicle',
          'exhaustion',
        ]),
        availability: z.enum([
          'AVAILABLE',
          'NOT_FOUND',
          'UNAVAILABLE',
          'UNKNOWN',
        ]),
        observedAt: UtcTimestampSchema,
        sourceUpdatedAt: UtcTimestampSchema.nullable(),
        complete: z.boolean(),
        fresh: z.boolean(),
      }),
    )
    .length(7),
  executionAuthority: z.literal(false),
  persistent: z.literal(false),
  requiresHumanApproval: z.literal(true),
  liveInferenceGate: z.literal('BLOCKED_LIVE_INFERENCE'),
});
export const TrustedInvestigationResultSchema = z.strictObject({
  // Private IDs remain internal; only projection may cross the sanitized boundary.
  snapshot: OfflineDecisionSnapshotSchema,
  caseResult: ToolResultSchema,
  orderResult: ToolResultSchema,
  projection: InvestigationProjectionSchema,
});
