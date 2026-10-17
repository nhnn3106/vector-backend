import type { MigrationInterface, QueryRunner } from 'typeorm';

// Frozen C2/G1/G2/G3 DDL. No entity discovery, runtime registration or target authority.
// Execute only through the separately approved disposable-target migration executor.
const TABLES = [
  'agent_cases',
  'agent_budget_days',
  'agent_runs',
  'agent_evidence',
  'agent_budget_reservations',
  'agent_model_attempts',
  'agent_worker_control',
  'agent_admission_receipts',
  'agent_retention_holds',
  'agent_audit_log',
] as const;

const CONSTRAINTS = [
  'pk_agent_cases',
  'uq_agent_cases_episode_key',
  'ck_agent_cases_tombstone',
  'ck_agent_cases_timestamps',
  'ck_agent_cases_generation_cursor',
  'ck_agent_cases_source_identity',
  'ck_agent_cases_state',
  'ck_agent_cases_kind',
  'pk_agent_budget_days',
  'ck_agent_budget_days_clock',
  'ck_agent_budget_days_counters',
  'ck_agent_budget_days_limits',
  'pk_agent_runs',
  'uq_agent_runs_case_id_generation',
  'uq_agent_runs_case_id',
  'uq_agent_runs_case_generation',
  'ck_agent_runs_config',
  'ck_agent_runs_history',
  'ck_agent_runs_outcome',
  'ck_agent_runs_timeout',
  'ck_agent_runs_success',
  'ck_agent_runs_finished_clock',
  'ck_agent_runs_terminal',
  'ck_agent_runs_retry_wait',
  'ck_agent_runs_queued',
  'ck_agent_runs_running',
  'ck_agent_runs_lease_clock',
  'ck_agent_runs_execution_clock',
  'ck_agent_runs_lease_shape',
  'ck_agent_runs_fences',
  'ck_agent_runs_counters',
  'ck_agent_runs_enums',
  'ck_agent_runs_generation',
  'ck_agent_runs_versions',
  'fk_agent_runs_case',
  'pk_agent_evidence',
  'uq_agent_evidence_run_tool_call',
  'ck_agent_evidence_projection_identity',
  'ck_agent_evidence_projection_bytes',
  'ck_agent_evidence_purge',
  'ck_agent_evidence_retention',
  'ck_agent_evidence_fingerprints',
  'ck_agent_evidence_duration',
  'ck_agent_evidence_lease',
  'ck_agent_evidence_tool',
  'ck_agent_evidence_versions',
  'fk_agent_evidence_run',
  'pk_agent_budget_reservations',
  'uq_agent_budget_reservations_binding',
  'uq_agent_budget_reservations_request',
  'ck_agent_budget_reservations_clock',
  'ck_agent_budget_reservations_closed',
  'ck_agent_budget_reservations_accounting',
  'ck_agent_budget_reservations_lease',
  'ck_agent_budget_reservations_pool',
  'fk_agent_budget_reservations_run',
  'fk_agent_budget_reservations_day',
  'pk_agent_model_attempts',
  'uq_agent_model_attempts_run_number',
  'ck_agent_model_attempts_projection',
  'ck_agent_model_attempts_clock',
  'ck_agent_model_attempts_state',
  'ck_agent_model_attempts_usage',
  'ck_agent_model_attempts_metadata',
  'ck_agent_model_attempts_actual_provider',
  'ck_agent_model_attempts_provider',
  'ck_agent_model_attempts_identity',
  'fk_agent_model_attempts_run',
  'fk_agent_model_attempts_reservation_binding',
  'pk_agent_worker_control',
  'ck_agent_worker_control_admission_clock',
  'ck_agent_worker_control_rate',
  'ck_agent_worker_control_lease_clock',
  'ck_agent_worker_control_clock',
  'ck_agent_worker_control_ownership',
  'ck_agent_worker_control_fence',
  'ck_agent_worker_control_singleton',
  'fk_agent_worker_control_active_run',
  'pk_agent_admission_receipts',
  'uq_agent_admission_receipts_request',
  'ck_agent_admission_receipts_clock',
  'ck_agent_admission_receipts_generation',
  'ck_agent_admission_receipts_hashes',
  'ck_agent_admission_receipts_operation',
  'ck_agent_admission_receipts_version',
  'fk_agent_admission_receipts_case',
  'fk_agent_admission_receipts_case_run',
  'pk_agent_retention_holds',
  'uq_agent_retention_holds_owner',
  'ck_agent_retention_holds_lifecycle',
  'ck_agent_retention_holds_review',
  'ck_agent_retention_holds_state',
  'ck_agent_retention_holds_holder',
  'ck_agent_retention_holds_version',
  'fk_agent_retention_holds_run',
  'pk_agent_audit_log',
  'ck_agent_audit_log_replay_details',
  'ck_agent_audit_log_hold_details',
  'ck_agent_audit_log_model_details',
  'ck_agent_audit_log_budget_details',
  'ck_agent_audit_log_state_details',
  'ck_agent_audit_log_admission_details',
  'ck_agent_audit_log_case_details',
  'ck_agent_audit_log_retention_details',
  'ck_agent_audit_log_run_scope',
  'ck_agent_audit_log_details_bytes',
  'ck_agent_audit_log_details',
  'ck_agent_audit_log_clock',
  'ck_agent_audit_log_actor',
  'ck_agent_audit_log_event',
  'ck_agent_audit_log_version',
  'fk_agent_audit_log_case',
  'fk_agent_audit_log_case_run',
] as const;

const INDEXES = [
  'pk_agent_cases',
  'uq_agent_cases_episode_key',
  'idx_agent_cases_cooldown',
  'uq_agent_cases_exhausted_manifest',
  'pk_agent_budget_days',
  'idx_agent_budget_days_history_expiry',
  'pk_agent_runs',
  'uq_agent_runs_case_id_generation',
  'uq_agent_runs_case_id',
  'uq_agent_runs_case_generation',
  'idx_agent_runs_history_expiry',
  'idx_agent_runs_deadline',
  'idx_agent_runs_retry',
  'idx_agent_runs_queue',
  'uq_agent_runs_active_case',
  'pk_agent_evidence',
  'uq_agent_evidence_run_tool_call',
  'idx_agent_evidence_history_expiry',
  'idx_agent_evidence_content_expiry',
  'idx_agent_evidence_run_observed',
  'pk_agent_budget_reservations',
  'uq_agent_budget_reservations_binding',
  'uq_agent_budget_reservations_request',
  'idx_agent_budget_reservations_history_expiry',
  'idx_agent_budget_reservations_outstanding',
  'idx_agent_budget_reservations_run_day',
  'pk_agent_model_attempts',
  'uq_agent_model_attempts_run_number',
  'idx_agent_model_attempts_history_expiry',
  'idx_agent_model_attempts_projection_expiry',
  'idx_agent_model_attempts_pending',
  'idx_agent_model_attempts_reservation',
  'pk_agent_worker_control',
  'uq_agent_worker_control_active_run',
  'pk_agent_admission_receipts',
  'uq_agent_admission_receipts_request',
  'idx_agent_admission_receipts_guarantee',
  'idx_agent_admission_receipts_run',
  'pk_agent_retention_holds',
  'uq_agent_retention_holds_owner',
  'idx_agent_retention_holds_history',
  'idx_agent_retention_holds_review',
  'idx_agent_retention_holds_active_run',
  'pk_agent_audit_log',
  'idx_agent_audit_log_history',
  'idx_agent_audit_log_run',
  'idx_agent_audit_log_case_event',
] as const;

