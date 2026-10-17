import type { MigrationInterface, QueryRunner } from 'typeorm';

// C3.3 only: row-transition integrity. C3.2 already owns all audit payload CHECKs.
// Role grants and protected retention operations are separate reviewed components.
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

const CREATE_GUARD = `CREATE FUNCTION public.agent_foundation_update_guard_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $agent_integrity$
BEGIN
  IF TG_OP <> 'UPDATE' OR TG_TABLE_SCHEMA <> 'public' THEN
    RAISE EXCEPTION 'AGENT_INTEGRITY_OPERATION_DENIED' USING ERRCODE = '23514';
  END IF;

  CASE TG_TABLE_NAME
    WHEN 'agent_cases' THEN
      IF to_jsonb(NEW) - ARRAY['state','next_generation','last_completed_at','cooldown_until','updated_at','tombstoned_at']::text[]
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['state','next_generation','last_completed_at','cooldown_until','updated_at','tombstoned_at']::text[]
         OR NEW.next_generation < OLD.next_generation
         OR (OLD.state = 'TOMBSTONED' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)) THEN
        RAISE EXCEPTION 'AGENT_CASE_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_budget_days' THEN
      IF to_jsonb(NEW) - ARRAY['proactive_reserved','proactive_consumed','reactive_reserved','reactive_consumed']::text[]
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['proactive_reserved','proactive_consumed','reactive_reserved','reactive_consumed']::text[]
         OR NEW.proactive_consumed < OLD.proactive_consumed
         OR NEW.reactive_consumed < OLD.reactive_consumed THEN
        RAISE EXCEPTION 'AGENT_BUDGET_SNAPSHOT_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_runs' THEN
      IF to_jsonb(NEW) - ARRAY['status','phase','outcome','infrastructure_attempts','model_http_attempts','tool_executions','lease_version','lease_token','lease_owner','worker_fence_version','lease_expires_at','heartbeat_at','execution_started_at','run_deadline_at','next_attempt_at','finished_at','error_code','updated_at','history_expires_at']::text[]
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['status','phase','outcome','infrastructure_attempts','model_http_attempts','tool_executions','lease_version','lease_token','lease_owner','worker_fence_version','lease_expires_at','heartbeat_at','execution_started_at','run_deadline_at','next_attempt_at','finished_at','error_code','updated_at','history_expires_at']::text[]
         OR (OLD.execution_started_at IS NOT NULL AND NEW.execution_started_at IS DISTINCT FROM OLD.execution_started_at)
         OR (OLD.run_deadline_at IS NOT NULL AND NEW.run_deadline_at IS DISTINCT FROM OLD.run_deadline_at)
         OR NEW.infrastructure_attempts < OLD.infrastructure_attempts
         OR NEW.model_http_attempts < OLD.model_http_attempts
         OR NEW.tool_executions < OLD.tool_executions
         OR NEW.lease_version < OLD.lease_version
         OR (OLD.status IN ('SUCCEEDED','SKIPPED','FAILED','TIMED_OUT') AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)) THEN
        RAISE EXCEPTION 'AGENT_RUN_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_evidence' THEN
      IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) AND NOT (
        to_jsonb(NEW) - ARRAY['projection_text','purged_at']::text[] = to_jsonb(OLD) - ARRAY['projection_text','purged_at']::text[]
        AND OLD.projection_text IS NOT NULL AND OLD.purged_at IS NULL
        AND NEW.projection_text IS NULL AND NEW.purged_at IS NOT NULL
        AND NEW.purged_at >= OLD.content_expires_at
        AND pg_catalog.statement_timestamp() >= OLD.content_expires_at
      ) THEN
        RAISE EXCEPTION 'AGENT_EVIDENCE_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_budget_reservations' THEN
      IF to_jsonb(NEW) - ARRAY['consumed_calls','released_calls','closed_at']::text[]
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['consumed_calls','released_calls','closed_at']::text[]
         OR NEW.consumed_calls < OLD.consumed_calls
         OR NEW.released_calls < OLD.released_calls
         OR (OLD.closed_at IS NOT NULL AND NEW.closed_at IS DISTINCT FROM OLD.closed_at) THEN
        RAISE EXCEPTION 'AGENT_RESERVATION_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_model_attempts' THEN
      IF to_jsonb(NEW) - ARRAY['status','finished_at','error_code','http_status','latency_ms','actual_model_id','actual_provider_id','input_tokens','output_tokens','total_tokens','cost_usd','input_projection_text','projection_purged_at']::text[]
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['status','finished_at','error_code','http_status','latency_ms','actual_model_id','actual_provider_id','input_tokens','output_tokens','total_tokens','cost_usd','input_projection_text','projection_purged_at']::text[]
         OR (OLD.status <> 'ADMITTED' AND (
           NEW.status IS DISTINCT FROM OLD.status
           OR to_jsonb(NEW) - ARRAY['input_projection_text','projection_purged_at']::text[]
              IS DISTINCT FROM to_jsonb(OLD) - ARRAY['input_projection_text','projection_purged_at']::text[]
         ))
         OR NOT (
           (NEW.input_projection_text IS NOT DISTINCT FROM OLD.input_projection_text
             AND NEW.projection_purged_at IS NOT DISTINCT FROM OLD.projection_purged_at)
           OR (OLD.input_projection_text IS NOT NULL AND OLD.projection_purged_at IS NULL
             AND NEW.input_projection_text IS NULL AND NEW.projection_purged_at IS NOT NULL
             AND NEW.projection_purged_at >= OLD.projection_expires_at
             AND pg_catalog.statement_timestamp() >= OLD.projection_expires_at)
         ) THEN
        RAISE EXCEPTION 'AGENT_ATTEMPT_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_worker_control' THEN
      IF to_jsonb(NEW) - ARRAY['fence_version','lease_owner','active_run_id','lease_expires_at','heartbeat_at','updated_at','attempts_per_minute','last_model_admitted_at','next_model_admission_at']::text[]
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['fence_version','lease_owner','active_run_id','lease_expires_at','heartbeat_at','updated_at','attempts_per_minute','last_model_admitted_at','next_model_admission_at']::text[]
         OR NEW.fence_version < OLD.fence_version THEN
        RAISE EXCEPTION 'AGENT_WORKER_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_admission_receipts' THEN
      RAISE EXCEPTION 'AGENT_RECEIPT_IMMUTABLE' USING ERRCODE = '23514';

    WHEN 'agent_retention_holds' THEN
      IF to_jsonb(NEW) - ARRAY['state','released_at','history_expires_at']::text[]
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['state','released_at','history_expires_at']::text[]
         OR (OLD.state = 'RELEASED' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD))
         OR (OLD.state = 'ACTIVE' AND NEW.state = 'RELEASED' AND NEW.released_at IS NULL) THEN
        RAISE EXCEPTION 'AGENT_HOLD_IMMUTABLE' USING ERRCODE = '23514';
      END IF;

    WHEN 'agent_audit_log' THEN
      RAISE EXCEPTION 'AGENT_AUDIT_IMMUTABLE' USING ERRCODE = '23514';

    ELSE
      RAISE EXCEPTION 'AGENT_INTEGRITY_TABLE_DENIED' USING ERRCODE = '23514';
  END CASE;
  RETURN NEW;
END;
$agent_integrity$`;

