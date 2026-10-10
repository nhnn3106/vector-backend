import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';

export const AGENT_AUDIT_DETAIL_KEYS = {
  CASE_REGISTERED: ['caseKind'],
  RUN_ADMITTED: ['generation', 'trigger'],
  RUN_STATE_CHANGED: ['fromStatus', 'toStatus'],
  BUDGET_RESERVED: ['reservationId', 'pool', 'utcDay', 'grantedCalls'],
  MODEL_ATTEMPT_RECORDED: [
    'attemptNo',
    'outcome',
    'model',
    'provider',
    'actualModel',
    'actualProvider',
    'reason',
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'costUsd',
  ],
  RETENTION_HOLD_CHANGED: ['holderType', 'holderId', 'state'],
  ADMISSION_REPLAY: ['receiptId', 'outcome'],
} as const;
export type AgentAuditEventCode = keyof typeof AGENT_AUDIT_DETAIL_KEYS;
const eventCodes = Object.keys(AGENT_AUDIT_DETAIL_KEYS);
const detailsShape = Object.entries(AGENT_AUDIT_DETAIL_KEYS)
  .map(([code, keys]) => {
    const allowed = `ARRAY[${keys.map((key) => `'${key}'`).join(',')}]::text[]`;
    return `("event_code" = '${code}' AND "details" ?& ${allowed} AND "details" - ${allowed} = '{}'::jsonb)`;
  })
  .join(' OR ');

/** Append-only business history; ORM update flags are not PostgreSQL access control. */
@Entity('agent_audit_log')
@Index('idx_agent_audit_log_case_event', ['caseId', 'eventCode', 'occurredAt'])
@Index('idx_agent_audit_log_run', ['runId', 'occurredAt'], {
  where: '"run_id" IS NOT NULL',
})
@Index('idx_agent_audit_log_history', ['historyExpiresAt'])
@Check('ck_agent_audit_log_version', '"schema_version" = 1')
@Check(
  'ck_agent_audit_log_event',
  `"event_code" IN (${eventCodes.map((code) => `'${code}'`).join(',')})`,
)
@Check('ck_agent_audit_log_actor', `"actor_ref" ~ '^actor_[a-f0-9]{64}$'`)
@Check(
  'ck_agent_audit_log_clock',
  `"created_at" >= "occurred_at" AND "history_expires_at" = "occurred_at" + interval '2160 hours'`,
)
@Check(
  'ck_agent_audit_log_details',
  `(jsonb_typeof("details") = 'object' AND (${detailsShape})) IS TRUE`,
)
@Check(
  'ck_agent_audit_log_details_bytes',
  `octet_length(convert_to("details"::text, 'UTF8')) <= 8192`,
)
@Check(
  'ck_agent_audit_log_run_scope',
  `("event_code" IN ('CASE_REGISTERED','ADMISSION_REPLAY') AND "run_id" IS NULL)
 OR ("event_code" NOT IN ('CASE_REGISTERED','ADMISSION_REPLAY') AND "run_id" IS NOT NULL)`,
)
export class AgentAuditLog {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_audit_log',
    update: false,
  })
  id!: string;
  @Column({ name: 'schema_version', type: 'smallint', update: false })
  schemaVersion!: 1;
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
    foreignKeyConstraintName: 'fk_agent_audit_log_case',
  })
  agentCase?: AgentCase;
  @Column({ name: 'run_id', type: 'uuid', nullable: true, update: false })
  runId!: string | null;
  @ManyToOne(() => AgentRun, {
    nullable: true,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn([
    {
      name: 'case_id',
      referencedColumnName: 'caseId',
      foreignKeyConstraintName: 'fk_agent_audit_log_case_run',
    },
    {
      name: 'run_id',
      referencedColumnName: 'id',
      foreignKeyConstraintName: 'fk_agent_audit_log_case_run',
    },
  ])
  run?: AgentRun | null;
  @Column({ name: 'event_code', type: 'varchar', length: 32, update: false })
  eventCode!: AgentAuditEventCode;
  @Column({ name: 'actor_ref', type: 'varchar', length: 70, update: false })
  actorRef!: string;
  @Column({ type: 'jsonb', update: false, select: false })
  details!: Record<string, unknown>;
  @Column({
    name: 'occurred_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  occurredAt!: Date;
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
