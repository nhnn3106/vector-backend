import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  Unique,
} from 'typeorm';

/** Facts frozen at the moment the streak crossed the threshold. */
export type RejectionWarningSnapshot = {
  rejectionCount: number;
  distinctDriverCount: number;
  windowSeconds: 900;
  offerAttempt: number;
  maxRedispatchAttempts: number;
  streakStartedAt: string;
};

export const REJECTION_WARNING_CHECKS = {
  ck_rejection_warning_fingerprint: "scope_fingerprint ~ '^[a-f0-9]{64}$'",
  ck_rejection_warning_units:
    'cardinality(shipment_unit_ids) BETWEEN 1 AND 100',
  ck_rejection_warning_threshold:
    'cardinality(threshold_outcome_ids) BETWEEN 2 AND 100 AND streak_start_outcome_id = threshold_outcome_ids[1]',
} as const;

/**
 * One early warning per rejection episode. Current counts and lifecycle are
 * read projections; this row keeps only the original threshold evidence.
 */
@Entity('dispatch_rejection_warnings')
@Unique('uq_rejection_warning_episode', [
  'scopeFingerprint',
  'streakStartOutcomeId',
])
@Index('idx_rejection_warning_parent_created', ['parentOrderId', 'createdAt'])
@Index('idx_rejection_warning_created', ['createdAt'])
@Check(
  'ck_rejection_warning_fingerprint',
  REJECTION_WARNING_CHECKS.ck_rejection_warning_fingerprint,
)
@Check(
  'ck_rejection_warning_units',
  REJECTION_WARNING_CHECKS.ck_rejection_warning_units,
)
@Check(
  'ck_rejection_warning_threshold',
  REJECTION_WARNING_CHECKS.ck_rejection_warning_threshold,
)
export class DispatchRejectionWarning {
  @PrimaryColumn('uuid') id: string;
  @Column({ name: 'source_manifest_id', type: 'uuid' })
  sourceManifestId: string;
  @Column({ name: 'parent_order_id', type: 'uuid' }) parentOrderId: string;
  @Column({ name: 'shipment_unit_ids', type: 'uuid', array: true })
  shipmentUnitIds: string[];
  @Column({ name: 'scope_fingerprint', type: 'char', length: 64 })
  scopeFingerprint: string;
  @Column({ name: 'streak_start_outcome_id', type: 'uuid' })
  streakStartOutcomeId: string;
  /** Ordered by outcome sequence; the first element is the streak start. */
  @Column({ name: 'threshold_outcome_ids', type: 'uuid', array: true })
  thresholdOutcomeIds: string[];
  @Column({ name: 'threshold_snapshot', type: 'jsonb' })
  thresholdSnapshot: RejectionWarningSnapshot;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
