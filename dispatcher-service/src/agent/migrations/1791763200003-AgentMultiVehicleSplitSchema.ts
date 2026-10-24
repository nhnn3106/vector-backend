import type { MigrationInterface, QueryRunner } from 'typeorm';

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

// Frozen copies: a migration must not change when the entity's expression does.
const AUDIT_CASE_DETAILS_V0 = `(CASE WHEN "event_code" <> 'CASE_REGISTERED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['caseKind']::text[] AND "details" - ARRAY['caseKind']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'caseKind')) = 'string' AND ("details" ->> 'caseKind') IN ('REDISPATCH_EXHAUSTED','SYNTHETIC')))) IS TRUE ELSE FALSE END END) IS TRUE`;
const AUDIT_CASE_DETAILS_V1 = `(CASE WHEN "event_code" <> 'CASE_REGISTERED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['caseKind']::text[] AND "details" - ARRAY['caseKind']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'caseKind')) = 'string' AND ("details" ->> 'caseKind') IN ('REDISPATCH_EXHAUSTED','MULTI_VEHICLE_SPLIT','SYNTHETIC')))) IS TRUE ELSE FALSE END END) IS TRUE`;

export class AgentMultiVehicleSplitSchema1791763200003
  implements MigrationInterface
{
  readonly name = 'AgentMultiVehicleSplitSchema1791763200003';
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
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_kind CHECK ("case_kind" IN ('REDISPATCH_EXHAUSTED', 'MULTI_VEHICLE_SPLIT', 'SYNTHETIC'))`,
    );

    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_source_identity',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_source_identity CHECK (
        ("case_kind" = 'REDISPATCH_EXHAUSTED'
          AND "source_manifest_id" IS NOT NULL
          AND "source_shipment_unit_ids" IS NULL
          AND "episode_key" = 'redispatch-exhausted:' || "source_manifest_id"::text)
        OR ("case_kind" = 'MULTI_VEHICLE_SPLIT'
          AND "source_order_id" IS NOT NULL
          AND "source_shipment_unit_ids" IS NOT NULL
          AND cardinality("source_shipment_unit_ids") BETWEEN 2 AND 100
          AND "episode_key" = 'multi-vehicle-split:' || "source_order_id"::text)
        OR ("case_kind" = 'SYNTHETIC'
          AND "source_manifest_id" IS NULL
          AND "source_shipment_unit_ids" IS NULL
          AND "episode_key" = 'synthetic:' || "id"::text)
      )`,
    );

    await runner.query(
      'ALTER TABLE public.agent_audit_log DROP CONSTRAINT ck_agent_audit_log_case_details',
    );
    await runner.query(
      `ALTER TABLE public.agent_audit_log ADD CONSTRAINT ck_agent_audit_log_case_details CHECK (${AUDIT_CASE_DETAILS_V1})`,
    );

    await runner.query(
      `CREATE UNIQUE INDEX uq_agent_cases_split_order ON public.agent_cases(source_order_id) WHERE "case_kind" = 'MULTI_VEHICLE_SPLIT'`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await this.prepare(runner);

    const noSplitCases: unknown = await runner.query(
      `SELECT (NOT EXISTS (SELECT 1 FROM public.agent_cases WHERE "case_kind" = 'MULTI_VEHICLE_SPLIT')
        AND NOT EXISTS (SELECT 1 FROM public.agent_audit_log WHERE "event_code" = 'CASE_REGISTERED' AND "details" ->> 'caseKind' = 'MULTI_VEHICLE_SPLIT')) AS safe`,
    );
    assertSafe(noSplitCases, 'AGENT_MULTI_VEHICLE_SPLIT_DOWN_NONEMPTY');

    await runner.query(
      'DROP INDEX public.uq_agent_cases_split_order',
    );
    await runner.query(
      'ALTER TABLE public.agent_audit_log DROP CONSTRAINT ck_agent_audit_log_case_details',
    );
    await runner.query(
      `ALTER TABLE public.agent_audit_log ADD CONSTRAINT ck_agent_audit_log_case_details CHECK (${AUDIT_CASE_DETAILS_V0})`,
    );

    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_source_identity',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_source_identity CHECK (
        ("case_kind" = 'REDISPATCH_EXHAUSTED'
          AND "source_manifest_id" IS NOT NULL
          AND "episode_key" = 'redispatch-exhausted:' || "source_manifest_id"::text)
        OR ("case_kind" = 'SYNTHETIC'
          AND "source_manifest_id" IS NULL
          AND "episode_key" = 'synthetic:' || "id"::text)
      )`,
    );

    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_kind',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_kind CHECK ("case_kind" IN ('REDISPATCH_EXHAUSTED', 'SYNTHETIC'))`,
    );

    await runner.query(
      'ALTER TABLE public.agent_cases DROP COLUMN source_shipment_unit_ids',
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP COLUMN source_order_id',
    );
  }
}
