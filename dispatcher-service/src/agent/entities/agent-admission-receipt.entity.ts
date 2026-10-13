import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';

export const AGENT_ADMISSION_OPERATIONS = ['ADMIT_RUN'] as const;
export type AgentAdmissionOperation =
  (typeof AGENT_ADMISSION_OPERATIONS)[number];

/** Immutable admission identity. Cleanup eligibility does not authorize deletion. */
@Entity('agent_admission_receipts')
@Unique('uq_agent_admission_receipts_request', [
  'operation',
  'scopeHash',
  'keyHash',
])
@Index('idx_agent_admission_receipts_run', ['runId'])
@Index('idx_agent_admission_receipts_guarantee', ['guaranteeUntil'])
@Check(
  'ck_agent_admission_receipts_version',
  '"schema_version" = 1 AND "hash_version" = 1',
)
@Check('ck_agent_admission_receipts_operation', `"operation" IN ('ADMIT_RUN')`)
@Check(
  'ck_agent_admission_receipts_hashes',
  `"scope_hash" ~ '^[a-f0-9]{64}$' AND "key_hash" ~ '^[a-f0-9]{64}$' AND "request_fingerprint" ~ '^[a-f0-9]{64}$'`,
)
@Check(
  'ck_agent_admission_receipts_generation',
  '"admitted_generation" BETWEEN 0 AND 9007199254740991',
)
@Check(
  'ck_agent_admission_receipts_clock',
  '"created_at" >= "admitted_at" AND "guarantee_until" >= "created_at" + interval \'2160 hours\'',
)
export class AgentAdmissionReceipt {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_admission_receipts',
    update: false,
  })
  id!: string;

  @Column({ name: 'schema_version', type: 'smallint', update: false })
  schemaVersion!: 1;
  @Column({ name: 'hash_version', type: 'smallint', update: false })
  hashVersion!: 1;
  @Column({ type: 'varchar', length: 32, update: false })
  operation!: AgentAdmissionOperation;
  @Column({ name: 'scope_hash', type: 'varchar', length: 64, update: false })
  scopeHash!: string;
  @Column({ name: 'key_hash', type: 'varchar', length: 64, update: false })
  keyHash!: string;
  @Column({
    name: 'request_fingerprint',
    type: 'varchar',
    length: 64,
    update: false,
  })
  requestFingerprint!: string;

  @Column({ name: 'case_id', type: 'uuid', update: false })
  caseId!: string;
  @ManyToOne(() => AgentCase, {
    nullable: false,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn({
    name: 'case_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_agent_admission_receipts_case',
  })
  agentCase?: AgentCase;

  @Column({ name: 'run_id', type: 'uuid', update: false })
  runId!: string;
  @ManyToOne(() => AgentRun, {
    nullable: false,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn([
    {
      name: 'case_id',
      referencedColumnName: 'caseId',
      foreignKeyConstraintName: 'fk_agent_admission_receipts_case_run',
    },
    {
      name: 'run_id',
      referencedColumnName: 'id',
      foreignKeyConstraintName: 'fk_agent_admission_receipts_case_run',
    },
    {
      name: 'admitted_generation',
      referencedColumnName: 'generation',
      foreignKeyConstraintName: 'fk_agent_admission_receipts_case_run',
    },
  ])
  run?: AgentRun;

  @Column({ name: 'admitted_generation', type: 'bigint', update: false })
  admittedGeneration!: string;
  @Column({
    name: 'admitted_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  admittedAt!: Date;
  @Column({
    name: 'created_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  createdAt!: Date;
  @Column({
    name: 'guarantee_until',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  guaranteeUntil!: Date;
}
