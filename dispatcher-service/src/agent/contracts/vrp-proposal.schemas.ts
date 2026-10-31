import { z } from 'zod';
import {
  UuidSchema,
  UtcTimestampSchema,
  EvidenceReferenceSchema,
  FingerprintSchema,
} from './agent.schemas';

export const VERIFIED_VRP_CONSTRAINTS = [
  'SOURCE_EXHAUSTED',
  'ORDER_ELIGIBLE',
  'UNIT_COVERAGE',
  'RESERVATION_CLEAR',
  'FLEET_ELIGIBLE',
  'PAIRING_VALID',
  'LOCATION_FRESH',
  'CAPACITY_FIT',
  'PARCEL_DIMENSIONS',
  'PACKING_FIT',
  'PICKUP_DELIVERY_PRECEDENCE',
  'TIME_WINDOWS',
] as const;
export const VrpProposalSchema = z
  .strictObject({
    proposalId: FingerprintSchema,
    status: z.literal('ADVISORY'),
    executionAuthority: z.literal(false),
    driverId: UuidSchema,
    vehicleId: UuidSchema,
    parentOrderId: UuidSchema,
    shipmentUnitIds: z.array(UuidSchema).min(1).max(10),
    snapshotAt: UtcTimestampSchema,
    expiresAt: UtcTimestampSchema,
    reason: z.literal('ELIGIBLE_ALTERNATIVE_AFTER_RETRY_EXHAUSTED'),
    evidenceRefs: z.array(EvidenceReferenceSchema).min(1).max(3),
    verifiedConstraints: z.array(z.enum(VERIFIED_VRP_CONSTRAINTS)).length(12),
    distanceKm: z.number().finite().nonnegative(),
    estimatedMinutes: z.number().finite().nonnegative(),
    metricSource: z.literal(
      'ROUTING_OSRM_DISTANCE_SPEED_PLUS_HANDLING_ESTIMATE',
    ),
    baseline: z.null(),
    stops: z
      .array(
        z.strictObject({
          sequence: z.int().positive(),
          shipmentUnitId: UuidSchema,
          type: z.enum(['PICKUP', 'DELIVERY']),
          etaMin: z.number().finite().nonnegative().nullable(),
        }),
      )
      .min(2)
      .max(20),
  })
  .superRefine((p, ctx) => {
    const units = new Set(p.shipmentUnitIds);
    if (
      units.size !== p.shipmentUnitIds.length ||
      new Set(p.verifiedConstraints).size !== VERIFIED_VRP_CONSTRAINTS.length ||
      Date.parse(p.expiresAt) !== Date.parse(p.snapshotAt) + 120000 ||
      p.stops.length !== units.size * 2 ||
      p.stops.some(
        (s, i) => s.sequence !== i + 1 || !units.has(s.shipmentUnitId),
      ) ||
      [...units].some((id) => {
        const pickup = p.stops.filter(
          (s) => s.shipmentUnitId === id && s.type === 'PICKUP',
        );
        const delivery = p.stops.filter(
          (s) => s.shipmentUnitId === id && s.type === 'DELIVERY',
        );
        return (
          pickup.length !== 1 ||
          delivery.length !== 1 ||
          pickup[0].sequence >= delivery[0].sequence
        );
      })
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Unverified proposal coverage or constraints',
      });
  });
export const VrpSimulationSummarySchema = z
  .strictObject({
    status: z.enum([
      'FEASIBLE',
      'NO_FEASIBLE_PLAN',
      'UNAVAILABLE',
      'INCOMPLETE',
    ]),
    snapshotAt: UtcTimestampSchema,
    inputFingerprint: FingerprintSchema,
    reasonCodes: z.array(z.string().regex(/^[A-Z][A-Z_]{0,79}$/)).max(20),
    proposals: z.array(VrpProposalSchema).max(3),
  })
  .superRefine((s, ctx) => {
    if (
      (s.status === 'FEASIBLE') !== s.proposals.length > 0 ||
      new Set(s.proposals.map((p) => p.proposalId)).size !==
        s.proposals.length ||
      s.proposals.some((p) => p.snapshotAt !== s.snapshotAt)
    )
      ctx.addIssue({ code: 'custom', message: 'Simulation status mismatch' });
  });
export type VrpSimulationSummary = z.infer<typeof VrpSimulationSummarySchema>;

// --- Multi-Vehicle Split Proposal ---

export const VERIFIED_MULTI_VEHICLE_CONSTRAINTS = [
  'ORDER_ELIGIBLE',
  'MULTI_VEHICLE_COVERAGE',
  'RESERVATION_CLEAR',
  'FLEET_ELIGIBLE',
  'PAIRING_VALID',
  'LOCATION_FRESH',
  'CAPACITY_FIT',
  'PARCEL_DIMENSIONS',
  'PACKING_FIT',
  'PICKUP_DELIVERY_PRECEDENCE',
  'TIME_WINDOWS',
] as const;

