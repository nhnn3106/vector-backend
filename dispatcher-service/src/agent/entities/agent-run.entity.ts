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
import type { AgentRunSnapshot } from '../contracts/agent.schemas';
import type { AgentConfig } from '../agent-config';
import { AgentCase } from './agent-case.entity';

@Entity('agent_runs')
@Unique('uq_agent_runs_case_generation', ['caseId', 'generation'])
@Unique('uq_agent_runs_case_id', ['caseId', 'id'])
@Unique('uq_agent_runs_case_id_generation', ['caseId', 'id', 'generation'])
@Index('uq_agent_runs_active_case', ['caseId'], {
  unique: true,
  where: "\"status\" IN ('QUEUED', 'RUNNING', 'RETRY_WAIT')",
})
@Index('idx_agent_runs_queue', ['createdAt'], {
  where: '"status" = \'QUEUED\'',
})
@Index('idx_agent_runs_retry', ['nextAttemptAt'], {
  where: '"status" = \'RETRY_WAIT\'',
})
@Index('idx_agent_runs_deadline', ['runDeadlineAt'], {
  where: "\"status\" IN ('RUNNING', 'RETRY_WAIT')",
})
@Index('idx_agent_runs_history_expiry', ['historyExpiresAt'])
@Check(
  'ck_agent_runs_versions',
  `"schema_version" = 1 AND "policy_version" ~ '^[a-zA-Z0-9.-]{1,64}$'`,
)
@Check(
  'ck_agent_runs_generation',
  '"generation" BETWEEN 0 AND 9007199254740991',
)
@Check(
  'ck_agent_runs_enums',
  `"status" IN ('QUEUED','RUNNING','RETRY_WAIT','SUCCEEDED','SKIPPED','FAILED','TIMED_OUT')
  AND ("phase" IS NULL OR "phase" IN ('VALIDATING','INVESTIGATING','SIMULATING','RECOMMENDING','PERSISTING'))
  AND "trigger" IN ('PROACTIVE','REACTIVE','SMOKE')
  AND "outcome" IN ('PROPOSAL','ADVISORY','NONE')
  AND "reasoning_mode" IN ('LLM','DETERMINISTIC')
  AND ("error_code" IS NULL OR "error_code" ~ '^[A-Z][A-Z0-9_]{0,79}$')`,
)
@Check(
  'ck_agent_runs_counters',
  '"infrastructure_attempts" BETWEEN 0 AND 3 AND "model_http_attempts" BETWEEN 0 AND 4 AND "tool_executions" BETWEEN 0 AND 8',
)
@Check(
  'ck_agent_runs_fences',
  `"lease_version" >= 0
  AND ("lease_token" IS NULL OR ("lease_token" > 0 AND "lease_token" = "lease_version"))
  AND ("worker_fence_version" IS NULL OR "worker_fence_version" > 0)
  AND ("status" <> 'RUNNING' OR "worker_fence_version" IS NOT NULL)`,
)
@Check(
  'ck_agent_runs_lease_shape',
  `("lease_owner" IS NULL AND "lease_token" IS NULL AND "lease_expires_at" IS NULL AND "heartbeat_at" IS NULL)
  OR ("lease_owner" IS NOT NULL AND "lease_token" IS NOT NULL AND "lease_expires_at" IS NOT NULL AND "heartbeat_at" IS NOT NULL)`,
)
@Check(
  'ck_agent_runs_execution_clock',
  `("execution_started_at" IS NULL AND "run_deadline_at" IS NULL)
  OR ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "execution_started_at" >= "created_at" AND "run_deadline_at" > "execution_started_at"
    AND "run_deadline_at" <= "execution_started_at" + interval '90 seconds')`,
)
@Check(
  'ck_agent_runs_lease_clock',
  `"lease_owner" IS NULL OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "heartbeat_at" IS NOT NULL AND "lease_expires_at" IS NOT NULL
    AND "heartbeat_at" >= "execution_started_at" AND "heartbeat_at" < "run_deadline_at"
    AND "lease_expires_at" > "heartbeat_at" AND "lease_expires_at" <= "heartbeat_at" + interval '120 seconds')`,
)
@Check(
  'ck_agent_runs_running',
  `"status" <> 'RUNNING' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "lease_owner" IS NOT NULL AND "lease_token" IS NOT NULL
    AND "lease_expires_at" IS NOT NULL AND "heartbeat_at" IS NOT NULL
    AND "phase" IS NOT NULL AND "infrastructure_attempts" >= 1
    AND "lease_version" > 0 AND "next_attempt_at" IS NULL)`,
)
@Check(
  'ck_agent_runs_queued',
  `"status" <> 'QUEUED' OR
  ("lease_owner" IS NULL AND "execution_started_at" IS NULL AND "run_deadline_at" IS NULL
    AND "phase" IS NULL AND "lease_version" = 0 AND "worker_fence_version" IS NULL
    AND "infrastructure_attempts" = 0 AND "model_http_attempts" = 0
    AND "tool_executions" = 0 AND "next_attempt_at" IS NULL)`,
)
@Check(
  'ck_agent_runs_retry_wait',
  `"status" <> 'RETRY_WAIT' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "lease_owner" IS NULL AND "phase" IS NULL AND "error_code" IS NOT NULL
    AND "next_attempt_at" IS NOT NULL AND "infrastructure_attempts" BETWEEN 1 AND 2
    AND "lease_version" > 0 AND "next_attempt_at" >= "execution_started_at"
    AND "next_attempt_at" < "run_deadline_at")`,
)
@Check(
  'ck_agent_runs_terminal',
  `("status" IN ('SUCCEEDED','SKIPPED','FAILED','TIMED_OUT') AND "finished_at" IS NOT NULL
    AND "lease_owner" IS NULL AND "phase" IS NULL AND "next_attempt_at" IS NULL)
  OR ("status" IN ('QUEUED','RUNNING','RETRY_WAIT') AND "finished_at" IS NULL)`,
)
@Check(
  'ck_agent_runs_finished_clock',
  `"finished_at" IS NULL OR
  ("finished_at" >= "created_at" AND ("execution_started_at" IS NULL OR "finished_at" >= "execution_started_at"))`,
)
@Check(
  'ck_agent_runs_success',
  `"status" <> 'SUCCEEDED' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "finished_at" IS NOT NULL AND "finished_at" < "run_deadline_at")`,
)
@Check(
  'ck_agent_runs_timeout',
  `"status" <> 'TIMED_OUT' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "finished_at" IS NOT NULL AND "finished_at" >= "run_deadline_at")`,
)
@Check('ck_agent_runs_outcome', `"status" = 'SUCCEEDED' OR "outcome" = 'NONE'`)
@Check(
  'ck_agent_runs_history',
  `"updated_at" >= "created_at"
  AND (("finished_at" IS NULL AND "history_expires_at" IS NULL)
    OR ("finished_at" IS NOT NULL AND "history_expires_at" IS NOT NULL
      AND "history_expires_at" = "finished_at" + interval '7776000 seconds'))`,
)
@Check(
  'ck_agent_runs_config',
  `jsonb_typeof("config_snapshot") = 'object' AND "config_fingerprint" ~ '^[a-f0-9]{64}$'`,
)
/** Metadata only; ownership transitions require a fenced transactional repository. */
export class AgentRun {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_agent_runs' })
  id: string;
  @Column({ name: 'case_id', type: 'uuid' }) caseId: string;
  @ManyToOne(() => AgentCase, {
    nullable: false,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn({
    name: 'case_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_agent_runs_case',
  })
  agentCase?: AgentCase;
  @Column({ type: 'bigint' }) generation: string;
  @Column({ name: 'schema_version', type: 'smallint' }) schemaVersion: 1;
  @Column({ name: 'policy_version', type: 'varchar', length: 64 })
  policyVersion: string;
  @Column({ type: 'varchar', length: 16 }) trigger: AgentRunSnapshot['trigger'];
  @Column({ type: 'varchar', length: 16 }) status: AgentRunSnapshot['status'];
  @Column({ type: 'varchar', length: 16, nullable: true })
  phase: AgentRunSnapshot['phase'];
  @Column({ type: 'varchar', length: 16 }) outcome: AgentRunSnapshot['outcome'];
  @Column({ name: 'reasoning_mode', type: 'varchar', length: 16 })
  reasoningMode: AgentRunSnapshot['reasoningMode'];
  @Column({ name: 'infrastructure_attempts', type: 'smallint' })
  infrastructureAttempts: number;
  @Column({ name: 'model_http_attempts', type: 'smallint' })
  modelHttpAttempts: number;
  @Column({ name: 'tool_executions', type: 'smallint' }) toolExecutions: number;
  @Column({ name: 'lease_version', type: 'bigint' }) leaseVersion: string;
  @Column({ name: 'lease_token', type: 'bigint', nullable: true }) leaseToken:
    string | null;
  @Column({ name: 'lease_owner', type: 'uuid', nullable: true }) leaseOwner:
    string | null;
  @Column({ name: 'worker_fence_version', type: 'bigint', nullable: true })
  workerFenceVersion: string | null;
  @Column({
    name: 'lease_expires_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  leaseExpiresAt: Date | null;
  @Column({
    name: 'heartbeat_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  heartbeatAt: Date | null;
  @Column({ name: 'created_at', type: 'timestamptz', precision: 3 })
  createdAt: Date;
  @Column({
    name: 'execution_started_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  executionStartedAt: Date | null;
  @Column({
    name: 'run_deadline_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  runDeadlineAt: Date | null;
  @Column({
    name: 'next_attempt_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  nextAttemptAt: Date | null;
  @Column({
    name: 'finished_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  finishedAt: Date | null;
  @Column({ name: 'error_code', type: 'varchar', length: 80, nullable: true })
  errorCode: string | null;
  @Column({ name: 'config_snapshot', type: 'jsonb', select: false })
  configSnapshot: AgentConfig;
  @Column({ name: 'config_fingerprint', type: 'varchar', length: 64 })
  configFingerprint: string;
  @Column({ name: 'updated_at', type: 'timestamptz', precision: 3 })
  updatedAt: Date;
  @Column({
    name: 'history_expires_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  historyExpiresAt: Date | null;
}