const TRIGGER_NAME = 'trg_agent_foundation_update_guard_v1';

const DOWN_GUARD = `SELECT (
  (SELECT count(*) FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'agent_foundation_update_guard_v1'
      AND p.pronargs = 0 AND p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype) = 1
  AND (SELECT count(*) FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
      AND t.tgname = 'trg_agent_foundation_update_guard_v1'
      AND NOT t.tgisinternal AND t.tgenabled = 'O'
      AND t.tgfoid = 'public.agent_foundation_update_guard_v1()'::pg_catalog.regprocedure) = 10
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgfoid = 'public.agent_foundation_update_guard_v1()'::pg_catalog.regprocedure
      AND t.tgname <> 'trg_agent_foundation_update_guard_v1'
  )
) AS safe`;

export class AgentFoundationIntegrity1791763200001 implements MigrationInterface {
  readonly name = 'AgentFoundationIntegrity1791763200001';

  private async prepare(queryRunner: QueryRunner): Promise<void> {
    if (
      queryRunner.connection.options.type !== 'postgres' ||
      queryRunner.isReleased ||
      !queryRunner.isTransactionActive
    ) {
      throw new Error('AGENT_INTEGRITY_TRANSACTION_REQUIRED');
    }
    await queryRunner.query("SET LOCAL lock_timeout = '2s'");
    await queryRunner.query("SET LOCAL statement_timeout = '5s'");
    await queryRunner.query("SET LOCAL TIME ZONE 'UTC'");
    await queryRunner.query('SET LOCAL search_path = pg_catalog');
    await queryRunner.query(
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('vector.agent'), pg_catalog.hashtext('foundation.schema.v1'))",
    );
  }

  async up(queryRunner: QueryRunner): Promise<void> {
    await this.prepare(queryRunner);
    await queryRunner.query(CREATE_GUARD);
    await queryRunner.query(
      'REVOKE ALL ON FUNCTION public.agent_foundation_update_guard_v1() FROM PUBLIC',
    );
    for (const table of TABLES) {
      await queryRunner.query(
        `CREATE TRIGGER "${TRIGGER_NAME}" BEFORE UPDATE ON public."${table}" FOR EACH ROW EXECUTE FUNCTION public.agent_foundation_update_guard_v1()`,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.prepare(queryRunner);
    await queryRunner.query(
      `LOCK TABLE ${TABLES.map((table) => `public."${table}"`).join(', ')} IN ACCESS EXCLUSIVE MODE`,
    );
    const rows: unknown = await queryRunner.query(DOWN_GUARD, [[...TABLES]]);
    if (!Array.isArray(rows) || rows.length !== 1) {
      throw new Error('AGENT_INTEGRITY_DOWN_GUARD');
    }
    const row: unknown = rows[0];
    if (
      typeof row !== 'object' ||
      row === null ||
      Object.keys(row).length !== 1 ||
      !('safe' in row) ||
      row.safe !== true
    ) {
      throw new Error('AGENT_INTEGRITY_DOWN_GUARD');
    }
    for (const table of [...TABLES].reverse()) {
      await queryRunner.query(
        `DROP TRIGGER "${TRIGGER_NAME}" ON public."${table}" RESTRICT`,
      );
    }
    await queryRunner.query(
      'DROP FUNCTION public.agent_foundation_update_guard_v1() RESTRICT',
    );
  }
}