const CREATE_TABLES = [
  `CREATE TABLE public."agent_cases" (
  "id" uuid NOT NULL,
  "case_kind" varchar(32) NOT NULL,
  "source_manifest_id" uuid,
  "episode_key" varchar(80) NOT NULL,
  "state" varchar(16) NOT NULL,
  "next_generation" bigint NOT NULL,
  "last_completed_at" timestamptz(3),
  "cooldown_until" timestamptz(3),
  "created_at" timestamptz(3) NOT NULL,
  "updated_at" timestamptz(3) NOT NULL,
  "tombstoned_at" timestamptz(3),
  CONSTRAINT "pk_agent_cases" PRIMARY KEY ("id"),
  CONSTRAINT "uq_agent_cases_episode_key" UNIQUE ("episode_key"),
  CONSTRAINT "ck_agent_cases_tombstone" CHECK (("state" = 'OPEN' AND "tombstoned_at" IS NULL)
    OR ("state" = 'TOMBSTONED'
      AND "tombstoned_at" IS NOT NULL
      AND "tombstoned_at" >= "created_at"
      AND "updated_at" >= "tombstoned_at"
      AND "last_completed_at" IS NULL
      AND "cooldown_until" IS NULL)),
  CONSTRAINT "ck_agent_cases_timestamps" CHECK ("updated_at" >= "created_at"
    AND ("last_completed_at" IS NULL OR "last_completed_at" >= "created_at")
    AND ("cooldown_until" IS NULL OR
      ("last_completed_at" IS NOT NULL AND "cooldown_until" >= "last_completed_at"))),
  CONSTRAINT "ck_agent_cases_generation_cursor" CHECK ("next_generation" BETWEEN 0 AND 9007199254740992),
  CONSTRAINT "ck_agent_cases_source_identity" CHECK (("case_kind" = 'REDISPATCH_EXHAUSTED'
      AND "source_manifest_id" IS NOT NULL
      AND "episode_key" = 'redispatch-exhausted:' || "source_manifest_id"::text)
    OR ("case_kind" = 'SYNTHETIC'
      AND "source_manifest_id" IS NULL
      AND "episode_key" = 'synthetic:' || "id"::text)),
  CONSTRAINT "ck_agent_cases_state" CHECK ("state" IN ('OPEN', 'TOMBSTONED')),
  CONSTRAINT "ck_agent_cases_kind" CHECK ("case_kind" IN ('REDISPATCH_EXHAUSTED', 'SYNTHETIC'))
)`,
  `CREATE TABLE public."agent_budget_days" (
  "day" date NOT NULL,
  "global_limit" smallint NOT NULL,
  "proactive_limit" smallint NOT NULL,
  "reactive_limit" smallint NOT NULL,
  "proactive_reserved" smallint NOT NULL,
  "proactive_consumed" smallint NOT NULL,
  "reactive_reserved" smallint NOT NULL,
  "reactive_consumed" smallint NOT NULL,
  "created_at" timestamptz(3) NOT NULL,
  "history_expires_at" timestamptz(3) NOT NULL,
  CONSTRAINT "pk_agent_budget_days" PRIMARY KEY ("day"),
  CONSTRAINT "ck_agent_budget_days_clock" CHECK (("created_at" AT TIME ZONE 'UTC')::date = "day"
  AND "history_expires_at" = (("day" + 1)::timestamp AT TIME ZONE 'UTC') + interval '7776000 seconds'),
  CONSTRAINT "ck_agent_budget_days_counters" CHECK ("proactive_reserved" >= 0 AND "proactive_consumed" >= 0 AND "reactive_reserved" >= 0 AND "reactive_consumed" >= 0
  AND "proactive_reserved" + "proactive_consumed" <= "proactive_limit"
  AND "reactive_reserved" + "reactive_consumed" <= "reactive_limit"
  AND "proactive_reserved" + "proactive_consumed" + "reactive_reserved" + "reactive_consumed" <= "global_limit"),
  CONSTRAINT "ck_agent_budget_days_limits" CHECK ("global_limit" BETWEEN 0 AND 30 AND "proactive_limit" BETWEEN 0 AND 20
  AND "reactive_limit" BETWEEN 0 AND 10 AND "proactive_limit" + "reactive_limit" <= "global_limit")
)`,
  `CREATE TABLE public."agent_runs" (
  "id" uuid NOT NULL,
  "case_id" uuid NOT NULL,
  "generation" bigint NOT NULL,
  "schema_version" smallint NOT NULL,
  "policy_version" varchar(64) NOT NULL,
  "trigger" varchar(16) NOT NULL,
  "status" varchar(16) NOT NULL,
  "phase" varchar(16),
  "outcome" varchar(16) NOT NULL,
  "reasoning_mode" varchar(16) NOT NULL,
  "infrastructure_attempts" smallint NOT NULL,
  "model_http_attempts" smallint NOT NULL,
  "tool_executions" smallint NOT NULL,
  "lease_version" bigint NOT NULL,
  "lease_token" bigint,
  "lease_owner" uuid,
  "worker_fence_version" bigint,
  "lease_expires_at" timestamptz(3),
  "heartbeat_at" timestamptz(3),
  "created_at" timestamptz(3) NOT NULL,
  "execution_started_at" timestamptz(3),
  "run_deadline_at" timestamptz(3),
  "next_attempt_at" timestamptz(3),
  "finished_at" timestamptz(3),
  "error_code" varchar(80),
  "config_snapshot" jsonb NOT NULL,
  "config_fingerprint" varchar(64) NOT NULL,
  "updated_at" timestamptz(3) NOT NULL,
  "history_expires_at" timestamptz(3),
  CONSTRAINT "pk_agent_runs" PRIMARY KEY ("id"),
  CONSTRAINT "uq_agent_runs_case_id_generation" UNIQUE ("case_id", "id", "generation"),
  CONSTRAINT "uq_agent_runs_case_id" UNIQUE ("case_id", "id"),
  CONSTRAINT "uq_agent_runs_case_generation" UNIQUE ("case_id", "generation"),
  CONSTRAINT "ck_agent_runs_config" CHECK (jsonb_typeof("config_snapshot") = 'object' AND "config_fingerprint" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "ck_agent_runs_history" CHECK ("updated_at" >= "created_at"
  AND (("finished_at" IS NULL AND "history_expires_at" IS NULL)
    OR ("finished_at" IS NOT NULL AND "history_expires_at" IS NOT NULL
      AND "history_expires_at" = "finished_at" + interval '7776000 seconds'))),
  CONSTRAINT "ck_agent_runs_outcome" CHECK ("status" = 'SUCCEEDED' OR "outcome" = 'NONE'),
  CONSTRAINT "ck_agent_runs_timeout" CHECK ("status" <> 'TIMED_OUT' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "finished_at" IS NOT NULL AND "finished_at" >= "run_deadline_at")),
  CONSTRAINT "ck_agent_runs_success" CHECK ("status" <> 'SUCCEEDED' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "finished_at" IS NOT NULL AND "finished_at" < "run_deadline_at")),
  CONSTRAINT "ck_agent_runs_finished_clock" CHECK ("finished_at" IS NULL OR
  ("finished_at" >= "created_at" AND ("execution_started_at" IS NULL OR "finished_at" >= "execution_started_at"))),
  CONSTRAINT "ck_agent_runs_terminal" CHECK (("status" IN ('SUCCEEDED','SKIPPED','FAILED','TIMED_OUT') AND "finished_at" IS NOT NULL
    AND "lease_owner" IS NULL AND "phase" IS NULL AND "next_attempt_at" IS NULL)
  OR ("status" IN ('QUEUED','RUNNING','RETRY_WAIT') AND "finished_at" IS NULL)),
  CONSTRAINT "ck_agent_runs_retry_wait" CHECK ("status" <> 'RETRY_WAIT' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "lease_owner" IS NULL AND "phase" IS NULL AND "error_code" IS NOT NULL
    AND "next_attempt_at" IS NOT NULL AND "infrastructure_attempts" BETWEEN 1 AND 2
    AND "lease_version" > 0 AND "next_attempt_at" >= "execution_started_at"
    AND "next_attempt_at" < "run_deadline_at")),
  CONSTRAINT "ck_agent_runs_queued" CHECK ("status" <> 'QUEUED' OR
  ("lease_owner" IS NULL AND "execution_started_at" IS NULL AND "run_deadline_at" IS NULL
    AND "phase" IS NULL AND "lease_version" = 0 AND "worker_fence_version" IS NULL
    AND "infrastructure_attempts" = 0 AND "model_http_attempts" = 0
    AND "tool_executions" = 0 AND "next_attempt_at" IS NULL)),
  CONSTRAINT "ck_agent_runs_running" CHECK ("status" <> 'RUNNING' OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "lease_owner" IS NOT NULL AND "lease_token" IS NOT NULL
    AND "lease_expires_at" IS NOT NULL AND "heartbeat_at" IS NOT NULL
    AND "phase" IS NOT NULL AND "infrastructure_attempts" >= 1
    AND "lease_version" > 0 AND "next_attempt_at" IS NULL)),
  CONSTRAINT "ck_agent_runs_lease_clock" CHECK ("lease_owner" IS NULL OR
  ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "heartbeat_at" IS NOT NULL AND "lease_expires_at" IS NOT NULL
    AND "heartbeat_at" >= "execution_started_at" AND "heartbeat_at" < "run_deadline_at"
    AND "lease_expires_at" > "heartbeat_at" AND "lease_expires_at" <= "heartbeat_at" + interval '120 seconds')),
  CONSTRAINT "ck_agent_runs_execution_clock" CHECK (("execution_started_at" IS NULL AND "run_deadline_at" IS NULL)
  OR ("execution_started_at" IS NOT NULL AND "run_deadline_at" IS NOT NULL
    AND "execution_started_at" >= "created_at" AND "run_deadline_at" > "execution_started_at"
    AND "run_deadline_at" <= "execution_started_at" + interval '90 seconds')),
  CONSTRAINT "ck_agent_runs_lease_shape" CHECK (("lease_owner" IS NULL AND "lease_token" IS NULL AND "lease_expires_at" IS NULL AND "heartbeat_at" IS NULL)
  OR ("lease_owner" IS NOT NULL AND "lease_token" IS NOT NULL AND "lease_expires_at" IS NOT NULL AND "heartbeat_at" IS NOT NULL)),
  CONSTRAINT "ck_agent_runs_fences" CHECK ("lease_version" >= 0
  AND ("lease_token" IS NULL OR ("lease_token" > 0 AND "lease_token" = "lease_version"))
  AND ("worker_fence_version" IS NULL OR "worker_fence_version" > 0)
  AND ("status" <> 'RUNNING' OR "worker_fence_version" IS NOT NULL)),
  CONSTRAINT "ck_agent_runs_counters" CHECK ("infrastructure_attempts" BETWEEN 0 AND 3 AND "model_http_attempts" BETWEEN 0 AND 4 AND "tool_executions" BETWEEN 0 AND 8),
  CONSTRAINT "ck_agent_runs_enums" CHECK ("status" IN ('QUEUED','RUNNING','RETRY_WAIT','SUCCEEDED','SKIPPED','FAILED','TIMED_OUT')
  AND ("phase" IS NULL OR "phase" IN ('VALIDATING','INVESTIGATING','SIMULATING','RECOMMENDING','PERSISTING'))
  AND "trigger" IN ('PROACTIVE','REACTIVE','SMOKE')
  AND "outcome" IN ('PROPOSAL','ADVISORY','NONE')
  AND "reasoning_mode" IN ('LLM','DETERMINISTIC')
  AND ("error_code" IS NULL OR "error_code" ~ '^[A-Z][A-Z0-9_]{0,79}$')),
  CONSTRAINT "ck_agent_runs_generation" CHECK ("generation" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "ck_agent_runs_versions" CHECK ("schema_version" = 1 AND "policy_version" ~ '^[a-zA-Z0-9.-]{1,64}$')
)`,
  `CREATE TABLE public."agent_evidence" (
  "id" uuid NOT NULL,
  "run_id" uuid NOT NULL,
  "tool_call_id" uuid NOT NULL,
  "tool_name" varchar(32) NOT NULL,
  "schema_version" smallint NOT NULL,
  "redaction_version" smallint NOT NULL,
  "lease_token" bigint NOT NULL,
  "observed_at" timestamptz(3) NOT NULL,
  "source_updated_at" timestamptz(3),
  "input_fingerprint" varchar(64) NOT NULL,
  "output_fingerprint" varchar(64) NOT NULL,
  "duration_ms" bigint NOT NULL,
  "projection_text" text,
  "created_at" timestamptz(3) NOT NULL,
  "content_expires_at" timestamptz(3) NOT NULL,
  "history_expires_at" timestamptz(3) NOT NULL,
  "purged_at" timestamptz(3),
  CONSTRAINT "pk_agent_evidence" PRIMARY KEY ("id"),
  CONSTRAINT "uq_agent_evidence_run_tool_call" UNIQUE ("run_id", "tool_call_id"),
  CONSTRAINT "ck_agent_evidence_projection_identity" CHECK ("projection_text" IS NULL OR (
  jsonb_typeof("projection_text"::jsonb) = 'object'
  AND "projection_text"::jsonb -> 'schemaVersion' = '1'::jsonb
  AND "projection_text"::jsonb ->> 'toolCallId' = "tool_call_id"::text
  AND "projection_text"::jsonb ->> 'status' IN ('OK','PARTIAL','ERROR')
  AND CASE WHEN "projection_text"::jsonb ->> 'status' = 'ERROR'
    THEN "projection_text"::jsonb ->> 'toolName'
    ELSE "projection_text"::jsonb #>> '{data,toolName}' END = "tool_name"
  ) IS TRUE),
  CONSTRAINT "ck_agent_evidence_projection_bytes" CHECK ("projection_text" IS NULL OR octet_length("projection_text") <= 8192),
  CONSTRAINT "ck_agent_evidence_purge" CHECK (("projection_text" IS NOT NULL AND "purged_at" IS NULL)
  OR ("projection_text" IS NULL AND "purged_at" IS NOT NULL AND "purged_at" >= "content_expires_at")),
  CONSTRAINT "ck_agent_evidence_retention" CHECK ("content_expires_at" = "created_at" + interval '2592000 seconds'
  AND "history_expires_at" = "created_at" + interval '7776000 seconds'),
  CONSTRAINT "ck_agent_evidence_fingerprints" CHECK ("input_fingerprint" ~ '^[a-f0-9]{64}$' AND "output_fingerprint" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "ck_agent_evidence_duration" CHECK ("duration_ms" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "ck_agent_evidence_lease" CHECK ("lease_token" > 0),
  CONSTRAINT "ck_agent_evidence_tool" CHECK ("tool_name" IN ('get_redispatch_case','get_order_context','find_dispatch_candidates','get_dispatch_constraints','simulate_dispatch_options')),
  CONSTRAINT "ck_agent_evidence_versions" CHECK ("schema_version" = 1 AND "redaction_version" = 1)
)`,
  `CREATE TABLE public."agent_budget_reservations" (
  "id" uuid NOT NULL,
  "run_id" uuid NOT NULL,
  "budget_day" date NOT NULL,
  "pool" varchar(16) NOT NULL,
  "reservation_request_id" uuid NOT NULL,
  "lease_version" bigint NOT NULL,
  "granted_calls" smallint NOT NULL,
  "consumed_calls" smallint NOT NULL,
  "released_calls" smallint NOT NULL,
  "created_at" timestamptz(3) NOT NULL,
  "closed_at" timestamptz(3),
  "history_expires_at" timestamptz(3) NOT NULL,
  CONSTRAINT "pk_agent_budget_reservations" PRIMARY KEY ("id"),
  CONSTRAINT "uq_agent_budget_reservations_binding" UNIQUE ("id", "run_id", "pool", "budget_day", "lease_version"),
  CONSTRAINT "uq_agent_budget_reservations_request" UNIQUE ("reservation_request_id"),
  CONSTRAINT "ck_agent_budget_reservations_clock" CHECK (("created_at" AT TIME ZONE 'UTC')::date = "budget_day"
  AND "history_expires_at" = "created_at" + interval '7776000 seconds'),
  CONSTRAINT "ck_agent_budget_reservations_closed" CHECK (("consumed_calls" + "released_calls" < "granted_calls" AND "closed_at" IS NULL)
  OR ("consumed_calls" + "released_calls" = "granted_calls" AND "closed_at" IS NOT NULL AND "closed_at" >= "created_at")),
  CONSTRAINT "ck_agent_budget_reservations_accounting" CHECK ("granted_calls" BETWEEN 1 AND 2 AND "consumed_calls" >= 0 AND "released_calls" >= 0
  AND "consumed_calls" + "released_calls" <= "granted_calls"),
  CONSTRAINT "ck_agent_budget_reservations_lease" CHECK ("lease_version" > 0),
  CONSTRAINT "ck_agent_budget_reservations_pool" CHECK ("pool" IN ('PROACTIVE','REACTIVE'))
)`,
  `CREATE TABLE public."agent_model_attempts" (
  "id" uuid NOT NULL,
  "run_id" uuid NOT NULL,
  "reservation_id" uuid NOT NULL,
  "pool" varchar(16) NOT NULL,
  "budget_day" date NOT NULL,
  "lease_version" bigint NOT NULL,
  "attempt_no" smallint NOT NULL,
  "lease_owner" uuid NOT NULL,
  "worker_fence_version" bigint NOT NULL,
  "model_id" varchar(80) NOT NULL,
  "provider_id" varchar(32) NOT NULL,
  "request_fingerprint" varchar(64) NOT NULL,
  "status" varchar(20) NOT NULL,
  "admitted_at" timestamptz(3) NOT NULL,
  "finished_at" timestamptz(3),
  "error_code" varchar(80),
  "http_status" smallint,
  "latency_ms" integer,
  "actual_model_id" varchar(80),
  "actual_provider_id" varchar(32),
  "input_tokens" integer,
  "output_tokens" integer,
  "total_tokens" integer,
  "cost_usd" numeric(20,12),
  "input_projection_text" text,
  "projection_expires_at" timestamptz(3) NOT NULL,
  "projection_purged_at" timestamptz(3),
  "history_expires_at" timestamptz(3) NOT NULL,
  CONSTRAINT "pk_agent_model_attempts" PRIMARY KEY ("id"),
  CONSTRAINT "uq_agent_model_attempts_run_number" UNIQUE ("run_id", "attempt_no"),
  CONSTRAINT "ck_agent_model_attempts_projection" CHECK (("input_projection_text" IS NOT NULL AND "projection_purged_at" IS NULL AND octet_length("input_projection_text") <= 49152
    AND (jsonb_typeof("input_projection_text"::jsonb) = 'object' AND "input_projection_text"::jsonb -> 'schemaVersion' = '1'::jsonb) IS TRUE)
  OR ("input_projection_text" IS NULL AND "projection_purged_at" IS NOT NULL AND "projection_purged_at" >= "projection_expires_at")),
  CONSTRAINT "ck_agent_model_attempts_clock" CHECK (("admitted_at" AT TIME ZONE 'UTC')::date = "budget_day"
  AND ("finished_at" IS NULL OR "finished_at" >= "admitted_at")
  AND "projection_expires_at" = "admitted_at" + interval '2592000 seconds'
  AND "history_expires_at" = "admitted_at" + interval '7776000 seconds'),
  CONSTRAINT "ck_agent_model_attempts_state" CHECK (("status" = 'ADMITTED' AND "finished_at" IS NULL AND "error_code" IS NULL AND "http_status" IS NULL
    AND "latency_ms" IS NULL AND "input_tokens" IS NULL AND "output_tokens" IS NULL AND "total_tokens" IS NULL AND "cost_usd" IS NULL
    AND "actual_model_id" IS NULL AND "actual_provider_id" IS NULL)
  OR ("status" = 'COMPLETED' AND "finished_at" IS NOT NULL AND "error_code" IS NULL AND "http_status" IS NOT NULL AND "http_status" BETWEEN 200 AND 299)
  OR ("status" = 'PROVIDER_ERROR' AND "finished_at" IS NOT NULL AND "error_code" IS NOT NULL)
  OR ("status" IN ('TIMED_OUT','OUTCOME_UNKNOWN') AND "finished_at" IS NOT NULL AND "error_code" IS NOT NULL
    AND "http_status" IS NULL AND "input_tokens" IS NULL AND "output_tokens" IS NULL AND "total_tokens" IS NULL AND "cost_usd" IS NULL
    AND "actual_model_id" IS NULL AND "actual_provider_id" IS NULL
    AND (("status" = 'TIMED_OUT' AND "error_code" = 'MODEL_TIMEOUT') OR ("status" = 'OUTCOME_UNKNOWN' AND "error_code" = 'OUTCOME_UNKNOWN')))),
  CONSTRAINT "ck_agent_model_attempts_usage" CHECK (("input_tokens" IS NULL AND "output_tokens" IS NULL AND "total_tokens" IS NULL)
  OR ("input_tokens" IS NOT NULL AND "output_tokens" IS NOT NULL AND "total_tokens" IS NOT NULL
    AND "input_tokens" BETWEEN 0 AND 1000000 AND "output_tokens" BETWEEN 0 AND 1000000
    AND "total_tokens" = "input_tokens" + "output_tokens")),
  CONSTRAINT "ck_agent_model_attempts_metadata" CHECK ("request_fingerprint" ~ '^[a-f0-9]{64}$'
  AND ("error_code" IS NULL OR "error_code" ~ '^[A-Z][A-Z0-9_]{0,79}$')
  AND ("http_status" IS NULL OR "http_status" BETWEEN 100 AND 599)
  AND ("latency_ms" IS NULL OR "latency_ms" BETWEEN 0 AND 90000)
  AND ("cost_usd" IS NULL OR "cost_usd" BETWEEN 0 AND 99999999.999999999999)
  AND ("cost_usd" IS NULL OR "cost_usd" = 0 OR
    ("status" = 'PROVIDER_ERROR' AND "error_code" IS NOT NULL AND "error_code" = 'COST_POLICY_VIOLATION'))),
  CONSTRAINT "ck_agent_model_attempts_actual_provider" CHECK (("actual_model_id" IS NULL AND "actual_provider_id" IS NULL)
  OR ("actual_model_id" IS NOT NULL AND "actual_provider_id" IS NOT NULL
    AND "actual_model_id" = "model_id" AND "actual_provider_id" = "provider_id")),
  CONSTRAINT "ck_agent_model_attempts_provider" CHECK (("model_id" = 'nvidia/nemotron-3-super-120b-a12b:free' AND "provider_id" = 'nvidia')
  OR ("model_id" = 'apodex/apodex-1.1-mini:free' AND "provider_id" = 'novita/bf16')),
  CONSTRAINT "ck_agent_model_attempts_identity" CHECK ("attempt_no" BETWEEN 1 AND 4 AND "pool" IN ('PROACTIVE','REACTIVE')
  AND "lease_version" > 0 AND "worker_fence_version" > 0)
)`,
  `CREATE TABLE public."agent_worker_control" (
  "slot_id" varchar(32) NOT NULL,
  "fence_version" bigint NOT NULL,
  "lease_owner" uuid,
  "active_run_id" uuid,
  "lease_expires_at" timestamptz(3),
  "heartbeat_at" timestamptz(3),
  "created_at" timestamptz(3) NOT NULL,
  "updated_at" timestamptz(3) NOT NULL,
  "attempts_per_minute" smallint NOT NULL,
  "last_model_admitted_at" timestamptz(3),
  "next_model_admission_at" timestamptz(3),
  CONSTRAINT "pk_agent_worker_control" PRIMARY KEY ("slot_id"),
  CONSTRAINT "ck_agent_worker_control_admission_clock" CHECK (("last_model_admitted_at" IS NULL AND "next_model_admission_at" IS NULL)
 OR ("last_model_admitted_at" IS NOT NULL AND "next_model_admission_at" IS NOT NULL
 AND (("last_model_admitted_at" >= "created_at" AND "last_model_admitted_at" <= "updated_at"
 AND "next_model_admission_at" >= "last_model_admitted_at" + interval '1 millisecond' * ceil(60000.0 / "attempts_per_minute")) IS TRUE))),
  CONSTRAINT "ck_agent_worker_control_rate" CHECK ("attempts_per_minute" BETWEEN 1 AND 10),
  CONSTRAINT "ck_agent_worker_control_lease_clock" CHECK ("lease_owner" IS NULL OR (("heartbeat_at" >= "created_at" AND "heartbeat_at" <= "updated_at"
 AND "lease_expires_at" > "heartbeat_at" AND "lease_expires_at" <= "heartbeat_at" + interval '120 seconds') IS TRUE)),
  CONSTRAINT "ck_agent_worker_control_clock" CHECK ("updated_at" >= "created_at"),
  CONSTRAINT "ck_agent_worker_control_ownership" CHECK (("lease_owner" IS NULL AND "active_run_id" IS NULL AND "lease_expires_at" IS NULL AND "heartbeat_at" IS NULL)
 OR ("lease_owner" IS NOT NULL AND "active_run_id" IS NOT NULL AND "lease_expires_at" IS NOT NULL AND "heartbeat_at" IS NOT NULL AND "fence_version" > 0)),
  CONSTRAINT "ck_agent_worker_control_fence" CHECK ("fence_version" >= 0),
  CONSTRAINT "ck_agent_worker_control_singleton" CHECK ("slot_id" = 'model-worker-v1')
)`,
  `CREATE TABLE public."agent_admission_receipts" (
  "id" uuid NOT NULL,
  "schema_version" smallint NOT NULL,
  "hash_version" smallint NOT NULL,
  "operation" varchar(32) NOT NULL,
  "scope_hash" varchar(64) NOT NULL,
  "key_hash" varchar(64) NOT NULL,
  "request_fingerprint" varchar(64) NOT NULL,
  "case_id" uuid NOT NULL,
  "run_id" uuid NOT NULL,
  "admitted_generation" bigint NOT NULL,
  "admitted_at" timestamptz(3) NOT NULL,
  "created_at" timestamptz(3) NOT NULL,
  "guarantee_until" timestamptz(3) NOT NULL,
  CONSTRAINT "pk_agent_admission_receipts" PRIMARY KEY ("id"),
  CONSTRAINT "uq_agent_admission_receipts_request" UNIQUE ("operation", "scope_hash", "key_hash"),
  CONSTRAINT "ck_agent_admission_receipts_clock" CHECK ("created_at" >= "admitted_at" AND "guarantee_until" >= "created_at" + interval '2160 hours'),
  CONSTRAINT "ck_agent_admission_receipts_generation" CHECK ("admitted_generation" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "ck_agent_admission_receipts_hashes" CHECK ("scope_hash" ~ '^[a-f0-9]{64}$' AND "key_hash" ~ '^[a-f0-9]{64}$' AND "request_fingerprint" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "ck_agent_admission_receipts_operation" CHECK ("operation" IN ('ADMIT_RUN')),
  CONSTRAINT "ck_agent_admission_receipts_version" CHECK ("schema_version" = 1 AND "hash_version" = 1)
)`,
  `CREATE TABLE public."agent_retention_holds" (
  "id" uuid NOT NULL,
  "schema_version" smallint NOT NULL,
  "run_id" uuid NOT NULL,
  "holder_type" varchar(32) NOT NULL,
  "holder_id" uuid NOT NULL,
  "state" varchar(16) NOT NULL,
  "created_at" timestamptz(3) NOT NULL,
  "released_at" timestamptz(3),
  "review_deadline" timestamptz(3),
  "history_expires_at" timestamptz(3),
  CONSTRAINT "pk_agent_retention_holds" PRIMARY KEY ("id"),
  CONSTRAINT "uq_agent_retention_holds_owner" UNIQUE ("run_id", "holder_type", "holder_id"),
  CONSTRAINT "ck_agent_retention_holds_lifecycle" CHECK (("state" = 'ACTIVE' AND "released_at" IS NULL AND "history_expires_at" IS NULL)
 OR ("state" = 'RELEASED' AND "released_at" IS NOT NULL AND "history_expires_at" IS NOT NULL
 AND (("released_at" >= "created_at" AND "history_expires_at" = "released_at" + interval '2160 hours') IS TRUE))),
  CONSTRAINT "ck_agent_retention_holds_review" CHECK ("review_deadline" IS NULL OR "review_deadline" >= "created_at"),
  CONSTRAINT "ck_agent_retention_holds_state" CHECK ("state" IN ('ACTIVE','RELEASED')),
  CONSTRAINT "ck_agent_retention_holds_holder" CHECK ("holder_type" IN ('WORKFLOW','ADMISSION_RECEIPT','RECOVERY')),
  CONSTRAINT "ck_agent_retention_holds_version" CHECK ("schema_version" = 1)
)`,
  `CREATE TABLE public."agent_audit_log" (
  "id" uuid NOT NULL,
  "schema_version" smallint NOT NULL,
  "case_id" uuid NOT NULL,
  "run_id" uuid,
  "event_code" varchar(32) NOT NULL,
  "actor_ref" varchar(70) NOT NULL,
  "details" jsonb NOT NULL,
  "occurred_at" timestamptz(3) NOT NULL,
  "created_at" timestamptz(3) NOT NULL,
  "history_expires_at" timestamptz(3) NOT NULL,
  CONSTRAINT "pk_agent_audit_log" PRIMARY KEY ("id"),
  CONSTRAINT "ck_agent_audit_log_replay_details" CHECK ((CASE WHEN "event_code" <> 'ADMISSION_REPLAY' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['receiptId','outcome']::text[] AND "details" - ARRAY['receiptId','outcome']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'receiptId')) = 'string' AND ("details" ->> 'receiptId') ~ '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$') AND (jsonb_typeof(("details" -> 'outcome')) = 'string' AND ("details" ->> 'outcome') IN ('REPLAY','CONFLICT','EXPIRED')))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_hold_details" CHECK ((CASE WHEN "event_code" <> 'RETENTION_HOLD_CHANGED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['holderType','holderId','state']::text[] AND "details" - ARRAY['holderType','holderId','state']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'holderType')) = 'string' AND ("details" ->> 'holderType') IN ('WORKFLOW','ADMISSION_RECEIPT','RECOVERY')) AND (jsonb_typeof(("details" -> 'holderId')) = 'string' AND ("details" ->> 'holderId') ~ '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$') AND (jsonb_typeof(("details" -> 'state')) = 'string' AND ("details" ->> 'state') IN ('ACTIVE','RELEASED')))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_model_details" CHECK ((CASE WHEN "event_code" <> 'MODEL_ATTEMPT_RECORDED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['attemptNo','outcome','model','provider','actualModel','actualProvider','reason','inputTokens','outputTokens','totalTokens','costUsd']::text[] AND "details" - ARRAY['attemptNo','outcome','model','provider','actualModel','actualProvider','reason','inputTokens','outputTokens','totalTokens','costUsd']::text[] = '{}'::jsonb
    AND (
  ((CASE WHEN jsonb_typeof(("details" -> 'attemptNo')) = 'number' THEN ("details" ->> 'attemptNo')::numeric ELSE NULL END) BETWEEN 1 AND 4 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'attemptNo')) = 'number' THEN ("details" ->> 'attemptNo')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'attemptNo')) = 'number' THEN ("details" ->> 'attemptNo')::numeric ELSE NULL END))
  AND (jsonb_typeof(("details" -> 'outcome')) = 'string' AND ("details" ->> 'outcome') IN ('ADMITTED','COMPLETED','TIMED_OUT','PROVIDER_ERROR','OUTCOME_UNKNOWN'))
  AND jsonb_typeof(("details" -> 'model')) = 'string' AND jsonb_typeof(("details" -> 'provider')) = 'string'
  AND ((("details" ->> 'model') = 'nvidia/nemotron-3-super-120b-a12b:free' AND ("details" ->> 'provider') = 'nvidia')
    OR (("details" ->> 'model') = 'apodex/apodex-1.1-mini:free' AND ("details" ->> 'provider') = 'novita/bf16'))
  AND ((("details" -> 'actualModel') = 'null'::jsonb AND ("details" -> 'actualProvider') = 'null'::jsonb) OR (jsonb_typeof(("details" -> 'actualModel')) = 'string'
    AND jsonb_typeof(("details" -> 'actualProvider')) = 'string'
    AND ("details" ->> 'actualModel') = ("details" ->> 'model') AND ("details" ->> 'actualProvider') = ("details" ->> 'provider')))
  AND ((("details" -> 'inputTokens') = 'null'::jsonb AND ("details" -> 'outputTokens') = 'null'::jsonb AND ("details" -> 'totalTokens') = 'null'::jsonb) OR (((CASE WHEN jsonb_typeof(("details" -> 'inputTokens')) = 'number' THEN ("details" ->> 'inputTokens')::numeric ELSE NULL END) BETWEEN 0 AND 1000000 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'inputTokens')) = 'number' THEN ("details" ->> 'inputTokens')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'inputTokens')) = 'number' THEN ("details" ->> 'inputTokens')::numeric ELSE NULL END))
    AND ((CASE WHEN jsonb_typeof(("details" -> 'outputTokens')) = 'number' THEN ("details" ->> 'outputTokens')::numeric ELSE NULL END) BETWEEN 0 AND 1000000 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'outputTokens')) = 'number' THEN ("details" ->> 'outputTokens')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'outputTokens')) = 'number' THEN ("details" ->> 'outputTokens')::numeric ELSE NULL END)) AND ((CASE WHEN jsonb_typeof(("details" -> 'totalTokens')) = 'number' THEN ("details" ->> 'totalTokens')::numeric ELSE NULL END) BETWEEN 0 AND 2000000 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'totalTokens')) = 'number' THEN ("details" ->> 'totalTokens')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'totalTokens')) = 'number' THEN ("details" ->> 'totalTokens')::numeric ELSE NULL END))
    AND (CASE WHEN jsonb_typeof(("details" -> 'totalTokens')) = 'number' THEN ("details" ->> 'totalTokens')::numeric ELSE NULL END) = (CASE WHEN jsonb_typeof(("details" -> 'inputTokens')) = 'number' THEN ("details" ->> 'inputTokens')::numeric ELSE NULL END) + (CASE WHEN jsonb_typeof(("details" -> 'outputTokens')) = 'number' THEN ("details" ->> 'outputTokens')::numeric ELSE NULL END)))
  AND (("details" -> 'costUsd') = 'null'::jsonb OR ((jsonb_typeof(("details" -> 'costUsd')) = 'string' AND ("details" ->> 'costUsd') ~ '^(0|[1-9][0-9]{0,7})([.][0-9]{1,12})?$')
    AND (("details" ->> 'costUsd') ~ '^0([.]0+)?$'
      OR (("details" ->> 'outcome') = 'PROVIDER_ERROR' AND ("details" ->> 'reason') = 'COST_POLICY_VIOLATION'))))
  AND ((("details" ->> 'outcome') IN ('ADMITTED','COMPLETED') AND ("details" -> 'reason') = 'null'::jsonb)
    OR (("details" ->> 'outcome') = 'TIMED_OUT' AND (jsonb_typeof(("details" -> 'reason')) = 'string' AND ("details" ->> 'reason') IN ('MODEL_TIMEOUT')))
    OR (("details" ->> 'outcome') = 'OUTCOME_UNKNOWN' AND (jsonb_typeof(("details" -> 'reason')) = 'string' AND ("details" ->> 'reason') IN ('OUTCOME_UNKNOWN')))
    OR (("details" ->> 'outcome') = 'PROVIDER_ERROR' AND (jsonb_typeof(("details" -> 'reason')) = 'string' AND ("details" ->> 'reason') IN ('PROVIDER_ERROR','RATE_LIMITED','COST_POLICY_VIOLATION'))))
  AND (("details" ->> 'outcome') NOT IN ('ADMITTED','TIMED_OUT','OUTCOME_UNKNOWN')
    OR ((("details" -> 'actualModel') = 'null'::jsonb AND ("details" -> 'actualProvider') = 'null'::jsonb) AND (("details" -> 'inputTokens') = 'null'::jsonb AND ("details" -> 'outputTokens') = 'null'::jsonb AND ("details" -> 'totalTokens') = 'null'::jsonb) AND ("details" -> 'costUsd') = 'null'::jsonb)))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_budget_details" CHECK ((CASE WHEN "event_code" <> 'BUDGET_RESERVED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['reservationId','pool','utcDay','grantedCalls']::text[] AND "details" - ARRAY['reservationId','pool','utcDay','grantedCalls']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'reservationId')) = 'string' AND ("details" ->> 'reservationId') ~ '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$') AND (jsonb_typeof(("details" -> 'pool')) = 'string' AND ("details" ->> 'pool') IN ('PROACTIVE','REACTIVE')) AND (jsonb_typeof(("details" -> 'utcDay')) = 'string' AND ("details" ->> 'utcDay') ~ '^([0-9][0-9][2468][048]-02-29|[0-9][0-9][13579][26]-02-29|[0-9][0-9]0[48]-02-29|[02468][048]00-02-29|[13579][26]00-02-29|[0-9]{4}-(0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|[0-9]{4}-(0[469]|11)-(0[1-9]|[12][0-9]|30)|[0-9]{4}-02-(0[1-9]|1[0-9]|2[0-8]))$') AND ((CASE WHEN jsonb_typeof(("details" -> 'grantedCalls')) = 'number' THEN ("details" ->> 'grantedCalls')::numeric ELSE NULL END) BETWEEN 1 AND 2 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'grantedCalls')) = 'number' THEN ("details" ->> 'grantedCalls')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'grantedCalls')) = 'number' THEN ("details" ->> 'grantedCalls')::numeric ELSE NULL END)))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_state_details" CHECK ((CASE WHEN "event_code" <> 'RUN_STATE_CHANGED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['fromStatus','toStatus']::text[] AND "details" - ARRAY['fromStatus','toStatus']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'fromStatus')) = 'string' AND ("details" ->> 'fromStatus') IN ('QUEUED','RUNNING','RETRY_WAIT','SUCCEEDED','SKIPPED','FAILED','TIMED_OUT')) AND (jsonb_typeof(("details" -> 'toStatus')) = 'string' AND ("details" ->> 'toStatus') IN ('QUEUED','RUNNING','RETRY_WAIT','SUCCEEDED','SKIPPED','FAILED','TIMED_OUT')) AND ("details" ->> 'fromStatus') <> ("details" ->> 'toStatus'))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_admission_details" CHECK ((CASE WHEN "event_code" <> 'RUN_ADMITTED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['generation','trigger']::text[] AND "details" - ARRAY['generation','trigger']::text[] = '{}'::jsonb
    AND ((CASE WHEN (jsonb_typeof(("details" -> 'generation')) = 'string' AND ("details" ->> 'generation') ~ '^(0|[1-9][0-9]{0,15})$')
  THEN ("details" ->> 'generation')::numeric <= 9007199254740991 ELSE FALSE END) AND (jsonb_typeof(("details" -> 'trigger')) = 'string' AND ("details" ->> 'trigger') IN ('PROACTIVE','REACTIVE','SMOKE')))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_case_details" CHECK ((CASE WHEN "event_code" <> 'CASE_REGISTERED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['caseKind']::text[] AND "details" - ARRAY['caseKind']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'caseKind')) = 'string' AND ("details" ->> 'caseKind') IN ('REDISPATCH_EXHAUSTED','SYNTHETIC')))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_retention_details" CHECK ((CASE WHEN "event_code" <> 'RETENTION_ACTION' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['operationId','action','target','evidenceCount','attemptCount','deletedRowCount']::text[] AND "details" - ARRAY['operationId','action','target','evidenceCount','attemptCount','deletedRowCount']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'operationId')) = 'string' AND ("details" ->> 'operationId') ~ '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$')
    AND lower(("details" ->> 'operationId')) = "id"::text
    AND "case_id" IS NOT NULL AND "run_id" IS NULL
    AND (jsonb_typeof(("details" -> 'action')) = 'string' AND ("details" ->> 'action') IN ('CONTENT_PURGE','HISTORY_DELETE'))
    AND (jsonb_typeof(("details" -> 'target')) = 'string' AND ("details" ->> 'target') IN ('EVIDENCE','MODEL_INPUT','RUN_HISTORY'))
    AND ((CASE WHEN jsonb_typeof(("details" -> 'evidenceCount')) = 'number' THEN ("details" ->> 'evidenceCount')::numeric ELSE NULL END) BETWEEN 0 AND 1000 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'evidenceCount')) = 'number' THEN ("details" ->> 'evidenceCount')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'evidenceCount')) = 'number' THEN ("details" ->> 'evidenceCount')::numeric ELSE NULL END))
    AND ((CASE WHEN jsonb_typeof(("details" -> 'attemptCount')) = 'number' THEN ("details" ->> 'attemptCount')::numeric ELSE NULL END) BETWEEN 0 AND 1000 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'attemptCount')) = 'number' THEN ("details" ->> 'attemptCount')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'attemptCount')) = 'number' THEN ("details" ->> 'attemptCount')::numeric ELSE NULL END))
    AND ((CASE WHEN jsonb_typeof(("details" -> 'deletedRowCount')) = 'number' THEN ("details" ->> 'deletedRowCount')::numeric ELSE NULL END) BETWEEN 0 AND 1000 AND trunc((CASE WHEN jsonb_typeof(("details" -> 'deletedRowCount')) = 'number' THEN ("details" ->> 'deletedRowCount')::numeric ELSE NULL END)) = (CASE WHEN jsonb_typeof(("details" -> 'deletedRowCount')) = 'number' THEN ("details" ->> 'deletedRowCount')::numeric ELSE NULL END))
    AND ((("details" ->> 'action') = 'CONTENT_PURGE' AND (CASE WHEN jsonb_typeof(("details" -> 'deletedRowCount')) = 'number' THEN ("details" ->> 'deletedRowCount')::numeric ELSE NULL END) = 0
      AND ((("details" ->> 'target') = 'EVIDENCE' AND (CASE WHEN jsonb_typeof(("details" -> 'evidenceCount')) = 'number' THEN ("details" ->> 'evidenceCount')::numeric ELSE NULL END) > 0 AND (CASE WHEN jsonb_typeof(("details" -> 'attemptCount')) = 'number' THEN ("details" ->> 'attemptCount')::numeric ELSE NULL END) = 0)
        OR (("details" ->> 'target') = 'MODEL_INPUT' AND (CASE WHEN jsonb_typeof(("details" -> 'attemptCount')) = 'number' THEN ("details" ->> 'attemptCount')::numeric ELSE NULL END) > 0 AND (CASE WHEN jsonb_typeof(("details" -> 'evidenceCount')) = 'number' THEN ("details" ->> 'evidenceCount')::numeric ELSE NULL END) = 0)))
      OR (("details" ->> 'action') = 'HISTORY_DELETE' AND ("details" ->> 'target') = 'RUN_HISTORY'
        AND (CASE WHEN jsonb_typeof(("details" -> 'deletedRowCount')) = 'number' THEN ("details" ->> 'deletedRowCount')::numeric ELSE NULL END) > 0 AND (CASE WHEN jsonb_typeof(("details" -> 'evidenceCount')) = 'number' THEN ("details" ->> 'evidenceCount')::numeric ELSE NULL END) = 0 AND (CASE WHEN jsonb_typeof(("details" -> 'attemptCount')) = 'number' THEN ("details" ->> 'attemptCount')::numeric ELSE NULL END) = 0)))) IS TRUE ELSE FALSE END END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_run_scope" CHECK (("event_code" IN ('CASE_REGISTERED','ADMISSION_REPLAY','RETENTION_ACTION') AND "run_id" IS NULL)
 OR ("event_code" NOT IN ('CASE_REGISTERED','ADMISSION_REPLAY','RETENTION_ACTION') AND "run_id" IS NOT NULL)),
  CONSTRAINT "ck_agent_audit_log_details_bytes" CHECK (octet_length(convert_to("details"::text, 'UTF8')) <= 8192),
  CONSTRAINT "ck_agent_audit_log_details" CHECK ((CASE WHEN jsonb_typeof("details") = 'object' THEN (("event_code" = 'CASE_REGISTERED' AND "details" ?& ARRAY['caseKind']::text[] AND "details" - ARRAY['caseKind']::text[] = '{}'::jsonb) OR ("event_code" = 'RUN_ADMITTED' AND "details" ?& ARRAY['generation','trigger']::text[] AND "details" - ARRAY['generation','trigger']::text[] = '{}'::jsonb) OR ("event_code" = 'RUN_STATE_CHANGED' AND "details" ?& ARRAY['fromStatus','toStatus']::text[] AND "details" - ARRAY['fromStatus','toStatus']::text[] = '{}'::jsonb) OR ("event_code" = 'BUDGET_RESERVED' AND "details" ?& ARRAY['reservationId','pool','utcDay','grantedCalls']::text[] AND "details" - ARRAY['reservationId','pool','utcDay','grantedCalls']::text[] = '{}'::jsonb) OR ("event_code" = 'MODEL_ATTEMPT_RECORDED' AND "details" ?& ARRAY['attemptNo','outcome','model','provider','actualModel','actualProvider','reason','inputTokens','outputTokens','totalTokens','costUsd']::text[] AND "details" - ARRAY['attemptNo','outcome','model','provider','actualModel','actualProvider','reason','inputTokens','outputTokens','totalTokens','costUsd']::text[] = '{}'::jsonb) OR ("event_code" = 'RETENTION_HOLD_CHANGED' AND "details" ?& ARRAY['holderType','holderId','state']::text[] AND "details" - ARRAY['holderType','holderId','state']::text[] = '{}'::jsonb) OR ("event_code" = 'ADMISSION_REPLAY' AND "details" ?& ARRAY['receiptId','outcome']::text[] AND "details" - ARRAY['receiptId','outcome']::text[] = '{}'::jsonb) OR ("event_code" = 'RETENTION_ACTION' AND "details" ?& ARRAY['operationId','action','target','evidenceCount','attemptCount','deletedRowCount']::text[] AND "details" - ARRAY['operationId','action','target','evidenceCount','attemptCount','deletedRowCount']::text[] = '{}'::jsonb)) IS TRUE ELSE FALSE END) IS TRUE),
  CONSTRAINT "ck_agent_audit_log_clock" CHECK ("created_at" >= "occurred_at" AND "history_expires_at" = "occurred_at" + interval '2160 hours'),
  CONSTRAINT "ck_agent_audit_log_actor" CHECK ("actor_ref" ~ '^actor_[a-f0-9]{64}$'),
  CONSTRAINT "ck_agent_audit_log_event" CHECK ("event_code" IN ('CASE_REGISTERED','RUN_ADMITTED','RUN_STATE_CHANGED','BUDGET_RESERVED','MODEL_ATTEMPT_RECORDED','RETENTION_HOLD_CHANGED','ADMISSION_REPLAY','RETENTION_ACTION')),
  CONSTRAINT "ck_agent_audit_log_version" CHECK ("schema_version" = 1)
)`,
] as const;

