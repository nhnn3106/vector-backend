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
import { AgentRun } from './agent-run.entity';

export type AgentBudgetPool = 'PROACTIVE' | 'REACTIVE';
export type AgentModelAttemptStatus =
  'ADMITTED' | 'COMPLETED' | 'TIMED_OUT' | 'PROVIDER_ERROR' | 'OUTCOME_UNKNOWN';
export type AgentModelId =
  'nvidia/nemotron-3-super-120b-a12b:free' | 'apodex/apodex-1.1-mini:free';
export type AgentProviderId = 'nvidia' | 'novita/bf16';

@Entity('agent_budget_days')
@Index('idx_agent_budget_days_history_expiry', ['historyExpiresAt'])
@Check(
  'ck_agent_budget_days_limits',
  `"global_limit" BETWEEN 0 AND 30 AND "proactive_limit" BETWEEN 0 AND 20
  AND "reactive_limit" BETWEEN 0 AND 10 AND "proactive_limit" + "reactive_limit" <= "global_limit"`,
)
@Check(
  'ck_agent_budget_days_counters',
  `"proactive_reserved" >= 0 AND "proactive_consumed" >= 0 AND "reactive_reserved" >= 0 AND "reactive_consumed" >= 0
  AND "proactive_reserved" + "proactive_consumed" <= "proactive_limit"
  AND "reactive_reserved" + "reactive_consumed" <= "reactive_limit"
  AND "proactive_reserved" + "proactive_consumed" + "reactive_reserved" + "reactive_consumed" <= "global_limit"`,
)
@Check(
  'ck_agent_budget_days_clock',
  `("created_at" AT TIME ZONE 'UTC')::date = "day"
  AND "history_expires_at" = (("day" + 1)::timestamp AT TIME ZONE 'UTC') + interval '7776000 seconds'`,
)
export class AgentBudgetDay {
  @PrimaryColumn({
    type: 'date',
    primaryKeyConstraintName: 'pk_agent_budget_days',
    update: false,
  })
  day: string;
  @Column({ name: 'global_limit', type: 'smallint', update: false })
  globalLimit: number;
  @Column({ name: 'proactive_limit', type: 'smallint', update: false })
  proactiveLimit: number;
  @Column({ name: 'reactive_limit', type: 'smallint', update: false })
  reactiveLimit: number;
  @Column({ name: 'proactive_reserved', type: 'smallint' })
  proactiveReserved: number;
  @Column({ name: 'proactive_consumed', type: 'smallint' })
  proactiveConsumed: number;
  @Column({ name: 'reactive_reserved', type: 'smallint' })
  reactiveReserved: number;
  @Column({ name: 'reactive_consumed', type: 'smallint' })
  reactiveConsumed: number;
  @Column({
    name: 'created_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  createdAt: Date;
  @Column({
    name: 'history_expires_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  historyExpiresAt: Date;
}

@Entity('agent_budget_reservations')
@Unique('uq_agent_budget_reservations_request', ['reservationRequestId'])
@Unique('uq_agent_budget_reservations_binding', [
  'id',
  'runId',
  'pool',
  'budgetDay',
  'leaseVersion',
])
@Index('idx_agent_budget_reservations_run_day', ['runId', 'budgetDay'])
@Index('idx_agent_budget_reservations_outstanding', ['budgetDay'], {
  where: '"consumed_calls" + "released_calls" < "granted_calls"',
})
@Index('idx_agent_budget_reservations_history_expiry', ['historyExpiresAt'])
@Check(
  'ck_agent_budget_reservations_pool',
  `"pool" IN ('PROACTIVE','REACTIVE')`,
)
@Check('ck_agent_budget_reservations_lease', '"lease_version" > 0')
@Check(
  'ck_agent_budget_reservations_accounting',
  `"granted_calls" BETWEEN 1 AND 2 AND "consumed_calls" >= 0 AND "released_calls" >= 0
  AND "consumed_calls" + "released_calls" <= "granted_calls"`,
)
@Check(
  'ck_agent_budget_reservations_closed',
  `("consumed_calls" + "released_calls" < "granted_calls" AND "closed_at" IS NULL)
  OR ("consumed_calls" + "released_calls" = "granted_calls" AND "closed_at" IS NOT NULL AND "closed_at" >= "created_at")`,
)
@Check(
  'ck_agent_budget_reservations_clock',
  `("created_at" AT TIME ZONE 'UTC')::date = "budget_day"
  AND "history_expires_at" = "created_at" + interval '7776000 seconds'`,
)
export class AgentBudgetReservation {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_budget_reservations',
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
    foreignKeyConstraintName: 'fk_agent_budget_reservations_run',
  })
  run?: AgentRun;
  @Column({ name: 'budget_day', type: 'date', update: false })
  budgetDay: string;
  @ManyToOne(() => AgentBudgetDay, {
    nullable: false,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn({
    name: 'budget_day',
    referencedColumnName: 'day',
    foreignKeyConstraintName: 'fk_agent_budget_reservations_day',
  })
  day?: AgentBudgetDay;
  @Column({ type: 'varchar', length: 16, update: false }) pool: AgentBudgetPool;
  @Column({ name: 'reservation_request_id', type: 'uuid', update: false })
  reservationRequestId: string;
  @Column({ name: 'lease_version', type: 'bigint', update: false })
  leaseVersion: string;
  @Column({ name: 'granted_calls', type: 'smallint', update: false })
  grantedCalls: number;
  @Column({ name: 'consumed_calls', type: 'smallint' }) consumedCalls: number;
  @Column({ name: 'released_calls', type: 'smallint' }) releasedCalls: number;
  @Column({
    name: 'created_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  createdAt: Date;
  @Column({
    name: 'closed_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  closedAt: Date | null;
  @Column({
    name: 'history_expires_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  historyExpiresAt: Date;
}

@Entity('agent_model_attempts')
@Unique('uq_agent_model_attempts_run_number', ['runId', 'attemptNo'])
@Index('idx_agent_model_attempts_reservation', [
  'reservationId',
  'runId',
  'pool',
  'budgetDay',
  'leaseVersion',
])
@Index('idx_agent_model_attempts_pending', ['admittedAt'], {
  where: '"status" = \'ADMITTED\'',
})
@Index('idx_agent_model_attempts_projection_expiry', ['projectionExpiresAt'], {
  where: '"projection_purged_at" IS NULL',
})
@Index('idx_agent_model_attempts_history_expiry', ['historyExpiresAt'])
@Check(
  'ck_agent_model_attempts_identity',
  `"attempt_no" BETWEEN 1 AND 4 AND "pool" IN ('PROACTIVE','REACTIVE')
  AND "lease_version" > 0 AND "worker_fence_version" > 0`,
)
@Check(
  'ck_agent_model_attempts_provider',
  `("model_id" = 'nvidia/nemotron-3-super-120b-a12b:free' AND "provider_id" = 'nvidia')
  OR ("model_id" = 'apodex/apodex-1.1-mini:free' AND "provider_id" = 'novita/bf16')`,
)
@Check(
  'ck_agent_model_attempts_actual_provider',
  `("actual_model_id" IS NULL AND "actual_provider_id" IS NULL)
  OR ("actual_model_id" IS NOT NULL AND "actual_provider_id" IS NOT NULL
    AND "actual_model_id" = "model_id" AND "actual_provider_id" = "provider_id")`,
)
@Check(
  'ck_agent_model_attempts_metadata',
  `"request_fingerprint" ~ '^[a-f0-9]{64}$'
  AND ("error_code" IS NULL OR "error_code" ~ '^[A-Z][A-Z0-9_]{0,79}$')
  AND ("http_status" IS NULL OR "http_status" BETWEEN 100 AND 599)
  AND ("latency_ms" IS NULL OR "latency_ms" BETWEEN 0 AND 90000)
  AND ("cost_usd" IS NULL OR "cost_usd" BETWEEN 0 AND 99999999.999999999999)
  AND ("cost_usd" IS NULL OR "cost_usd" = 0 OR
    ("status" = 'PROVIDER_ERROR' AND "error_code" IS NOT NULL AND "error_code" = 'COST_POLICY_VIOLATION'))`,
)
@Check(
  'ck_agent_model_attempts_usage',
  `("input_tokens" IS NULL AND "output_tokens" IS NULL AND "total_tokens" IS NULL)
  OR ("input_tokens" IS NOT NULL AND "output_tokens" IS NOT NULL AND "total_tokens" IS NOT NULL
    AND "input_tokens" BETWEEN 0 AND 1000000 AND "output_tokens" BETWEEN 0 AND 1000000
    AND "total_tokens" = "input_tokens" + "output_tokens")`,
)
@Check(
  'ck_agent_model_attempts_state',
  `("status" = 'ADMITTED' AND "finished_at" IS NULL AND "error_code" IS NULL AND "http_status" IS NULL
    AND "latency_ms" IS NULL AND "input_tokens" IS NULL AND "output_tokens" IS NULL AND "total_tokens" IS NULL AND "cost_usd" IS NULL
    AND "actual_model_id" IS NULL AND "actual_provider_id" IS NULL)
  OR ("status" = 'COMPLETED' AND "finished_at" IS NOT NULL AND "error_code" IS NULL AND "http_status" IS NOT NULL AND "http_status" BETWEEN 200 AND 299)
  OR ("status" = 'PROVIDER_ERROR' AND "finished_at" IS NOT NULL AND "error_code" IS NOT NULL)
  OR ("status" IN ('TIMED_OUT','OUTCOME_UNKNOWN') AND "finished_at" IS NOT NULL AND "error_code" IS NOT NULL
    AND "http_status" IS NULL AND "input_tokens" IS NULL AND "output_tokens" IS NULL AND "total_tokens" IS NULL AND "cost_usd" IS NULL
    AND "actual_model_id" IS NULL AND "actual_provider_id" IS NULL
    AND (("status" = 'TIMED_OUT' AND "error_code" = 'MODEL_TIMEOUT') OR ("status" = 'OUTCOME_UNKNOWN' AND "error_code" = 'OUTCOME_UNKNOWN')))`,
)
@Check(
  'ck_agent_model_attempts_clock',
  `("admitted_at" AT TIME ZONE 'UTC')::date = "budget_day"
  AND ("finished_at" IS NULL OR "finished_at" >= "admitted_at")
  AND "projection_expires_at" = "admitted_at" + interval '2592000 seconds'
  AND "history_expires_at" = "admitted_at" + interval '7776000 seconds'`,
)
@Check(
  'ck_agent_model_attempts_projection',
  `("input_projection_text" IS NOT NULL AND "projection_purged_at" IS NULL AND octet_length("input_projection_text") <= 49152
    AND (jsonb_typeof("input_projection_text"::jsonb) = 'object' AND "input_projection_text"::jsonb -> 'schemaVersion' = '1'::jsonb) IS TRUE)
  OR ("input_projection_text" IS NULL AND "projection_purged_at" IS NOT NULL AND "projection_purged_at" >= "projection_expires_at")`,
)
/** Each row is a consumed admission, including timeouts/429/unknown outcomes. Atomic
 * budget consumption, attempt numbering and dispatch fencing are repository duties. */
export class AgentModelAttempt {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_model_attempts',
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
    foreignKeyConstraintName: 'fk_agent_model_attempts_run',
  })
  run?: AgentRun;
  @Column({ name: 'reservation_id', type: 'uuid', update: false })
  reservationId: string;
  @Column({ type: 'varchar', length: 16, update: false }) pool: AgentBudgetPool;
  @Column({ name: 'budget_day', type: 'date', update: false })
  budgetDay: string;
  @Column({ name: 'lease_version', type: 'bigint', update: false })
  leaseVersion: string;
  @ManyToOne(() => AgentBudgetReservation, {
    nullable: false,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn([
    {
      name: 'reservation_id',
      referencedColumnName: 'id',
      foreignKeyConstraintName: 'fk_agent_model_attempts_reservation_binding',
    },
    {
      name: 'run_id',
      referencedColumnName: 'runId',
      foreignKeyConstraintName: 'fk_agent_model_attempts_reservation_binding',
    },
    {
      name: 'pool',
      referencedColumnName: 'pool',
      foreignKeyConstraintName: 'fk_agent_model_attempts_reservation_binding',
    },
    {
      name: 'budget_day',
      referencedColumnName: 'budgetDay',
      foreignKeyConstraintName: 'fk_agent_model_attempts_reservation_binding',
    },
    {
      name: 'lease_version',
      referencedColumnName: 'leaseVersion',
      foreignKeyConstraintName: 'fk_agent_model_attempts_reservation_binding',
    },
  ])
  reservation?: AgentBudgetReservation;
  @Column({ name: 'attempt_no', type: 'smallint', update: false })
  attemptNo: number;
  @Column({ name: 'lease_owner', type: 'uuid', update: false })
  leaseOwner: string;
  @Column({ name: 'worker_fence_version', type: 'bigint', update: false })
  workerFenceVersion: string;
  @Column({ name: 'model_id', type: 'varchar', length: 80, update: false })
  modelId: AgentModelId;
  @Column({ name: 'provider_id', type: 'varchar', length: 32, update: false })
  providerId: AgentProviderId;
  @Column({
    name: 'request_fingerprint',
    type: 'varchar',
    length: 64,
    update: false,
  })
  requestFingerprint: string;
  @Column({ type: 'varchar', length: 20 }) status: AgentModelAttemptStatus;
  @Column({
    name: 'admitted_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  admittedAt: Date;
  @Column({
    name: 'finished_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  finishedAt: Date | null;
  @Column({ name: 'error_code', type: 'varchar', length: 80, nullable: true })
  errorCode: string | null;
  @Column({ name: 'http_status', type: 'smallint', nullable: true })
  httpStatus: number | null;
  @Column({ name: 'latency_ms', type: 'integer', nullable: true }) latencyMs:
    number | null;
  @Column({
    name: 'actual_model_id',
    type: 'varchar',
    length: 80,
    nullable: true,
  })
  actualModelId: AgentModelId | null;
  @Column({
    name: 'actual_provider_id',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  actualProviderId: AgentProviderId | null;
  @Column({ name: 'input_tokens', type: 'integer', nullable: true })
  inputTokens: number | null;
  @Column({ name: 'output_tokens', type: 'integer', nullable: true })
  outputTokens: number | null;
  @Column({ name: 'total_tokens', type: 'integer', nullable: true })
  totalTokens: number | null;
  @Column({
    name: 'cost_usd',
    type: 'numeric',
    precision: 20,
    scale: 12,
    nullable: true,
  })
  costUsd: string | null;
  @Column({
    name: 'input_projection_text',
    type: 'text',
    nullable: true,
    select: false,
  })
  inputProjectionText: string | null;
  @Column({
    name: 'projection_expires_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  projectionExpiresAt: Date;
  @Column({
    name: 'projection_purged_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  projectionPurgedAt: Date | null;
  @Column({
    name: 'history_expires_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  historyExpiresAt: Date;
}
