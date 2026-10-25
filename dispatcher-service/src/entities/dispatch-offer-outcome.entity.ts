import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Generated,
  Index,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import type { RejectionReasonCode } from '../dispatch/dto/reject-manifest.dto';

export type DispatchOfferOutcomeKind =
  'DRIVER_REJECTED' | 'OFFER_TIMEOUT' | 'ACCEPTED';
export type OfferScopeStatus = 'KNOWN' | 'UNIT_SCOPE_UNKNOWN';

export const OFFER_OUTCOME_CHECKS = {
  ck_offer_outcome_kind:
    "outcome IN ('DRIVER_REJECTED', 'OFFER_TIMEOUT', 'ACCEPTED')",
  ck_offer_outcome_scope:
    "(scope_status = 'KNOWN' AND scope_fingerprint ~ '^[a-f0-9]{64}$' AND cardinality(shipment_unit_ids) BETWEEN 1 AND 100)" +
    " OR (scope_status = 'UNIT_SCOPE_UNKNOWN' AND scope_fingerprint IS NULL)",
  ck_offer_outcome_attempt: 'offer_attempt > 0',
  // Only an authenticated driver rejection carries a reported reason.
  ck_offer_outcome_reason:
    "(outcome = 'DRIVER_REJECTED' AND reason_code IS NOT NULL) OR (outcome <> 'DRIVER_REJECTED' AND reason_code IS NULL AND reason_note IS NULL)",
  ck_offer_outcome_reason_code:
    "reason_code IS NULL OR reason_code IN ('UNSPECIFIED', 'PICKUP_ACCESS_DIFFICULT', 'PICKUP_TOO_FAR', 'DELIVERY_TOO_FAR', 'INSUFFICIENT_ESCROW', 'SCHEDULE_CONFLICT', 'VEHICLE_CARGO_MISMATCH', 'OTHER')",
  ck_offer_outcome_note:
    'reason_note IS NULL OR (char_length(reason_note) BETWEEN 1 AND 500 AND reason_note = btrim(reason_note))',
  ck_offer_outcome_other_note:
    "reason_code IS DISTINCT FROM 'OTHER' OR reason_note IS NOT NULL",
} as const;

/**
 * Immutable outcome of one initial offer for one parent order. Written in the
 * transaction that wins the offer close/acceptance; later RETRY_EXHAUSTED
 * marking on the manifest never rewrites it.
 */
@Entity('dispatch_offer_outcomes')
@Unique('uq_offer_outcome_manifest_parent', ['manifestId', 'parentOrderId'])
@Unique('uq_offer_outcome_seq', ['seq'])
@Index('idx_offer_outcome_scope_seq', ['scopeFingerprint', 'seq'])
@Index('idx_offer_outcome_parent_seq', ['parentOrderId', 'seq'])
@Check('ck_offer_outcome_kind', OFFER_OUTCOME_CHECKS.ck_offer_outcome_kind)
@Check('ck_offer_outcome_scope', OFFER_OUTCOME_CHECKS.ck_offer_outcome_scope)
@Check(
  'ck_offer_outcome_attempt',
  OFFER_OUTCOME_CHECKS.ck_offer_outcome_attempt,
)
@Check('ck_offer_outcome_reason', OFFER_OUTCOME_CHECKS.ck_offer_outcome_reason)
@Check(
  'ck_offer_outcome_reason_code',
  OFFER_OUTCOME_CHECKS.ck_offer_outcome_reason_code,
)
@Check('ck_offer_outcome_note', OFFER_OUTCOME_CHECKS.ck_offer_outcome_note)
@Check(
  'ck_offer_outcome_other_note',
  OFFER_OUTCOME_CHECKS.ck_offer_outcome_other_note,
)
export class DispatchOfferOutcome {
  @PrimaryColumn('uuid') id: string;
  /** Committed order within a scope; assigned under the parent row lock. */
  @Column({ type: 'bigint', insert: false, update: false })
  @Generated('increment')
  seq: string;
  @Column({ name: 'manifest_id', type: 'uuid' }) manifestId: string;
  @Column({ name: 'parent_order_id', type: 'uuid' }) parentOrderId: string;
  @Column({ name: 'shipment_unit_ids', type: 'uuid', array: true })
  shipmentUnitIds: string[];
  @Column({ name: 'scope_status', type: 'varchar', length: 24 })
  scopeStatus: OfferScopeStatus;
  @Column({
    name: 'scope_fingerprint',
    type: 'char',
    length: 64,
    nullable: true,
  })
  scopeFingerprint: string | null;
  @Column({ name: 'driver_id', type: 'uuid', nullable: true })
  driverId: string | null;
  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;
  @Column({ type: 'varchar', length: 20 }) outcome: DispatchOfferOutcomeKind;
  @Column({ name: 'reason_code', type: 'varchar', length: 32, nullable: true })
  reasonCode: RejectionReasonCode | null;
  @Column({ name: 'reason_note', type: 'varchar', length: 500, nullable: true })
  reasonNote: string | null;
  @Column({ name: 'offer_attempt', type: 'int' }) offerAttempt: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
