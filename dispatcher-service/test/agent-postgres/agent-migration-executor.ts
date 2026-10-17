import type { QueryRunner } from 'typeorm';
import { z } from 'zod';
import { createAgentDataSource } from '../../src/agent/persistence/agent-data-source';
import { AgentFoundationSchema1791763200000 } from '../../src/agent/migrations/1791763200000-AgentFoundationSchema';
import { AgentFoundationIntegrity1791763200001 } from '../../src/agent/migrations/1791763200001-AgentFoundationIntegrity';
import { isApprovedAgentMigrationRequest } from './docker-engine-adapter';

export type AgentMigrationRequest = Readonly<{
  target: object;
  connectPermit: object;
  expected: Readonly<{
    database: string;
    user: string;
    databaseOid: string;
    roleOid: string;
    probeRoleOid: string;
    nonce: string;
    markerDigest: string;
    containerId: string;
    networkId: string;
    daemonId: string;
    profileHash: string;
    bootFingerprint: string;
  }>;
  revalidateDocker(): Promise<void>;
  track(close: () => Promise<void>): void;
  untrack(close: () => Promise<void>): void;
}>;

const identity = z.strictObject({
  database: z.string(),
  currentUser: z.string(),
  sessionUser: z.string(),
  databaseOid: z.string(),
  ownerOid: z.string(),
  roleOid: z.string(),
  version: z.literal('170011'),
  encoding: z.literal('UTF8'),
  catalogEncoding: z.literal('UTF8'),
  timezone: z.literal('UTC'),
  serverPort: z.literal(5432),
  dataDirectory: z.literal('/var/lib/postgresql/data'),
});
const marker = z.strictObject({
  nonce: z.string(),
  markerDigest: z.string(),
  daemonId: z.string(),
  containerId: z.string(),
  networkId: z.string(),
  profileHash: z.string(),
  bootFingerprint: z.string(),
  databaseOid: z.string(),
  bootstrapRoleOid: z.string(),
  probeRoleOid: z.string(),
});
const identitySql = `SELECT current_database() AS database, current_user AS "currentUser",
 session_user AS "sessionUser", d.oid::text AS "databaseOid", d.datdba::text AS "ownerOid",
 r.oid::text AS "roleOid", current_setting('server_version_num') AS version,
 current_setting('server_encoding') AS encoding, pg_catalog.pg_encoding_to_char(d.encoding) AS "catalogEncoding",
 current_setting('TimeZone') AS timezone, pg_catalog.inet_server_port() AS "serverPort",
 current_setting('data_directory') AS "dataDirectory"
 FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.rolname = current_user
 WHERE d.datname = current_database()`;
const markerSql =
  'SELECT binding FROM agent_test_harness.ownership_marker WHERE singleton = true';

function onlyRow(value: unknown): unknown {
  if (!Array.isArray(value) || value.length !== 1)
    throw new Error('AGENT_MIGRATION_TARGET_UNVERIFIED');
  return value[0] as unknown;
}

function sqlState(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const driverError: unknown =
    'driverError' in error ? error.driverError : error;
  return typeof driverError === 'object' &&
    driverError !== null &&
    'code' in driverError &&
    typeof driverError.code === 'string'
    ? driverError.code
    : undefined;
}

async function expectCheckFailure(
  runner: QueryRunner,
  sql: string,
  parameters: unknown[],
): Promise<void> {
  await runner.query('SAVEPOINT agent_integrity_probe');
  let rejected = false;
  try {
    await runner.query(sql, parameters);
  } catch (error) {
    rejected = sqlState(error) === '23514';
  } finally {
    await runner.query('ROLLBACK TO SAVEPOINT agent_integrity_probe');
    await runner.query('RELEASE SAVEPOINT agent_integrity_probe');
  }
  if (!rejected) throw new Error('AGENT_MIGRATION_CONSTRAINT_UNVERIFIED');
}