const CREATE_FOREIGN_KEYS = [
  `ALTER TABLE public."agent_runs" ADD CONSTRAINT "fk_agent_runs_case" FOREIGN KEY ("case_id") REFERENCES public."agent_cases" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_evidence" ADD CONSTRAINT "fk_agent_evidence_run" FOREIGN KEY ("run_id") REFERENCES public."agent_runs" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_budget_reservations" ADD CONSTRAINT "fk_agent_budget_reservations_run" FOREIGN KEY ("run_id") REFERENCES public."agent_runs" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_budget_reservations" ADD CONSTRAINT "fk_agent_budget_reservations_day" FOREIGN KEY ("budget_day") REFERENCES public."agent_budget_days" ("day") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_model_attempts" ADD CONSTRAINT "fk_agent_model_attempts_run" FOREIGN KEY ("run_id") REFERENCES public."agent_runs" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_model_attempts" ADD CONSTRAINT "fk_agent_model_attempts_reservation_binding" FOREIGN KEY ("reservation_id", "run_id", "pool", "budget_day", "lease_version") REFERENCES public."agent_budget_reservations" ("id", "run_id", "pool", "budget_day", "lease_version") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_worker_control" ADD CONSTRAINT "fk_agent_worker_control_active_run" FOREIGN KEY ("active_run_id") REFERENCES public."agent_runs" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_admission_receipts" ADD CONSTRAINT "fk_agent_admission_receipts_case" FOREIGN KEY ("case_id") REFERENCES public."agent_cases" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_admission_receipts" ADD CONSTRAINT "fk_agent_admission_receipts_case_run" FOREIGN KEY ("run_id", "case_id", "admitted_generation") REFERENCES public."agent_runs" ("id", "case_id", "generation") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_retention_holds" ADD CONSTRAINT "fk_agent_retention_holds_run" FOREIGN KEY ("run_id") REFERENCES public."agent_runs" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_audit_log" ADD CONSTRAINT "fk_agent_audit_log_case" FOREIGN KEY ("case_id") REFERENCES public."agent_cases" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
  `ALTER TABLE public."agent_audit_log" ADD CONSTRAINT "fk_agent_audit_log_case_run" FOREIGN KEY ("run_id", "case_id") REFERENCES public."agent_runs" ("id", "case_id") ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
] as const;

