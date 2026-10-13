import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { PROVISIONAL_POSTGRES_PROFILE as profile } from './postgres-image-profile';

// This is a fixed-purpose consumer, not a target constructor or SQL permission.
// Runtime membership is checked by the canonical Docker material owner.
export type OwnedSqlProbeRequest = Readonly<{
  port: number;
  database: string;
  user: string;
  password: Buffer;
  nonce: string;
  markerDigest: string;
  containerId: string;
  networkId: string;
  daemonId: string;
  profileHash: string;
  bootFingerprint: string;
  deadline: number;
  revalidateDocker(): Promise<void>;
  track(close: () => Promise<void>): void;
  untrack(close: () => Promise<void>): void;
}>;
export type SqlProbeResult = Readonly<
  | {
      ok: true;
      databaseOid: string;
      bootstrapRoleOid: string;
      probeRoleOid: string;
      observedAtMonotonicMs: number;
    }
  | {
      ok: false;
      code: 'SQL_REJECTED' | 'SQL_OUTCOME_UNKNOWN' | 'SQL_CLOSE_FAILED';
      substage?: SqlFailureSubstage;
      failureKind?: 'REJECTED' | 'TIMEOUT' | 'OUTCOME_UNKNOWN' | 'CLOSE_FAILED';
    }
>;
export type SqlFailureSubstage =
  | 'ADMISSION'
  | 'BOOTSTRAP_CONNECT'
  | 'BOOTSTRAP_IDENTITY'
  | 'BASELINE'
  | 'PRE_TRANSACTION_TARGET'
  | 'BEGIN'
  | 'PRE_DDL_TARGET'
  | 'CREATE_SCHEMA'
  | 'REVOKE_SCHEMA_PUBLIC'
  | 'PREPARE_PROBE_ROLE'
  | 'CREATE_PROBE_ROLE'
  | 'REVOKE_DATABASE_PUBLIC'
  | 'REVOKE_PUBLIC_SCHEMA_CREATE'
  | 'GRANT_PROBE_CONNECT'
  | 'GRANT_PROBE_SCHEMA_USAGE'
  | 'CREATE_MARKER_TABLE'
  | 'REVOKE_MARKER_PUBLIC'
  | 'GRANT_MARKER_SELECT'
  | 'ROLE_LOOKUP'
  | 'MARKER_WRITE'
  | 'MARKER_VERIFY'
  | 'PRE_COMMIT_TARGET'
  | 'COMMIT'
  | 'PROBE_CONNECT'
  | 'PROBE_IDENTITY'
  | 'PROBE_PRIVILEGES'
  | 'PROBE_MARKER'
  | 'FINAL_REVALIDATION'
  | 'CLOSE';
type PgClient = {
  connect(): Promise<void>;
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
  end(): Promise<void>;
  on(event: 'error', listener: () => void): void;
};
type PgModule = { Client: new (options: Record<string, unknown>) => PgClient };
const oid = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .refine((value) => BigInt(value) <= 4294967295n);
const name = z.string().regex(/^agent_[a-f0-9]{24}(?:_probe)?$/);
const identity = z.strictObject({
  database: name,
  currentUser: name,
  sessionUser: name,
  databaseOid: oid,
  ownerOid: oid,
  roleOid: oid,
  version: z.literal('170011'),
  encoding: z.literal('UTF8'),
  catalogEncoding: z.literal('UTF8'),
  timezone: z.literal('UTC'),
  serverPort: z.literal(5432),
  backendPid: z.int().positive(),
  superuser: z.boolean(),
  createDatabase: z.boolean(),
  createRole: z.boolean(),
  replication: z.boolean(),
  bypassRls: z.boolean(),
  login: z.literal(true),
  canConnect: z.literal(true),
  canCreate: z.boolean(),
  canTemp: z.boolean(),
});
const markerSchema = z.strictObject({
  nonce: z.string().regex(/^[a-f0-9]{64}$/),
  markerDigest: z.string().regex(/^[a-f0-9]{64}$/),
  daemonId: z.string().min(1).max(128),
  containerId: z.string().regex(/^[a-f0-9]{64}$/),
  networkId: z.string().regex(/^[a-f0-9]{64}$/),
  profileHash: z.string().regex(/^[a-f0-9]{64}$/),
  bootFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  databaseOid: oid,
  bootstrapRoleOid: oid,
  probeRoleOid: oid,
});
const identityQuery = `SELECT current_database() AS database, current_user AS "currentUser",
 session_user AS "sessionUser", d.oid::text AS "databaseOid", d.datdba::text AS "ownerOid",
 r.oid::text AS "roleOid", current_setting('server_version_num') AS version,
 current_setting('server_encoding') AS encoding, pg_encoding_to_char(d.encoding) AS "catalogEncoding",
 current_setting('TimeZone') AS timezone, inet_server_port() AS "serverPort", pg_backend_pid() AS "backendPid",
 r.rolsuper AS superuser, r.rolcreatedb AS "createDatabase", r.rolcreaterole AS "createRole",
 r.rolreplication AS replication, r.rolbypassrls AS "bypassRls", r.rolcanlogin AS login,
 has_database_privilege(current_user,d.oid,'CONNECT') AS "canConnect",
 has_database_privilege(current_user,d.oid,'CREATE') AS "canCreate",
 has_database_privilege(current_user,d.oid,'TEMP') AS "canTemp"
 FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.rolname=current_user
 WHERE d.datname=current_database()`;
