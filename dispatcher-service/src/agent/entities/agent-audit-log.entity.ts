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
  RETENTION_ACTION: [
    'operationId',
    'action',
    'target',
    'evidenceCount',
    'attemptCount',
    'deletedRowCount',
  ],
} as const;
export type AgentAuditEventCode = keyof typeof AGENT_AUDIT_DETAIL_KEYS;
const eventCodes = Object.keys(AGENT_AUDIT_DETAIL_KEYS);
const detailsShape = Object.entries(AGENT_AUDIT_DETAIL_KEYS)
  .map(([code, keys]) => {
    const allowed = `ARRAY[${keys.map((key) => `'${key}'`).join(',')}]::text[]`;
    return `("event_code" = '${code}' AND "details" ?& ${allowed} AND "details" - ${allowed} = '{}'::jsonb)`;
  })
  .join(' OR ');

// Pure SQL construction over fixed internal keys, never caller/model input.
const value = (key: string) => `("details" -> '${key}')`;
const text = (key: string) => `("details" ->> '${key}')`;
const stringPattern = (key: string, pattern: string) =>
  `(jsonb_typeof(${value(key)}) = 'string' AND ${text(key)} ~ '${pattern}')`;
const enumValue = (key: string, values: readonly string[]) =>
  `(jsonb_typeof(${value(key)}) = 'string' AND ${text(key)} IN (${values.map((item) => `'${item}'`).join(',')}))`;
const jsonNull = (key: string) => `${value(key)} = 'null'::jsonb`;
// A JSONB number already has PostgreSQL numeric representation. Keep its conversion
// inside CASE; AND evaluation order must never be used as a cast safety barrier.
const numberValue = (key: string) =>
  `(CASE WHEN jsonb_typeof(${value(key)}) = 'number' THEN ${text(key)}::numeric ELSE NULL END)`;
const integerValue = (key: string, min: number, max: number) => {
  const number = numberValue(key);
  return `(${number} BETWEEN ${min} AND ${max} AND trunc(${number}) = ${number})`;
};
// Matches the pinned C1 z.uuid() rules, including nil/max sentinels, not PG's
// more permissive UUID input parser. Calendar regex permits year 0000 like z.iso.date().
const uuidPattern =
  '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$';
const datePattern =
  '^([0-9][0-9][2468][048]-02-29|[0-9][0-9][13579][26]-02-29|[0-9][0-9]0[48]-02-29|[02468][048]00-02-29|[13579][26]00-02-29|[0-9]{4}-(0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|[0-9]{4}-(0[469]|11)-(0[1-9]|[12][0-9]|30)|[0-9]{4}-02-(0[1-9]|1[0-9]|2[0-8]))$';
const statuses = [
  'QUEUED',
  'RUNNING',
  'RETRY_WAIT',
  'SUCCEEDED',
  'SKIPPED',
  'FAILED',
  'TIMED_OUT',
];
const eventCheck = (event: AgentAuditEventCode, predicate: string) => {
  const keys = `ARRAY[${AGENT_AUDIT_DETAIL_KEYS[event].map((key) => `'${key}'`).join(',')}]::text[]`;
  return `(CASE WHEN "event_code" <> '${event}' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ${keys} AND "details" - ${keys} = '{}'::jsonb
    AND (${predicate})) IS TRUE ELSE FALSE END END) IS TRUE`;
};
const generationCheck = `CASE WHEN ${stringPattern('generation', '^(0|[1-9][0-9]{0,15})$')}
  THEN ${text('generation')}::numeric <= 9007199254740991 ELSE FALSE END`;
const costPattern = '^(0|[1-9][0-9]{0,7})([.][0-9]{1,12})?$';
const model = text('model');
const provider = text('provider');
const outcome = text('outcome');
const reason = text('reason');
const allUsageNull = ['inputTokens', 'outputTokens', 'totalTokens']
  .map(jsonNull)
  .join(' AND ');
const actualNull = `${jsonNull('actualModel')} AND ${jsonNull('actualProvider')}`;
const modelCheck = `
  ${integerValue('attemptNo', 1, 4)}
  AND ${enumValue('outcome', ['ADMITTED', 'COMPLETED', 'TIMED_OUT', 'PROVIDER_ERROR', 'OUTCOME_UNKNOWN'])}
  AND jsonb_typeof(${value('model')}) = 'string' AND jsonb_typeof(${value('provider')}) = 'string'
  AND ((${model} = 'nvidia/nemotron-3-super-120b-a12b:free' AND ${provider} = 'nvidia')
    OR (${model} = 'apodex/apodex-1.1-mini:free' AND ${provider} = 'novita/bf16'))
  AND ((${actualNull}) OR (jsonb_typeof(${value('actualModel')}) = 'string'
    AND jsonb_typeof(${value('actualProvider')}) = 'string'
    AND ${text('actualModel')} = ${model} AND ${text('actualProvider')} = ${provider}))
  AND ((${allUsageNull}) OR (${integerValue('inputTokens', 0, 1000000)}
    AND ${integerValue('outputTokens', 0, 1000000)} AND ${integerValue('totalTokens', 0, 2000000)}
    AND ${numberValue('totalTokens')} = ${numberValue('inputTokens')} + ${numberValue('outputTokens')}))
  AND (${jsonNull('costUsd')} OR (${stringPattern('costUsd', costPattern)}
    AND (${text('costUsd')} ~ '^0([.]0+)?$'
      OR (${outcome} = 'PROVIDER_ERROR' AND ${reason} = 'COST_POLICY_VIOLATION'))))
  AND ((${outcome} IN ('ADMITTED','COMPLETED') AND ${jsonNull('reason')})
    OR (${outcome} = 'TIMED_OUT' AND ${enumValue('reason', ['MODEL_TIMEOUT'])})
    OR (${outcome} = 'OUTCOME_UNKNOWN' AND ${enumValue('reason', ['OUTCOME_UNKNOWN'])})
    OR (${outcome} = 'PROVIDER_ERROR' AND ${enumValue('reason', ['PROVIDER_ERROR', 'RATE_LIMITED', 'COST_POLICY_VIOLATION'])}))
  AND (${outcome} NOT IN ('ADMITTED','TIMED_OUT','OUTCOME_UNKNOWN')
    OR ((${actualNull}) AND (${allUsageNull}) AND ${jsonNull('costUsd')}))`;