const CREATE_INDEXES = [
  `CREATE INDEX "idx_agent_cases_cooldown" ON public."agent_cases" ("cooldown_until") WHERE "cooldown_until" IS NOT NULL`,
  `CREATE UNIQUE INDEX "uq_agent_cases_exhausted_manifest" ON public."agent_cases" ("source_manifest_id") WHERE "case_kind" = 'REDISPATCH_EXHAUSTED'`,
  `CREATE INDEX "idx_agent_budget_days_history_expiry" ON public."agent_budget_days" ("history_expires_at")`,
  `CREATE INDEX "idx_agent_runs_history_expiry" ON public."agent_runs" ("history_expires_at")`,
  `CREATE INDEX "idx_agent_runs_deadline" ON public."agent_runs" ("run_deadline_at") WHERE "status" IN ('RUNNING', 'RETRY_WAIT')`,
  `CREATE INDEX "idx_agent_runs_retry" ON public."agent_runs" ("next_attempt_at") WHERE "status" = 'RETRY_WAIT'`,
  `CREATE INDEX "idx_agent_runs_queue" ON public."agent_runs" ("created_at") WHERE "status" = 'QUEUED'`,
  `CREATE UNIQUE INDEX "uq_agent_runs_active_case" ON public."agent_runs" ("case_id") WHERE "status" IN ('QUEUED', 'RUNNING', 'RETRY_WAIT')`,
  `CREATE INDEX "idx_agent_evidence_history_expiry" ON public."agent_evidence" ("history_expires_at")`,
  `CREATE INDEX "idx_agent_evidence_content_expiry" ON public."agent_evidence" ("content_expires_at") WHERE "purged_at" IS NULL`,
  `CREATE INDEX "idx_agent_evidence_run_observed" ON public."agent_evidence" ("run_id", "observed_at")`,
  `CREATE INDEX "idx_agent_budget_reservations_history_expiry" ON public."agent_budget_reservations" ("history_expires_at")`,
  `CREATE INDEX "idx_agent_budget_reservations_outstanding" ON public."agent_budget_reservations" ("budget_day") WHERE "consumed_calls" + "released_calls" < "granted_calls"`,
  `CREATE INDEX "idx_agent_budget_reservations_run_day" ON public."agent_budget_reservations" ("run_id", "budget_day")`,
  `CREATE INDEX "idx_agent_model_attempts_history_expiry" ON public."agent_model_attempts" ("history_expires_at")`,
  `CREATE INDEX "idx_agent_model_attempts_projection_expiry" ON public."agent_model_attempts" ("projection_expires_at") WHERE "projection_purged_at" IS NULL`,
  `CREATE INDEX "idx_agent_model_attempts_pending" ON public."agent_model_attempts" ("admitted_at") WHERE "status" = 'ADMITTED'`,
  `CREATE INDEX "idx_agent_model_attempts_reservation" ON public."agent_model_attempts" ("reservation_id", "run_id", "pool", "budget_day", "lease_version")`,
  `CREATE UNIQUE INDEX "uq_agent_worker_control_active_run" ON public."agent_worker_control" ("active_run_id") WHERE "active_run_id" IS NOT NULL`,
  `CREATE INDEX "idx_agent_admission_receipts_guarantee" ON public."agent_admission_receipts" ("guarantee_until")`,
  `CREATE INDEX "idx_agent_admission_receipts_run" ON public."agent_admission_receipts" ("run_id")`,
  `CREATE INDEX "idx_agent_retention_holds_history" ON public."agent_retention_holds" ("history_expires_at") WHERE "state" = 'RELEASED'`,
  `CREATE INDEX "idx_agent_retention_holds_review" ON public."agent_retention_holds" ("review_deadline") WHERE "state" = 'ACTIVE' AND "review_deadline" IS NOT NULL`,
  `CREATE INDEX "idx_agent_retention_holds_active_run" ON public."agent_retention_holds" ("run_id") WHERE "state" = 'ACTIVE'`,
  `CREATE INDEX "idx_agent_audit_log_history" ON public."agent_audit_log" ("history_expires_at")`,
  `CREATE INDEX "idx_agent_audit_log_run" ON public."agent_audit_log" ("run_id", "occurred_at") WHERE "run_id" IS NOT NULL`,
  `CREATE INDEX "idx_agent_audit_log_case_event" ON public."agent_audit_log" ("case_id", "event_code", "occurred_at")`,
] as const;