async function preflight(
  runner: QueryRunner,
  request: AgentMigrationRequest,
): Promise<void> {
  await request.revalidateDocker();
  const observed = identity.parse(onlyRow(await runner.query(identitySql)));
  const expected = request.expected;
  if (
    observed.database !== expected.database ||
    observed.currentUser !== expected.user ||
    observed.sessionUser !== expected.user ||
    observed.databaseOid !== expected.databaseOid ||
    observed.ownerOid !== expected.roleOid ||
    observed.roleOid !== expected.roleOid
  )
    throw new Error('AGENT_MIGRATION_TARGET_UNVERIFIED');
  const binding = marker.parse(
    z
      .strictObject({ binding: z.unknown() })
      .parse(onlyRow(await runner.query(markerSql))).binding,
  );
  for (const [key, value] of Object.entries({
    nonce: expected.nonce,
    markerDigest: expected.markerDigest,
    daemonId: expected.daemonId,
    containerId: expected.containerId,
    networkId: expected.networkId,
    profileHash: expected.profileHash,
    bootFingerprint: expected.bootFingerprint,
    databaseOid: expected.databaseOid,
    bootstrapRoleOid: expected.roleOid,
    probeRoleOid: expected.probeRoleOid,
  })) {
    if (binding[key as keyof typeof binding] !== value)
      throw new Error('AGENT_MIGRATION_TARGET_UNVERIFIED');
  }
  await request.revalidateDocker();
}

