import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CASCADING_AUDIT_CASE_CHECK,
  CASCADING_KIND_CHECK,
  CASCADING_SOURCE_IDENTITY_CHECK,
} from './1791763200003-CascadingRejectionCase';

// Frozen DDL for agent-multi-vehicle-split, layered on CascadingRejectionCase1791763200003.
// Future entity changes must not rewrite it; down restores the 0003 definitions.
export const SPLIT_KIND_CHECK =
  "\"case_kind\" IN ('REDISPATCH_EXHAUSTED', 'SYNTHETIC', 'CASCADING_REJECTION', 'MULTI_VEHICLE_SPLIT')";
export const SPLIT_SOURCE_IDENTITY_CHECK = `("case_kind" = 'REDISPATCH_EXHAUSTED'
      AND "source_manifest_id" IS NOT NULL
      AND "source_shipment_unit_ids" IS NULL
      AND "source_warning_id" IS NULL
      AND "episode_key" = 'redispatch-exhausted:' || "source_manifest_id"::text)
    OR ("case_kind" = 'MULTI_VEHICLE_SPLIT'
      AND "source_order_id" IS NOT NULL
      AND "source_warning_id" IS NULL
      AND "source_shipment_unit_ids" IS NOT NULL
      AND cardinality("source_shipment_unit_ids") BETWEEN 2 AND 100
      AND "episode_key" = 'multi-vehicle-split:' || "source_order_id"::text)
    OR ("case_kind" = 'SYNTHETIC'
      AND "source_manifest_id" IS NULL
      AND "source_warning_id" IS NULL
      AND "source_shipment_unit_ids" IS NULL
      AND "episode_key" = 'synthetic:' || "id"::text)
    OR ("case_kind" = 'CASCADING_REJECTION'
      AND "source_manifest_id" IS NOT NULL
      AND "source_warning_id" IS NOT NULL
      AND "source_shipment_unit_ids" IS NULL
      AND "episode_key" = 'cascading-rejection:' || "source_warning_id"::text)`;
export const SPLIT_AUDIT_CASE_CHECK = `(CASE WHEN "event_code" <> 'CASE_REGISTERED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['caseKind']::text[] AND "details" - ARRAY['caseKind']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'caseKind')) = 'string' AND ("details" ->> 'caseKind') IN ('REDISPATCH_EXHAUSTED','SYNTHETIC','CASCADING_REJECTION','MULTI_VEHICLE_SPLIT')))) IS TRUE ELSE FALSE END END) IS TRUE`;

function assertSafe(rows: unknown, code: string): void {
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(code);
  const row: unknown = rows[0];
  if (
    row === null ||
    typeof row !== 'object' ||
    Object.keys(row).length !== 1 ||
    !('safe' in row) ||
    row.safe !== true
  )
    throw new Error(code);
}

export class AgentMultiVehicleSplitSchema1791763200004
  implements MigrationInterface
{
  readonly name = 'AgentMultiVehicleSplitSchema1791763200004';
  private async prepare(runner: QueryRunner) {
    if (
      runner.connection.options.type !== 'postgres' ||
      runner.isReleased ||
      !runner.isTransactionActive
    )
      throw new Error('AGENT_MULTI_VEHICLE_SPLIT_TRANSACTION_REQUIRED');
    await runner.query("SET LOCAL lock_timeout = '2s'");
    await runner.query("SET LOCAL statement_timeout = '5s'");
    await runner.query('SET LOCAL search_path = pg_catalog');
    await runner.query(
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('vector.agent'), pg_catalog.hashtext('foundation.schema.v1'))",
    );
    await runner.query(
      'LOCK TABLE public.agent_cases, public.agent_audit_log IN ACCESS EXCLUSIVE MODE',
    );
  }
  async up(runner: QueryRunner): Promise<void> {
    await this.prepare(runner);
    await runner.query(
      'ALTER TABLE public.agent_cases ADD COLUMN source_order_id uuid',
    );
    await runner.query(
      'ALTER TABLE public.agent_cases ADD COLUMN source_shipment_unit_ids uuid[]',
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_kind',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_kind CHECK (${SPLIT_KIND_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_source_identity',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_source_identity CHECK (${SPLIT_SOURCE_IDENTITY_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_audit_log DROP CONSTRAINT ck_agent_audit_log_case_details',
    );
    await runner.query(
      `ALTER TABLE public.agent_audit_log ADD CONSTRAINT ck_agent_audit_log_case_details CHECK (${SPLIT_AUDIT_CASE_CHECK})`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX uq_agent_cases_split_order ON public.agent_cases(source_order_id) WHERE "case_kind" = 'MULTI_VEHICLE_SPLIT'`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await this.prepare(runner);
    const empty: unknown = await runner.query(
      `SELECT (NOT EXISTS (SELECT 1 FROM public.agent_cases WHERE "case_kind" = 'MULTI_VEHICLE_SPLIT' OR "source_order_id" IS NOT NULL OR "source_shipment_unit_ids" IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM public.agent_audit_log WHERE "event_code" = 'CASE_REGISTERED' AND "details" ->> 'caseKind' = 'MULTI_VEHICLE_SPLIT')) AS safe`,
    );
    assertSafe(empty, 'AGENT_MULTI_VEHICLE_SPLIT_DOWN_NONEMPTY');
    await runner.query('DROP INDEX public.uq_agent_cases_split_order RESTRICT');
    await runner.query(
      'ALTER TABLE public.agent_audit_log DROP CONSTRAINT ck_agent_audit_log_case_details',
    );
    await runner.query(
      `ALTER TABLE public.agent_audit_log ADD CONSTRAINT ck_agent_audit_log_case_details CHECK (${CASCADING_AUDIT_CASE_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_source_identity',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_source_identity CHECK (${CASCADING_SOURCE_IDENTITY_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_kind',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_kind CHECK (${CASCADING_KIND_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP COLUMN source_shipment_unit_ids RESTRICT',
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP COLUMN source_order_id RESTRICT',
    );
  }
}