const TABLE_IDENTITY_GUARD = `SELECT (count(*) = 10 AND bool_and(c.relkind = 'r' AND NOT c.relispartition AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity)
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_inherits i
    JOIN pg_catalog.pg_class related ON related.oid IN (i.inhrelid, i.inhparent)
    JOIN pg_catalog.pg_namespace ns ON ns.oid = related.relnamespace
    WHERE ns.nspname = 'public' AND related.relname = ANY($1::text[])
  )) AS safe
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`;

// Allow only this graph and PostgreSQL-owned row/array types, RI triggers and TOAST.
// Views, external FKs, functions using row types and unknown integrity objects block down.
const EXTERNAL_DEPENDENCY_GUARD = `WITH targets AS (
  SELECT c.oid, c.reltype, c.reltoastrelid
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
), allowed_constraints AS (
  SELECT c.oid FROM pg_catalog.pg_constraint c
  WHERE c.conrelid IN (SELECT oid FROM targets) AND c.conname = ANY($2::text[])
), owned AS (
  SELECT 'pg_catalog.pg_class'::regclass::oid AS classid, t.oid AS objid FROM targets t
  UNION
  SELECT 'pg_catalog.pg_class'::regclass::oid, t.reltoastrelid FROM targets t WHERE t.reltoastrelid <> 0
  UNION
  SELECT 'pg_catalog.pg_class'::regclass::oid, i.indexrelid
  FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
  WHERE (i.indrelid IN (SELECT oid FROM targets) AND c.relname = ANY($3::text[]))
    OR i.indrelid IN (SELECT reltoastrelid FROM targets WHERE reltoastrelid <> 0)
  UNION
  SELECT 'pg_catalog.pg_constraint'::regclass::oid, c.oid FROM allowed_constraints c
  UNION
  SELECT 'pg_catalog.pg_type'::regclass::oid, t.oid FROM pg_catalog.pg_type t
  WHERE t.oid IN (SELECT reltype FROM targets)
    OR t.oid IN (SELECT typarray FROM pg_catalog.pg_type WHERE oid IN (SELECT reltype FROM targets))
  UNION
  SELECT 'pg_catalog.pg_trigger'::regclass::oid, t.oid FROM pg_catalog.pg_trigger t
  WHERE t.tgisinternal AND t.tgconstraint IN (SELECT oid FROM allowed_constraints)
)
SELECT NOT (
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_depend d
    JOIN owned referenced ON referenced.classid = d.refclassid AND referenced.objid = d.refobjid
    WHERE NOT EXISTS (SELECT 1 FROM owned dependent WHERE dependent.classid = d.classid AND dependent.objid = d.objid)
  )
  OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint c
    WHERE c.conrelid IN (SELECT oid FROM targets)
      AND c.contype = 'f' AND c.confrelid NOT IN (SELECT oid FROM targets)
  )
  OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_depend d
    WHERE d.classid = 'pg_catalog.pg_class'::regclass
      AND d.objid IN (SELECT oid FROM targets) AND d.deptype = 'e'
  )
) AS safe`;

