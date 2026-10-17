import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  Check,
} from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';

export const DECISION_MAX_BYTES = 49152;
export const DECISION_CHECKS = {
  ck_agent_decisions_version: 'schema_version = 1',
  ck_agent_decisions_kind: "kind IN ('ADVISORY','PROPOSAL_DRAFT','SKIPPED')",
  ck_agent_decisions_hash: "payload_fingerprint ~ '^[a-f0-9]{64}$'",
  ck_agent_decisions_bytes: `octet_length(snapshot_text) BETWEEN 2 AND ${DECISION_MAX_BYTES}`,
  ck_agent_decisions_clock:
    "history_expires_at = created_at + interval '2160 hours'",
  ck_agent_decisions_payload: `(jsonb_typeof(snapshot_text::jsonb) = 'object'
    AND snapshot_text::jsonb -> 'schemaVersion' = '1'::jsonb
    AND snapshot_text::jsonb ->> 'kind' = kind
    AND snapshot_text::jsonb ->> 'caseRef' = case_ref
    AND snapshot_text::jsonb -> 'persistent' = 'false'::jsonb
    AND snapshot_text::jsonb -> 'executionAuthority' = 'false'::jsonb
    AND snapshot_text::jsonb -> 'requiresHumanApproval' = 'true'::jsonb) IS TRUE`,
} as const;

@Entity('agent_decisions')
@Unique('uq_agent_decisions_run', ['runId'])
@Check('ck_agent_decisions_version', DECISION_CHECKS.ck_agent_decisions_version)
@Check('ck_agent_decisions_kind', DECISION_CHECKS.ck_agent_decisions_kind)
@Check('ck_agent_decisions_hash', DECISION_CHECKS.ck_agent_decisions_hash)
@Check('ck_agent_decisions_bytes', DECISION_CHECKS.ck_agent_decisions_bytes)
@Check('ck_agent_decisions_clock', DECISION_CHECKS.ck_agent_decisions_clock)
@Check('ck_agent_decisions_payload', DECISION_CHECKS.ck_agent_decisions_payload)
export class AgentDecision {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_decisions',
    update: false,
  })
  id!: string;
  @Column({ name: 'schema_version', type: 'smallint', update: false })
  schemaVersion!: 1;
  @Column({ name: 'case_id', type: 'uuid', update: false }) caseId!: string;
  @Column({ name: 'run_id', type: 'uuid', update: false }) runId!: string;
  @ManyToOne(() => AgentCase, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'case_id',
    foreignKeyConstraintName: 'fk_agent_decisions_case',
  })
  agentCase?: AgentCase;
  @ManyToOne(() => AgentRun, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn([
    {
      name: 'case_id',
      referencedColumnName: 'caseId',
      foreignKeyConstraintName: 'fk_agent_decisions_case_run',
    },
    {
      name: 'run_id',
      referencedColumnName: 'id',
      foreignKeyConstraintName: 'fk_agent_decisions_case_run',
    },
  ])
  run?: AgentRun;
  @Column({ name: 'case_ref', type: 'varchar', length: 80, update: false })
  caseRef!: string;
  @Column({ type: 'varchar', length: 16, update: false }) kind!:
    'ADVISORY' | 'PROPOSAL_DRAFT' | 'SKIPPED';
  @Column({ name: 'snapshot_text', type: 'text', select: false, update: false })
  snapshotText!: string;
  @Column({
    name: 'payload_fingerprint',
    type: 'varchar',
    length: 64,
    update: false,
  })
  payloadFingerprint!: string;
  @Column({
    name: 'created_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  createdAt!: Date;
  @Column({
    name: 'history_expires_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  historyExpiresAt!: Date;
}
