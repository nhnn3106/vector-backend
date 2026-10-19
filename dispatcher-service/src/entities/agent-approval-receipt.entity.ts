import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { Manifest } from './manifest.entity';

export const APPROVAL_RECEIPT_CHECKS = {
  ck_agent_approval_version: 'schema_version = 1',
  ck_agent_approval_proposal_hash: "proposal_id ~ '^[a-f0-9]{64}$'",
  ck_agent_approval_decision_hash: "decision_fingerprint ~ '^[a-f0-9]{64}$'",
  ck_agent_approval_request_hash: "request_fingerprint ~ '^[a-f0-9]{64}$'",
  ck_agent_approval_actor: 'char_length(actor_id) BETWEEN 1 AND 200',
  ck_agent_approval_reason:
    'reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason = btrim(reason))',
  ck_agent_approval_result:
    "(action = 'APPROVE' AND status = 'OFFERED' AND manifest_id IS NOT NULL) OR (action = 'REJECT' AND status = 'REJECTED' AND manifest_id IS NULL)",
  ck_agent_approval_clock: 'updated_at = created_at',
} as const;

/** A final human action, separate from the immutable Agent Decision in Agent storage. */
@Entity('agent_approval_receipts')
@Unique('uq_agent_approval_idempotency', ['idempotencyKey'])
@Unique('uq_agent_approval_proposal', ['proposalId'])
@Unique('uq_agent_approval_manifest', ['manifestId'])
@Check(
  'ck_agent_approval_version',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_version,
)
@Check(
  'ck_agent_approval_proposal_hash',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_proposal_hash,
)
@Check(
  'ck_agent_approval_decision_hash',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_decision_hash,
)
@Check(
  'ck_agent_approval_request_hash',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_request_hash,
)
@Check(
  'ck_agent_approval_actor',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_actor,
)
@Check(
  'ck_agent_approval_reason',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_reason,
)
@Check(
  'ck_agent_approval_result',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_result,
)
@Check(
  'ck_agent_approval_clock',
  APPROVAL_RECEIPT_CHECKS.ck_agent_approval_clock,
)
export class AgentApprovalReceipt {
  @PrimaryColumn({
    name: 'receipt_id',
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_approval_receipts',
  })
  receiptId!: string;
  @Column({ name: 'schema_version', type: 'smallint', update: false })
  schemaVersion!: 1;
  @Column({ name: 'idempotency_key', type: 'uuid', update: false })
  idempotencyKey!: string;
  @Column({ name: 'case_id', type: 'uuid', update: false }) caseId!: string;
  @Column({ name: 'decision_id', type: 'uuid', update: false })
  decisionId!: string;
  @Column({ name: 'proposal_id', type: 'varchar', length: 64, update: false })
  proposalId!: string;
  @Column({
    name: 'decision_fingerprint',
    type: 'varchar',
    length: 64,
    update: false,
  })
  decisionFingerprint!: string;
  @Column({
    name: 'request_fingerprint',
    type: 'varchar',
    length: 64,
    update: false,
  })
  requestFingerprint!: string;
  @Column({ name: 'actor_id', type: 'varchar', length: 200, update: false })
  actorId!: string;
  @Column({ type: 'varchar', length: 7, update: false }) action!:
    'APPROVE' | 'REJECT';
  @Column({ type: 'varchar', length: 8, update: false }) status!:
    'OFFERED' | 'REJECTED';
  @Column({ type: 'varchar', length: 500, nullable: true, update: false })
  reason!: string | null;
  @Column({ name: 'manifest_id', type: 'uuid', nullable: true, update: false })
  manifestId!: string | null;
  @ManyToOne(() => Manifest, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'manifest_id',
    foreignKeyConstraintName: 'fk_agent_approval_manifest',
  })
  manifest?: Manifest | null;
  @Column({
    name: 'created_at',
    type: 'timestamptz',
    default: () => 'now()',
    update: false,
  })
  createdAt!: Date;
  @Column({
    name: 'updated_at',
    type: 'timestamptz',
    default: () => 'now()',
    update: false,
  })
  updatedAt!: Date;
}
