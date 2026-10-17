import type { MigrationInterface, QueryRunner } from 'typeorm';

// Frozen DDL: future entity changes must not rewrite this migration's history.
const DECISION_CHECKS = {
  ck_agent_decisions_version: 'schema_version = 1',
  ck_agent_decisions_kind: "kind IN ('ADVISORY','PROPOSAL_DRAFT','SKIPPED')",
  ck_agent_decisions_hash: "payload_fingerprint ~ '^[a-f0-9]{64}$'",
  ck_agent_decisions_bytes: 'octet_length(snapshot_text) BETWEEN 2 AND 49152',
  ck_agent_decisions_clock:
    "history_expires_at = created_at + interval '2160 hours'",
  ck_agent_decisions_payload: `(jsonb_typeof(snapshot_text::jsonb) = 'object'
    AND snapshot_text::jsonb -> 'schemaVersion' = '1'::jsonb
    AND snapshot_text::jsonb ->> 'kind' = kind
    AND snapshot_text::jsonb ->> 'caseRef' = case_ref
    AND snapshot_text::jsonb -> 'persistent' = 'false'::jsonb
    AND snapshot_text::jsonb -> 'executionAuthority' = 'false'::jsonb
    AND snapshot_text::jsonb -> 'requiresHumanApproval' = 'true'::jsonb) IS TRUE`,
} as const;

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

export class AgentDecisionStorage1791763200002 implements MigrationInterface {
  readonly name = 'AgentDecisionStorage1791763200002';
  private async prepare(runner: QueryRunner) {
    if (
      runner.connection.options.type !== 'postgres' ||
      runner.isReleased ||
      !runner.isTransactionActive
    )
      throw new Error('AGENT_DECISION_TRANSACTION_REQUIRED');
    await runner.query("SET LOCAL lock_timeout = '2s'");
    await runner.query("SET LOCAL statement_timeout = '5s'");
    await runner.query('SET LOCAL search_path = pg_catalog');
    await runner.query(
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('vector.agent'), pg_catalog.hashtext('foundation.schema.v1'))",
    );
  }
  async up(runner: QueryRunner): Promise<void> {
    await this.prepare(runner);
    await runner.query(`CREATE TABLE public.agent_decisions (
      id uuid NOT NULL, schema_version smallint NOT NULL, case_id uuid NOT NULL, run_id uuid NOT NULL,
      case_ref varchar(80) NOT NULL, kind varchar(16) NOT NULL, snapshot_text text NOT NULL,
      payload_fingerprint varchar(64) NOT NULL, created_at timestamptz(3) NOT NULL, history_expires_at timestamptz(3) NOT NULL,
      CONSTRAINT pk_agent_decisions PRIMARY KEY (id), CONSTRAINT uq_agent_decisions_run UNIQUE (run_id),
      CONSTRAINT fk_agent_decisions_case FOREIGN KEY (case_id) REFERENCES public.agent_cases(id) ON DELETE RESTRICT,
      CONSTRAINT fk_agent_decisions_case_run FOREIGN KEY (case_id,run_id) REFERENCES public.agent_runs(case_id,id) ON DELETE RESTRICT,
      ${Object.entries(DECISION_CHECKS)
        .map(([name, sql]) => `CONSTRAINT ${name} CHECK (${sql})`)
        .join(',\n')}
    )`);
    // No retention worker is installed: conservatively retain snapshots, including
    // pending approvals. Deletion requires a separately reviewed protected path.
    await runner.query(`CREATE FUNCTION public.agent_decision_immutable_v1() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $guard$
      BEGIN RAISE EXCEPTION 'AGENT_DECISION_IMMUTABLE' USING ERRCODE='23514'; END; $guard$`);
    await runner.query(
      'REVOKE ALL ON FUNCTION public.agent_decision_immutable_v1() FROM PUBLIC',
    );
    await runner.query(
      'CREATE TRIGGER trg_agent_decision_immutable_v1 BEFORE UPDATE OR DELETE ON public.agent_decisions FOR EACH ROW EXECUTE FUNCTION public.agent_decision_immutable_v1()',
    );
    await runner.query(
      'CREATE TRIGGER trg_agent_decision_truncate_guard_v1 BEFORE TRUNCATE ON public.agent_decisions FOR EACH STATEMENT EXECUTE FUNCTION public.agent_decision_immutable_v1()',
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await this.prepare(runner);
    const identity: unknown = await runner.query(
      `SELECT c.relkind='r' AND NOT c.relispartition AS safe FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='agent_decisions'`,
    );
    assertSafe(identity, 'AGENT_DECISION_DOWN_IDENTITY');
    await runner.query(
      'LOCK TABLE public.agent_decisions IN ACCESS EXCLUSIVE MODE',
    );
    const empty: unknown = await runner.query(
      'SELECT NOT EXISTS (SELECT 1 FROM public.agent_decisions) AS safe',
    );
    assertSafe(empty, 'AGENT_DECISION_DOWN_NONEMPTY');
    const guard: unknown = await runner.query(`SELECT
      (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgrelid='public.agent_decisions'::regclass AND NOT tgisinternal)=2
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='public.agent_decisions'::regclass AND tgname='trg_agent_decision_immutable_v1' AND tgenabled='O' AND tgtype=27 AND tgfoid='public.agent_decision_immutable_v1()'::regprocedure)
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='public.agent_decisions'::regclass AND tgname='trg_agent_decision_truncate_guard_v1' AND tgenabled='O' AND tgtype=34 AND tgfoid='public.agent_decision_immutable_v1()'::regprocedure)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgfoid='public.agent_decision_immutable_v1()'::regprocedure AND tgrelid<>'public.agent_decisions'::regclass)
      AND (SELECT array_agg(conname::text ORDER BY conname) FROM pg_catalog.pg_constraint WHERE conrelid='public.agent_decisions'::regclass)
        = ARRAY['ck_agent_decisions_bytes','ck_agent_decisions_clock','ck_agent_decisions_hash','ck_agent_decisions_kind','ck_agent_decisions_payload','ck_agent_decisions_version','fk_agent_decisions_case','fk_agent_decisions_case_run','pk_agent_decisions','uq_agent_decisions_run']::text[]
      AND (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_catalog.pg_attribute WHERE attrelid='public.agent_decisions'::regclass AND attnum>0 AND NOT attisdropped)
        = ARRAY['id','schema_version','case_id','run_id','case_ref','kind','snapshot_text','payload_fingerprint','created_at','history_expires_at']::text[]
      AND (SELECT array_agg(indexname::text ORDER BY indexname) FROM pg_catalog.pg_indexes WHERE schemaname='public' AND tablename='agent_decisions')
        = ARRAY['pk_agent_decisions','uq_agent_decisions_run']::text[]
      AS safe`);
    assertSafe(guard, 'AGENT_DECISION_DOWN_DEPENDENCY');
    await runner.query(
      'DROP TRIGGER trg_agent_decision_immutable_v1 ON public.agent_decisions RESTRICT',
    );
    await runner.query(
      'DROP TRIGGER trg_agent_decision_truncate_guard_v1 ON public.agent_decisions RESTRICT',
    );
    await runner.query('DROP TABLE public.agent_decisions RESTRICT');
    await runner.query(
      'DROP FUNCTION public.agent_decision_immutable_v1() RESTRICT',
    );
  }
}