const splitPartSchema = z.strictObject({
  partIndex: z.int().min(0).max(2),
  vehicleId: UuidSchema,
  driverId: UuidSchema,
  shipmentUnitIds: z.array(UuidSchema).min(1).max(50),
  weightKg: z.number().finite().nonnegative(),
  volumeCbm: z.number().finite().nonnegative(),
  distanceKm: z.number().finite().nonnegative(),
  estimatedMinutes: z.number().finite().nonnegative(),
  stops: z
    .array(
      z.strictObject({
        sequence: z.int().positive(),
        shipmentUnitId: UuidSchema,
        type: z.enum(['PICKUP', 'DELIVERY']),
        etaMin: z.number().finite().nonnegative().nullable(),
      }),
    )
    .min(2)
    .max(100),
});

export const MultiVehicleSplitProposalSchema = z
  .strictObject({
    proposalId: FingerprintSchema,
    status: z.literal('ADVISORY'),
    executionAuthority: z.literal(false),
    parentOrderId: UuidSchema,
    reason: z.literal('ELIGIBLE_MULTI_VEHICLE_SPLIT_AFTER_NO_SINGLE_CAPACITY'),
    splitParts: z.array(splitPartSchema).min(2).max(3),
    snapshotAt: UtcTimestampSchema,
    expiresAt: UtcTimestampSchema,
    evidenceRefs: z.array(EvidenceReferenceSchema).min(1).max(5),
    verifiedConstraints: z
      .array(z.enum(VERIFIED_MULTI_VEHICLE_CONSTRAINTS))
      .length(VERIFIED_MULTI_VEHICLE_CONSTRAINTS.length),
    vrpSolverStatus: z.enum(['OPTIMAL', 'FEASIBLE']),
    coordinationWindow: z.strictObject({
      earliestArrival: UtcTimestampSchema,
      latestArrival: UtcTimestampSchema,
      spreadMinutes: z.number().finite().nonnegative(),
    }),
    metricSource: z.literal(
      'ROUTING_OSRM_DISTANCE_SPEED_PLUS_HANDLING_ESTIMATE',
    ),
  })
  .superRefine((p, ctx) => {
    if (Date.parse(p.expiresAt) !== Date.parse(p.snapshotAt) + 120000) {
      ctx.addIssue({ code: 'custom', message: 'Invalid proposal TTL' });
      return;
    }
    const allUnitIds = p.splitParts.flatMap((part) => part.shipmentUnitIds);
    const uniqueUnits = new Set(allUnitIds);
    if (uniqueUnits.size !== allUnitIds.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'Duplicate shipment unit across split parts',
      });
    }
    const vehicleIds = new Set(p.splitParts.map((part) => part.vehicleId));
    if (vehicleIds.size !== p.splitParts.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'Duplicate vehicle across split parts',
      });
    }
    for (const part of p.splitParts) {
      const partUnits = new Set(part.shipmentUnitIds);
      if (
        part.stops.length !== partUnits.size * 2 ||
        part.stops.some(
          (s, i) => s.sequence !== i + 1 || !partUnits.has(s.shipmentUnitId),
        ) ||
        [...partUnits].some((id) => {
          const pickup = part.stops.filter(
            (s) => s.shipmentUnitId === id && s.type === 'PICKUP',
          );
          const delivery = part.stops.filter(
            (s) => s.shipmentUnitId === id && s.type === 'DELIVERY',
          );
          return (
            pickup.length !== 1 ||
            delivery.length !== 1 ||
            pickup[0].sequence >= delivery[0].sequence
          );
        })
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `Invalid stop coverage for part ${part.partIndex}`,
        });
      }
    }
  });
export type MultiVehicleSplitProposal = z.infer<
  typeof MultiVehicleSplitProposalSchema
>;

export const MultiVehicleSplitSummarySchema = z
  .strictObject({
    status: z.enum([
      'FEASIBLE',
      'NO_FEASIBLE_PLAN',
      'UNAVAILABLE',
      'INCOMPLETE',
    ]),
    snapshotAt: UtcTimestampSchema,
    inputFingerprint: FingerprintSchema,
    reasonCodes: z.array(z.string().regex(/^[A-Z][A-Z_]{0,79}$/)).max(20),
    proposals: z.array(MultiVehicleSplitProposalSchema).max(3),
  })
  .superRefine((s, ctx) => {
    if (
      (s.status === 'FEASIBLE') !== s.proposals.length > 0 ||
      new Set(s.proposals.map((p) => p.proposalId)).size !==
        s.proposals.length ||
      s.proposals.some((p) => p.snapshotAt !== s.snapshotAt)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Multi-vehicle simulation status mismatch',
      });
  });
export type MultiVehicleSplitSummary = z.infer<
  typeof MultiVehicleSplitSummarySchema
>;
