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
import type { z } from 'zod';
import type { AgentToolNameSchema } from '../contracts/agent.schemas';
import { AgentRun } from './agent-run.entity';

@Entity('agent_evidence')
@Unique('uq_agent_evidence_run_tool_call', ['runId', 'toolCallId'])
@Index('idx_agent_evidence_run_observed', ['runId', 'observedAt'])
@Index('idx_agent_evidence_content_expiry', ['contentExpiresAt'], {
  where: '"purged_at" IS NULL',
})
@Index('idx_agent_evidence_history_expiry', ['historyExpiresAt'])
@Check(
  'ck_agent_evidence_versions',
  '"schema_version" = 1 AND "redaction_version" = 1',
)
@Check(
  'ck_agent_evidence_tool',
  `"tool_name" IN ('get_redispatch_case','get_order_context','find_dispatch_candidates','get_dispatch_constraints','simulate_dispatch_options')`,
)
@Check('ck_agent_evidence_lease', '"lease_token" > 0')
@Check(
  'ck_agent_evidence_duration',
  '"duration_ms" BETWEEN 0 AND 9007199254740991',
)
@Check(
  'ck_agent_evidence_fingerprints',
  `"input_fingerprint" ~ '^[a-f0-9]{64}$' AND "output_fingerprint" ~ '^[a-f0-9]{64}$'`,
)
@Check(
  'ck_agent_evidence_retention',
  `"content_expires_at" = "created_at" + interval '2592000 seconds'
  AND "history_expires_at" = "created_at" + interval '7776000 seconds'`,
)
@Check(
  'ck_agent_evidence_purge',
  `("projection_text" IS NOT NULL AND "purged_at" IS NULL)
  OR ("projection_text" IS NULL AND "purged_at" IS NOT NULL AND "purged_at" >= "content_expires_at")`,
)
@Check(
  'ck_agent_evidence_projection_bytes',
  '"projection_text" IS NULL OR octet_length("projection_text") <= 8192',
)
@Check(
  'ck_agent_evidence_projection_identity',
  `"projection_text" IS NULL OR (
  jsonb_typeof("projection_text"::jsonb) = 'object'
  AND "projection_text"::jsonb -> 'schemaVersion' = '1'::jsonb
  AND "projection_text"::jsonb ->> 'toolCallId' = "tool_call_id"::text
  AND "projection_text"::jsonb ->> 'status' IN ('OK','PARTIAL','ERROR')
  AND CASE WHEN "projection_text"::jsonb ->> 'status' = 'ERROR'
    THEN "projection_text"::jsonb ->> 'toolName'
    ELSE "projection_text"::jsonb #>> '{data,toolName}' END = "tool_name"
  ) IS TRUE`,
)
/** Immutable evidence fields; only content/purge marker are updateable by controlled cleanup.
 * update:false is ORM protection, not database authorization against direct SQL. */
export class AgentEvidence {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_evidence',
    update: false,
  })
  id: string;
  @Column({ name: 'run_id', type: 'uuid', update: false }) runId: string;
  @ManyToOne(() => AgentRun, {
    nullable: false,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn({
    name: 'run_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_agent_evidence_run',
  })
  run?: AgentRun;
  @Column({ name: 'tool_call_id', type: 'uuid', update: false })
  toolCallId: string;
  @Column({ name: 'tool_name', type: 'varchar', length: 32, update: false })
  toolName: z.infer<typeof AgentToolNameSchema>;
  @Column({ name: 'schema_version', type: 'smallint', update: false })
  schemaVersion: 1;
  @Column({ name: 'redaction_version', type: 'smallint', update: false })
  redactionVersion: 1;
  @Column({ name: 'lease_token', type: 'bigint', update: false })
  leaseToken: string;
  @Column({
    name: 'observed_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  observedAt: Date;
  @Column({
    name: 'source_updated_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
    update: false,
  })
  sourceUpdatedAt: Date | null;
  @Column({
    name: 'input_fingerprint',
    type: 'varchar',
    length: 64,
    update: false,
  })
  inputFingerprint: string;
  @Column({
    name: 'output_fingerprint',
    type: 'varchar',
    length: 64,
    update: false,
  })
  outputFingerprint: string;
  @Column({ name: 'duration_ms', type: 'bigint', update: false })
  durationMs: string;
  @Column({
    name: 'projection_text',
    type: 'text',
    nullable: true,
    select: false,
  })
  projectionText: string | null;
  @Column({
    name: 'created_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  createdAt: Date;
  @Column({
    name: 'content_expires_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  contentExpiresAt: Date;
  @Column({
    name: 'history_expires_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  historyExpiresAt: Date;
  @Column({
    name: 'purged_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  purgedAt: Date | null;
}
