import { z } from 'zod';
import type { DataSource } from 'typeorm';
import type { AgentBusinessRead } from './agent-production-read.ports';

const identitySchema = z.strictObject({
  database: z.string().min(1),
  username: z.string().min(1),
});
function safeSource(source: DataSource) {
  if (
    source.options.type !== 'postgres' ||
    source.options.synchronize !== false ||
    source.options.migrationsRun !== false ||
    source.options.dropSchema !== false ||
    source.options.installExtensions !== false
  )
    throw new Error('AGENT_RUNTIME_DATASOURCE_UNSAFE');
}
async function assertIdentity(
  query: (sql: string) => Promise<unknown>,
  expected: { database: string; username: string },
) {
  const rows = z
    .array(
      z.object({
        database: z.string(),
        username: z.string(),
        sessionUsername: z.string(),
        superuser: z.boolean(),
      }),
    )
    .length(1)
    .parse(
      await query(
        `SELECT current_database() AS database,current_user AS username,session_user AS "sessionUsername",r.rolsuper AS superuser FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`,
      ),
    );
  const row = rows[0];
  if (
    row.database !== expected.database ||
    row.username !== expected.username ||
    row.sessionUsername !== expected.username ||
    row.superuser
  )
    throw new Error('AGENT_RUNTIME_IDENTITY_UNSAFE');
}

/** Separate reader connection; every operation is PostgreSQL READ ONLY and bounded.
 * It rejects producer table ownership/write grants before issuing the data SELECT.
 * Creating this closure does not connect; use only after runtime approval.
 */
export function createAgentBusinessRead(
  source: DataSource,
  identity: { database: string; username: string },
  timeoutMs: number,
): AgentBusinessRead {
  safeSource(source);
  const expected = identitySchema.parse(identity);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3000)
    throw new Error('AGENT_READ_TIMEOUT_INVALID');
  return async (sql, parameters) => {
    if (!/^SELECT\s/.test(sql) || sql.includes(';'))
      throw new Error('AGENT_READ_SQL_INVALID');
    return source.transaction(async (manager) => {
      await manager.query('SET TRANSACTION READ ONLY');
      await manager.query(`SET LOCAL statement_timeout = '${timeoutMs}ms'`);
      await manager.query(`SET LOCAL lock_timeout = '${timeoutMs}ms'`);
      await assertIdentity((query) => manager.query(query), expected);
      const rows = z
        .array(z.object({ writable: z.boolean() }))
        .length(1)
        .parse(
          await manager.query(
            `SELECT EXISTS (SELECT 1 FROM unnest(ARRAY['public.manifests','public.manifest_stops','public.dispatcher_orders','public.manifest_addon_offers','public.stop_status_event_outbox']) AS t(name) WHERE pg_catalog.has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE')) AS writable`,
          ),
        );
      if (rows[0].writable) throw new Error('AGENT_PRODUCER_ROLE_WRITABLE');
      return manager.query<unknown>(sql, [...parameters]);
    });
  };
}

/** Explicit safety callback for composition.start. No schema creation/repair. */
export function createAgentStorageSafetyCheck(
  source: DataSource,
  identity: { database: string; username: string },
): () => Promise<void> {
  safeSource(source);
  const expected = identitySchema.parse(identity);
  return async () => {
    await assertIdentity((query) => source.query(query), expected);
    const rows = z
      .array(z.object({ ready: z.boolean() }))
      .length(1)
      .parse(
        await source.query(
          `SELECT bool_and(pg_catalog.to_regclass(t.name) IS NOT NULL) AS ready FROM unnest(ARRAY['public.agent_cases','public.agent_runs','public.agent_evidence','public.agent_worker_control','public.agent_admission_receipts','public.agent_audit_log','public.agent_decisions']) AS t(name)`,
        ),
      );
    if (!rows[0].ready) throw new Error('AGENT_STORAGE_SCHEMA_MISSING');
    const guards = z
      .array(z.object({ ready: z.boolean() }))
      .length(1)
      .parse(
        await source.query(`SELECT
      (SELECT relkind='r' FROM pg_catalog.pg_class WHERE oid='public.agent_decisions'::regclass)
      AND (SELECT count(*)=2 FROM pg_catalog.pg_trigger WHERE tgrelid='public.agent_decisions'::regclass AND NOT tgisinternal AND tgenabled='O' AND tgfoid='public.agent_decision_immutable_v1()'::regprocedure AND ((tgname='trg_agent_decision_immutable_v1' AND tgtype=27) OR (tgname='trg_agent_decision_truncate_guard_v1' AND tgtype=34)))
      AND (SELECT count(*)=2 FROM pg_catalog.pg_constraint WHERE conrelid='public.agent_decisions'::regclass AND contype='f' AND convalidated)
      AND (SELECT count(*)=6 FROM pg_catalog.pg_constraint WHERE conrelid='public.agent_decisions'::regclass AND contype='c' AND convalidated)
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.agent_decisions'::regclass AND conname='uq_agent_decisions_run' AND contype='u') AS ready`),
      );
    if (!guards[0].ready) throw new Error('AGENT_STORAGE_GUARDS_MISSING');
  };
}
