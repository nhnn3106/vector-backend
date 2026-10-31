import type { MigrationInterface, QueryRunner } from 'typeorm';

// Frozen DDL for agent-cascading-rejection: future entity changes must not rewrite it.
export const CASCADING_KIND_CHECK =
  "\"case_kind\" IN ('REDISPATCH_EXHAUSTED', 'SYNTHETIC', 'CASCADING_REJECTION')";
export const CASCADING_SOURCE_IDENTITY_CHECK = `("case_kind" = 'REDISPATCH_EXHAUSTED'
      AND "source_manifest_id" IS NOT NULL
      AND "source_warning_id" IS NULL
      AND "episode_key" = 'redispatch-exhausted:' || "source_manifest_id"::text)
    OR ("case_kind" = 'SYNTHETIC'
      AND "source_manifest_id" IS NULL
      AND "source_warning_id" IS NULL
      AND "episode_key" = 'synthetic:' || "id"::text)
    OR ("case_kind" = 'CASCADING_REJECTION'
      AND "source_manifest_id" IS NOT NULL
      AND "source_warning_id" IS NOT NULL
      AND "episode_key" = 'cascading-rejection:' || "source_warning_id"::text)`;
const auditCaseCheck = (
  kinds: string,
) => `(CASE WHEN "event_code" <> 'CASE_REGISTERED' THEN TRUE ELSE
    CASE WHEN jsonb_typeof("details") = 'object' THEN
    ("details" ?& ARRAY['caseKind']::text[] AND "details" - ARRAY['caseKind']::text[] = '{}'::jsonb
    AND ((jsonb_typeof(("details" -> 'caseKind')) = 'string' AND ("details" ->> 'caseKind') IN (${kinds})))) IS TRUE ELSE FALSE END END) IS TRUE`;
export const CASCADING_AUDIT_CASE_CHECK = auditCaseCheck(
  "'REDISPATCH_EXHAUSTED','SYNTHETIC','CASCADING_REJECTION'",
);
const LEGACY_AUDIT_CASE_CHECK = auditCaseCheck(
  "'REDISPATCH_EXHAUSTED','SYNTHETIC'",
);
const LEGACY_KIND_CHECK =
  "\"case_kind\" IN ('REDISPATCH_EXHAUSTED', 'SYNTHETIC')";
const LEGACY_SOURCE_IDENTITY_CHECK = `("case_kind" = 'REDISPATCH_EXHAUSTED'
      AND "source_manifest_id" IS NOT NULL
      AND "episode_key" = 'redispatch-exhausted:' || "source_manifest_id"::text)
    OR ("case_kind" = 'SYNTHETIC'
      AND "source_manifest_id" IS NULL
      AND "episode_key" = 'synthetic:' || "id"::text)`;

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

export class CascadingRejectionCase1791763200003 implements MigrationInterface {
  readonly name = 'CascadingRejectionCase1791763200003';
  private async prepare(runner: QueryRunner) {
    if (
      runner.connection.options.type !== 'postgres' ||
      runner.isReleased ||
      !runner.isTransactionActive
    )
      throw new Error('AGENT_CASCADING_TRANSACTION_REQUIRED');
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
      'ALTER TABLE public.agent_cases ADD COLUMN source_warning_id uuid NULL',
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_kind',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_kind CHECK (${CASCADING_KIND_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_source_identity',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_source_identity CHECK (${CASCADING_SOURCE_IDENTITY_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_audit_log DROP CONSTRAINT ck_agent_audit_log_case_details',
    );
    await runner.query(
      `ALTER TABLE public.agent_audit_log ADD CONSTRAINT ck_agent_audit_log_case_details CHECK (${CASCADING_AUDIT_CASE_CHECK})`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX uq_agent_cases_cascading_warning ON public.agent_cases (source_warning_id) WHERE case_kind = 'CASCADING_REJECTION'`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await this.prepare(runner);
    const empty: unknown = await runner.query(
      `SELECT NOT EXISTS (SELECT 1 FROM public.agent_cases WHERE case_kind = 'CASCADING_REJECTION' OR source_warning_id IS NOT NULL) AS safe`,
    );
    assertSafe(empty, 'AGENT_CASCADING_DOWN_NONEMPTY');
    // Audit rows of a cascading case cannot exist without that case (FK RESTRICT).
    await runner.query(
      'ALTER TABLE public.agent_audit_log DROP CONSTRAINT ck_agent_audit_log_case_details',
    );
    await runner.query(
      `ALTER TABLE public.agent_audit_log ADD CONSTRAINT ck_agent_audit_log_case_details CHECK (${LEGACY_AUDIT_CASE_CHECK})`,
    );
    await runner.query(
      'DROP INDEX public.uq_agent_cases_cascading_warning RESTRICT',
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_source_identity',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_source_identity CHECK (${LEGACY_SOURCE_IDENTITY_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP CONSTRAINT ck_agent_cases_kind',
    );
    await runner.query(
      `ALTER TABLE public.agent_cases ADD CONSTRAINT ck_agent_cases_kind CHECK (${LEGACY_KIND_CHECK})`,
    );
    await runner.query(
      'ALTER TABLE public.agent_cases DROP COLUMN source_warning_id RESTRICT',
    );
  }
}