const baselineQuery = `SELECT
 (SELECT array_agg(nspname::text ORDER BY nspname) FROM pg_catalog.pg_namespace
 WHERE nspname NOT IN ('pg_catalog','pg_toast','information_schema')) AS schemas,
 (SELECT jsonb_agg(jsonb_build_object('name',e.extname,'version',e.extversion,'schema',n.nspname) ORDER BY e.extname)
 FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace) AS extensions,
 NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname NOT IN ('pg_catalog','pg_toast','information_schema')) AS "noRelations",
 NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog','pg_toast','information_schema')) AS "noFunctions",
 current_setting('data_directory') AS "dataDirectory"`;
const privilegeQuery = `SELECT
 NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE has_schema_privilege(current_user,oid,'CREATE')) AS "noSchemaCreate",
 NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user)) AS "noMembership",
 has_schema_privilege(current_user,'agent_test_harness','USAGE') AS "schemaUsage",
 has_table_privilege(current_user,'agent_test_harness.ownership_marker','SELECT') AS "markerSelect",
 NOT has_table_privilege(current_user,'agent_test_harness.ownership_marker','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS "noMarkerWrite"`;
const readMarker = `SELECT binding FROM agent_test_harness.ownership_marker WHERE singleton=true`;
function row(result: unknown): unknown {
  return z.object({ rows: z.tuple([z.unknown()]) }).parse(result).rows[0];
}
function identifier(value: string): string {
  return `"${name.parse(value)}"`;
}