export class AgentFoundationSchema1791763200000 implements MigrationInterface {
  readonly name = 'AgentFoundationSchema1791763200000';

  private async prepare(queryRunner: QueryRunner): Promise<void> {
    // Transaction ownership stays with the migration executor (transaction: all).
    if (
      queryRunner.connection.options.type !== 'postgres' ||
      queryRunner.isReleased ||
      !queryRunner.isTransactionActive
    ) {
      throw new Error('AGENT_FOUNDATION_TRANSACTION_REQUIRED');
    }
    await queryRunner.query("SET LOCAL lock_timeout = '2s'");
    await queryRunner.query("SET LOCAL statement_timeout = '5s'");
    await queryRunner.query("SET LOCAL TIME ZONE 'UTC'");
    await queryRunner.query('SET LOCAL search_path = pg_catalog');
    await queryRunner.query(
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('vector.agent'), pg_catalog.hashtext('foundation.schema.v1'))",
    );
  }

  private async assertSafe(
    queryRunner: QueryRunner,
    sql: string,
    parameters: unknown[],
    errorCode: string,
  ): Promise<void> {
    const rows: unknown = await queryRunner.query(sql, parameters);
    if (Array.isArray(rows) && rows.length === 1) {
      const row: unknown = rows[0];
      if (
        typeof row === 'object' &&
        row !== null &&
        Object.keys(row).length === 1 &&
        'safe' in row &&
        row.safe === true
      )
        return;
    }
    throw new Error(errorCode);
  }

  async up(queryRunner: QueryRunner): Promise<void> {
    await this.prepare(queryRunner);
    for (const sql of CREATE_TABLES) await queryRunner.query(sql);
    for (const sql of CREATE_FOREIGN_KEYS) await queryRunner.query(sql);
    for (const sql of CREATE_INDEXES) await queryRunner.query(sql);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.prepare(queryRunner);
    await this.assertSafe(
      queryRunner,
      TABLE_IDENTITY_GUARD,
      [[...TABLES]],
      'AGENT_FOUNDATION_DOWN_IDENTITY',
    );
    // Locks survive until the caller commits/rolls back; no check/drop DML race.
    await queryRunner.query(
      'LOCK TABLE public."agent_cases", public."agent_budget_days", public."agent_runs", public."agent_evidence", public."agent_budget_reservations", public."agent_model_attempts", public."agent_worker_control", public."agent_admission_receipts", public."agent_retention_holds", public."agent_audit_log" IN ACCESS EXCLUSIVE MODE',
    );
    await this.assertSafe(
      queryRunner,
      TABLE_IDENTITY_GUARD,
      [[...TABLES]],
      'AGENT_FOUNDATION_DOWN_IDENTITY',
    );
    for (const table of TABLES) {
      await this.assertSafe(
        queryRunner,
        `SELECT NOT EXISTS (SELECT 1 FROM public."${table}" LIMIT 1) AS safe`,
        [],
        'AGENT_FOUNDATION_DOWN_NONEMPTY',
      );
    }
    await this.assertSafe(
      queryRunner,
      EXTERNAL_DEPENDENCY_GUARD,
      [[...TABLES], [...CONSTRAINTS], [...INDEXES]],
      'AGENT_FOUNDATION_DOWN_DEPENDENCY',
    );
    // Integrity migration must be rolled back first. No role/extension/marker cleanup.
    for (const table of [...TABLES].reverse()) {
      await queryRunner.query(`DROP TABLE public."${table}" RESTRICT`);
    }
  }
}