export const AGENT_AUDIT_SCALAR_CHECKS = {
  ck_agent_audit_log_retention_details: eventCheck(
    'RETENTION_ACTION',
    `${stringPattern('operationId', uuidPattern)}
    AND lower(${text('operationId')}) = "id"::text
    AND "case_id" IS NOT NULL AND "run_id" IS NULL
    AND ${enumValue('action', ['CONTENT_PURGE', 'HISTORY_DELETE'])}
    AND ${enumValue('target', ['EVIDENCE', 'MODEL_INPUT', 'RUN_HISTORY'])}
    AND ${integerValue('evidenceCount', 0, 1000)}
    AND ${integerValue('attemptCount', 0, 1000)}
    AND ${integerValue('deletedRowCount', 0, 1000)}
    AND ((${text('action')} = 'CONTENT_PURGE' AND ${numberValue('deletedRowCount')} = 0
      AND ((${text('target')} = 'EVIDENCE' AND ${numberValue('evidenceCount')} > 0 AND ${numberValue('attemptCount')} = 0)
        OR (${text('target')} = 'MODEL_INPUT' AND ${numberValue('attemptCount')} > 0 AND ${numberValue('evidenceCount')} = 0)))
      OR (${text('action')} = 'HISTORY_DELETE' AND ${text('target')} = 'RUN_HISTORY'
        AND ${numberValue('deletedRowCount')} > 0 AND ${numberValue('evidenceCount')} = 0 AND ${numberValue('attemptCount')} = 0))`,
  ),
  ck_agent_audit_log_case_details: eventCheck(
    'CASE_REGISTERED',
    enumValue('caseKind', [
      'REDISPATCH_EXHAUSTED',
      'SYNTHETIC',
      'CASCADING_REJECTION',
      'MULTI_VEHICLE_SPLIT',
    ]),
  ),
  ck_agent_audit_log_admission_details: eventCheck(
    'RUN_ADMITTED',
    `(${generationCheck}) AND ${enumValue('trigger', ['PROACTIVE', 'REACTIVE', 'SMOKE'])}`,
  ),
  ck_agent_audit_log_state_details: eventCheck(
    'RUN_STATE_CHANGED',
    `${enumValue('fromStatus', statuses)} AND ${enumValue('toStatus', statuses)} AND ${text('fromStatus')} <> ${text('toStatus')}`,
  ),
  ck_agent_audit_log_budget_details: eventCheck(
    'BUDGET_RESERVED',
    `${stringPattern('reservationId', uuidPattern)} AND ${enumValue('pool', ['PROACTIVE', 'REACTIVE'])} AND ${stringPattern('utcDay', datePattern)} AND ${integerValue('grantedCalls', 1, 2)}`,
  ),
  ck_agent_audit_log_model_details: eventCheck(
    'MODEL_ATTEMPT_RECORDED',
    modelCheck,
  ),
  ck_agent_audit_log_hold_details: eventCheck(
    'RETENTION_HOLD_CHANGED',
    `${enumValue('holderType', ['WORKFLOW', 'ADMISSION_RECEIPT', 'RECOVERY'])} AND ${stringPattern('holderId', uuidPattern)} AND ${enumValue('state', ['ACTIVE', 'RELEASED'])}`,
  ),
  ck_agent_audit_log_replay_details: eventCheck(
    'ADMISSION_REPLAY',
    `${stringPattern('receiptId', uuidPattern)} AND ${enumValue('outcome', ['REPLAY', 'CONFLICT', 'EXPIRED'])}`,
  ),
} as const;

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
  `(CASE WHEN jsonb_typeof("details") = 'object' THEN (${detailsShape}) IS TRUE ELSE FALSE END) IS TRUE`,
)
@Check(
  'ck_agent_audit_log_details_bytes',
  `octet_length(convert_to("details"::text, 'UTF8')) <= 8192`,
)
@Check(
  'ck_agent_audit_log_run_scope',
  `("event_code" IN ('CASE_REGISTERED','ADMISSION_REPLAY','RETENTION_ACTION') AND "run_id" IS NULL)
 OR ("event_code" NOT IN ('CASE_REGISTERED','ADMISSION_REPLAY','RETENTION_ACTION') AND "run_id" IS NOT NULL)`,
)
@Check(
  'ck_agent_audit_log_retention_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_retention_details,
)
@Check(
  'ck_agent_audit_log_case_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_case_details,
)
@Check(
  'ck_agent_audit_log_admission_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_admission_details,
)
@Check(
  'ck_agent_audit_log_state_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_state_details,
)
@Check(
  'ck_agent_audit_log_budget_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_budget_details,
)
@Check(
  'ck_agent_audit_log_model_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_model_details,
)
@Check(
  'ck_agent_audit_log_hold_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_hold_details,
)
@Check(
  'ck_agent_audit_log_replay_details',
  AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_replay_details,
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