/** Fixed C3.2/C3.3 up/verify/down operation. No caller SQL or migration list. */
export async function executeApprovedAgentMigrations(
  request: unknown,
): Promise<Readonly<{ status: 'VERIFIED'; tables: number; checks: number }>> {
  if (!isApprovedAgentMigrationRequest(request))
    throw new Error('AGENT_MIGRATION_NOT_AUTHORIZED');
  const approved = request;
  await approved.revalidateDocker();
  const source = createAgentDataSource(approved.target, approved.connectPermit);
  let runner: QueryRunner | undefined;
  const close = async () => {
    if (source.isInitialized) await source.destroy();
  };
  try {
    await source.initialize();
    approved.track(close);
    runner = source.createQueryRunner();
    await runner.connect();
    await preflight(runner, approved);
    await runner.startTransaction();
    let injectedFailure = false;
    try {
      await runner.query(
        'CREATE TABLE public.agent_migrations (id integer PRIMARY KEY)',
      );
      await new AgentFoundationSchema1791763200000().up(runner);
      try {
        await runner.query('SELECT 1 / 0');
      } catch (error) {
        injectedFailure = sqlState(error) === '22012';
      }
    } finally {
      await runner.rollbackTransaction();
    }
    if (!injectedFailure)
      throw new Error('AGENT_MIGRATION_ROLLBACK_UNVERIFIED');
    const absent = z
      .strictObject({
        foundation: z.null(),
        history: z.null(),
      })
      .parse(
        onlyRow(
          await runner.query(`SELECT
          pg_catalog.to_regclass('public.agent_cases') AS foundation,
          pg_catalog.to_regclass('public.agent_migrations') AS history`),
        ),
      );
    if (absent.foundation !== null || absent.history !== null)
      throw new Error('AGENT_MIGRATION_ROLLBACK_UNVERIFIED');
    await preflight(runner, approved);
    await runner.startTransaction();
    try {
      await runner.query(`CREATE TABLE public.agent_migrations (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        timestamp bigint NOT NULL,
        name varchar(255) NOT NULL UNIQUE
      )`);
      await new AgentFoundationSchema1791763200000().up(runner);
      await runner.query(
        'INSERT INTO public.agent_migrations (timestamp, name) VALUES ($1, $2)',
        [1791763200000, 'AgentFoundationSchema1791763200000'],
      );
      await new AgentFoundationIntegrity1791763200001().up(runner);
      await runner.query(
        'INSERT INTO public.agent_migrations (timestamp, name) VALUES ($1, $2)',
        [1791763200001, 'AgentFoundationIntegrity1791763200001'],
      );
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    }
    const catalog = z
      .strictObject({
        tables: z.number(),
        checks: z.number(),
        primaryKeys: z.number(),
        uniqueKeys: z.number(),
        foreignKeys: z.number(),
        indexes: z.number(),
        triggers: z.number(),
      })
      .parse(
        onlyRow(
          await runner.query(`SELECT
          (SELECT count(*)::integer FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relkind='r' AND c.relname LIKE 'agent_%' AND c.relname <> 'agent_migrations') AS tables,
          (SELECT count(*)::integer FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
            JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname LIKE 'agent_%' AND c.relname <> 'agent_migrations' AND k.contype='c') AS checks,
          (SELECT count(*)::integer FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
            JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname LIKE 'agent_%' AND c.relname <> 'agent_migrations' AND k.contype='p') AS "primaryKeys",
          (SELECT count(*)::integer FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
            JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname LIKE 'agent_%' AND c.relname <> 'agent_migrations' AND k.contype='u') AS "uniqueKeys",
          (SELECT count(*)::integer FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
            JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname LIKE 'agent_%' AND c.relname <> 'agent_migrations' AND k.contype='f') AS "foreignKeys",
          (SELECT count(*)::integer FROM pg_catalog.pg_indexes i
            WHERE i.schemaname='public' AND i.tablename LIKE 'agent_%'
              AND i.tablename <> 'agent_migrations' AND
              (i.indexname LIKE 'idx_agent_%' OR i.indexname IN
                ('uq_agent_cases_exhausted_manifest', 'uq_agent_runs_active_case',
                 'uq_agent_worker_control_active_run'))) AS indexes,
          (SELECT count(*)::integer FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
            JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname LIKE 'agent_%' AND t.tgname='trg_agent_foundation_update_guard_v1'
              AND NOT t.tgisinternal AND t.tgenabled='O') AS triggers`),
        ),
      );
    if (
      catalog.tables !== 10 ||
      catalog.checks !== 81 ||
      catalog.primaryKeys !== 10 ||
      catalog.uniqueKeys !== 10 ||
      catalog.foreignKeys !== 12 ||
      catalog.indexes !== 27 ||
      catalog.triggers !== 10
    )
      throw new Error('AGENT_MIGRATION_CATALOG_MISMATCH');
    await runner.startTransaction();
    try {
      const caseId = '11111111-1111-4111-8111-111111111111';
      const caseInsert = `INSERT INTO public.agent_cases
        (id, case_kind, source_manifest_id, episode_key, state, next_generation,
         last_completed_at, cooldown_until, created_at, updated_at, tombstoned_at)
        VALUES ($1, 'SYNTHETIC', NULL, $2, $3, 0, NULL, NULL,
          pg_catalog.statement_timestamp(), pg_catalog.statement_timestamp(), NULL)`;
      await expectCheckFailure(runner, caseInsert, [
        caseId,
        `synthetic:${caseId}`,
        'INVALID',
      ]);
      await runner.query(caseInsert, [caseId, `synthetic:${caseId}`, 'OPEN']);
      const auditId = '22222222-2222-4222-8222-222222222222';
      await runner.query(
        `INSERT INTO public.agent_audit_log
          (id, schema_version, case_id, run_id, event_code, actor_ref, details,
           occurred_at, created_at, history_expires_at)
         SELECT $1, 1, $2, NULL, 'CASE_REGISTERED', $3, $4::jsonb,
                now_at, now_at, now_at + interval '2160 hours'
         FROM (SELECT pg_catalog.statement_timestamp() AS now_at) s`,
        [
          auditId,
          caseId,
          `actor_${'a'.repeat(64)}`,
          JSON.stringify({ caseKind: 'SYNTHETIC' }),
        ],
      );
      await expectCheckFailure(
        runner,
        'UPDATE public.agent_audit_log SET details = details WHERE id = $1',
        [auditId],
      );
      let refusedNonempty = false;
      try {
        await new AgentFoundationIntegrity1791763200001().down(runner);
        await new AgentFoundationSchema1791763200000().down(runner);
      } catch {
        refusedNonempty = true;
      }
      if (!refusedNonempty)
        throw new Error('AGENT_MIGRATION_DOWN_GUARD_UNVERIFIED');
    } finally {
      await runner.rollbackTransaction();
    }
    await preflight(runner, approved);
    await runner.startTransaction();
    try {
      await new AgentFoundationIntegrity1791763200001().down(runner);
      await runner.query(
        'DELETE FROM public.agent_migrations WHERE name = $1',
        ['AgentFoundationIntegrity1791763200001'],
      );
      await new AgentFoundationSchema1791763200000().down(runner);
      await runner.query(
        'DELETE FROM public.agent_migrations WHERE name = $1',
        ['AgentFoundationSchema1791763200000'],
      );
      await runner.query('DROP TABLE public.agent_migrations RESTRICT');
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    }
    const removed = z
      .strictObject({ tables: z.number(), functions: z.number() })
      .parse(
        onlyRow(
          await runner.query(`SELECT
            (SELECT count(*)::integer FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='public' AND c.relkind='r' AND c.relname LIKE 'agent_%') AS tables,
            (SELECT count(*)::integer FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname='public' AND p.proname='agent_foundation_update_guard_v1') AS functions`),
        ),
      );
    if (removed.tables !== 0 || removed.functions !== 0)
      throw new Error('AGENT_MIGRATION_DOWN_UNVERIFIED');
    return Object.freeze({ status: 'VERIFIED', tables: 10, checks: 81 });
  } finally {
    try {
      if (runner && !runner.isReleased) await runner.release();
    } finally {
      await close();
      approved.untrack(close);
    }
  }
}