/** No I/O at import/construction, no caller config, no client or SQL export. */
export async function verifyOwnedPostgresIdentity(
  input: unknown,
): Promise<SqlProbeResult> {
  // Fixed lazy import avoids an initialization cycle. The exported predicate cannot mint.
  /* eslint-disable @typescript-eslint/no-require-imports -- Fixed lazy owner module avoids initialization cycle. */
  const owner =
    require('./docker-engine-adapter') as typeof import('./docker-engine-adapter');
  /* eslint-enable @typescript-eslint/no-require-imports */
  if (!owner.isOwnedSqlProbeRequest(input))
    return {
      ok: false,
      code: 'SQL_REJECTED',
      substage: 'ADMISSION',
      failureKind: 'REJECTED',
    };
  const request = input;
  const clients: Array<{ client: PgClient; close: () => Promise<void> }> = [];
  let secret = Buffer.alloc(0);
  let lastTime: number;
  try {
    secret = randomBytes(32);
    lastTime = performance.now();
    if (secret.length !== 32 || !Number.isFinite(lastTime) || lastTime < 0)
      throw new Error('SQL_REJECTED');
  } catch {
    secret.fill(0);
    return {
      ok: false,
      code: 'SQL_REJECTED',
      substage: 'ADMISSION',
      failureKind: 'REJECTED',
    };
  }
  let errored = false;
  let transaction = false;
  let commitDispatched = false;
  let committed = false;
  let substage: SqlFailureSubstage = 'ADMISSION';
  let timedOut = false;
  function check() {
    const now = performance.now();
    if (
      Object.keys(process.env).some((key) =>
        /^(PG|POSTGRES|DB_)|^DATABASE_URL$/.test(key),
      ) ||
      !Number.isFinite(now) ||
      now < 0 ||
      now < lastTime ||
      request.deadline - now < 1 ||
      errored ||
      !owner.isOwnedSqlProbeRequest(request)
    )
      throw new Error('SQL_REJECTED');
    lastTime = now;
    return Math.min(3000, request.deadline - now);
  }
  async function bounded<T>(operation: () => Promise<T>): Promise<T> {
    const duration = check();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error('SQL_REJECTED'));
          }, duration);
        }),
      ]);
      check();
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
  async function connection(user: string, password: string): Promise<PgClient> {
    await bounded(request.revalidateDocker);
    check();
    // Library shape assertion does not confer ownership; request membership was checked above.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pg = require('pg') as PgModule;
    const client = new pg.Client({
      host: '127.0.0.1',
      port: request.port,
      database: request.database,
      user,
      password,
      ssl: false,
      connectionTimeoutMillis: Math.floor(check()),
      query_timeout: Math.floor(check()),
      statement_timeout: Math.floor(check()),
      options: '-c timezone=UTC -c search_path=pg_catalog',
      application_name: 'vector-agent-owned-probe',
      keepAlive: false,
    });
    let closing: Promise<void> | undefined;
    const close = () =>
      (closing ??= (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            client.end(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('SQL_CLOSE_FAILED')),
                3000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      })());
    client.on('error', () => {
      errored = true;
    });
    clients.push({ client, close });
    request.track(close);
    await bounded(() => client.connect());
    await bounded(request.revalidateDocker);
    return client;
  }
  async function query(
    client: PgClient,
    text: string,
    values?: readonly unknown[],
  ) {
    return bounded(() => client.query(text, values));
  }
  let result: SqlProbeResult = { ok: false, code: 'SQL_REJECTED' };
  try {
    name.parse(request.database);
    name.parse(request.user);
    check();
    substage = 'BOOTSTRAP_CONNECT';
    const bootstrap = await connection(
      request.user,
      request.password.toString('hex'),
    );
    substage = 'BOOTSTRAP_IDENTITY';
    const first = identity.parse(row(await query(bootstrap, identityQuery)));
    if (
      first.database !== request.database ||
      first.currentUser !== request.user ||
      first.sessionUser !== request.user ||
      first.ownerOid !== first.roleOid ||
      !first.superuser ||
      !first.createDatabase ||
      !first.createRole ||
      !first.replication ||
      !first.bypassRls ||
      !first.canCreate ||
      !first.canTemp
    )
      throw new Error('SQL_REJECTED');
    substage = 'BASELINE';
    z.strictObject({
      schemas: z.tuple([z.literal('public')]),
      extensions: z.tuple([
        z.strictObject({
          name: z.literal('plpgsql'),
          version: z.literal('1.0'),
          schema: z.literal('pg_catalog'),
        }),
      ]),
      noRelations: z.literal(true),
      noFunctions: z.literal(true),
      dataDirectory: z.literal(profile.image.pgdata),
    }).parse(row(await query(bootstrap, baselineQuery)));
    substage = 'PRE_TRANSACTION_TARGET';
    await bounded(request.revalidateDocker);
    substage = 'BEGIN';
    await query(bootstrap, 'BEGIN');
    transaction = true;
    substage = 'PRE_DDL_TARGET';
    await bounded(request.revalidateDocker);
    // DDL identifiers use the closed server-generated grammar. Secrets stay bound values.
    const database = identifier(request.database),
      probeName = `${request.user}_probe`,
      probe = identifier(probeName);
    const password = secret.toString('hex');
    if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('SQL_REJECTED');
    substage = 'CREATE_SCHEMA';
    await query(bootstrap, 'CREATE SCHEMA agent_test_harness');
    substage = 'REVOKE_SCHEMA_PUBLIC';
    await query(
      bootstrap,
      'REVOKE ALL ON SCHEMA agent_test_harness FROM PUBLIC',
    );
    substage = 'PREPARE_PROBE_ROLE';
    await query(
      bootstrap,
      "SELECT pg_catalog.set_config('vector.agent_probe_name',$1,true), pg_catalog.set_config('vector.agent_probe_password',$2,true)",
      [probeName, password],
    );
    substage = 'CREATE_PROBE_ROLE';
    await query(
      bootstrap,
      `DO $owned$ BEGIN
      EXECUTE pg_catalog.format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD %L',
      pg_catalog.current_setting('vector.agent_probe_name'),pg_catalog.current_setting('vector.agent_probe_password'));
      END $owned$`,
    );
    substage = 'REVOKE_DATABASE_PUBLIC';
    await query(bootstrap, `REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
    substage = 'REVOKE_PUBLIC_SCHEMA_CREATE';
    await query(bootstrap, 'REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    substage = 'GRANT_PROBE_CONNECT';
    await query(bootstrap, `GRANT CONNECT ON DATABASE ${database} TO ${probe}`);
    substage = 'GRANT_PROBE_SCHEMA_USAGE';
    await query(
      bootstrap,
      `GRANT USAGE ON SCHEMA agent_test_harness TO ${probe}`,
    );
    substage = 'CREATE_MARKER_TABLE';
    await query(
      bootstrap,
      'CREATE TABLE agent_test_harness.ownership_marker (singleton boolean PRIMARY KEY CHECK (singleton IS TRUE), binding jsonb NOT NULL)',
    );
    substage = 'REVOKE_MARKER_PUBLIC';
    await query(
      bootstrap,
      'REVOKE ALL ON TABLE agent_test_harness.ownership_marker FROM PUBLIC',
    );
    substage = 'GRANT_MARKER_SELECT';
    await query(
      bootstrap,
      `GRANT SELECT ON agent_test_harness.ownership_marker TO ${probe}`,
    );
    substage = 'ROLE_LOOKUP';
    const roleOid = oid.parse(
      z
        .strictObject({ oid })
        .parse(
          row(
            await query(
              bootstrap,
              'SELECT oid::text AS oid FROM pg_catalog.pg_roles WHERE rolname=$1',
              [probeName],
            ),
          ),
        ).oid,
    );
    const binding = markerSchema.parse({
      nonce: request.nonce,
      markerDigest: request.markerDigest,
      daemonId: request.daemonId,
      containerId: request.containerId,
      networkId: request.networkId,
      profileHash: request.profileHash,
      bootFingerprint: request.bootFingerprint,
      databaseOid: first.databaseOid,
      bootstrapRoleOid: first.roleOid,
      probeRoleOid: roleOid,
    });
    substage = 'MARKER_WRITE';
    await query(
      bootstrap,
      'INSERT INTO agent_test_harness.ownership_marker(singleton,binding) VALUES(true,$1::jsonb)',
      [JSON.stringify(binding)],
    );
    const verifyMarker = async (client: PgClient) => {
      const observed = markerSchema.parse(
        z
          .strictObject({ binding: z.unknown() })
          .parse(row(await query(client, readMarker))).binding,
      );
      if (
        Object.keys(binding).some(
          (key) =>
            observed[key as keyof typeof binding] !==
            binding[key as keyof typeof binding],
        )
      )
        throw new Error('SQL_REJECTED');
    };
    substage = 'MARKER_VERIFY';
    await verifyMarker(bootstrap);
    substage = 'PRE_COMMIT_TARGET';
    await bounded(request.revalidateDocker);
    substage = 'COMMIT';
    commitDispatched = true;
    await query(bootstrap, 'COMMIT');
    committed = true;
    transaction = false;
    substage = 'PROBE_CONNECT';
    const low = await connection(probeName, password);
    substage = 'PROBE_IDENTITY';
    const second = identity.parse(row(await query(low, identityQuery)));
    if (
      second.database !== first.database ||
      second.databaseOid !== first.databaseOid ||
      second.ownerOid !== first.ownerOid ||
      second.currentUser !== probeName ||
      second.sessionUser !== probeName ||
      second.roleOid !== roleOid ||
      second.superuser ||
      second.createDatabase ||
      second.createRole ||
      second.replication ||
      second.bypassRls ||
      second.canCreate ||
      second.canTemp
    )
      throw new Error('SQL_REJECTED');
    substage = 'PROBE_PRIVILEGES';
    z.strictObject({
      noSchemaCreate: z.literal(true),
      noMembership: z.literal(true),
      schemaUsage: z.literal(true),
      markerSelect: z.literal(true),
      noMarkerWrite: z.literal(true),
    }).parse(row(await query(low, privilegeQuery)));
    substage = 'PROBE_MARKER';
    await verifyMarker(low);
    substage = 'FINAL_REVALIDATION';
    await bounded(request.revalidateDocker);
    result = {
      ok: true,
      databaseOid: first.databaseOid,
      bootstrapRoleOid: first.roleOid,
      probeRoleOid: roleOid,
      observedAtMonotonicMs: lastTime,
    };
  } catch {
    if (commitDispatched && !committed)
      result = {
        ok: false,
        code: 'SQL_OUTCOME_UNKNOWN',
        substage,
        failureKind: 'OUTCOME_UNKNOWN',
      };
    else
      result = {
        ok: false,
        code: 'SQL_REJECTED',
        substage,
        failureKind: timedOut ? 'TIMEOUT' : 'REJECTED',
      };
    if (transaction && !commitDispatched && clients[0]) {
      try {
        await query(clients[0].client, 'ROLLBACK');
      } catch {
        /* Close/revoke, never retry DDL. */
      }
    }
  } finally {
    secret.fill(0);
    for (const entry of clients) {
      try {
        await entry.close();
        request.untrack(entry.close);
      } catch {
        result = {
          ok: false,
          code: 'SQL_CLOSE_FAILED',
          substage: 'CLOSE',
          failureKind: 'CLOSE_FAILED',
        };
      }
    }
  }
  if (result.ok) {
    try {
      check();
      if (lastTime - result.observedAtMonotonicMs > 1000)
        throw new Error('SQL_REJECTED');
    } catch {
      result = {
        ok: false,
        code: 'SQL_REJECTED',
        substage: 'FINAL_REVALIDATION',
        failureKind: 'REJECTED',
      };
    }
  }
  return Object.freeze(result);
}
