import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import type {
  OwnedSqlProbeRequest,
  SqlProbeResult,
} from './postgres-identity-probes';
import { verifyOwnedPostgresIdentity } from './postgres-identity-probes';
import { PROVISIONAL_POSTGRES_PROFILE } from './postgres-image-profile';

function fixture(
  change?: (row: Record<string, unknown>, kind: string) => void,
  fail?: string,
) {
  const calls: Array<{
    sql: string;
    values?: readonly unknown[];
    role: string;
  }> = [];
  const options: Record<string, unknown>[] = [];
  const ended: string[] = [];
  const secrets: Buffer[] = [];
  const closers = new Set<() => Promise<void>>();
  const database = `agent_${'a'.repeat(24)}`,
    user = `agent_${'b'.repeat(24)}`;
  let binding: unknown;
  let revoked = false,
    time = 0;
  const env: NodeJS.ProcessEnv = {};
  const request: OwnedSqlProbeRequest = {
    port: 55432,
    database,
    user,
    password: Buffer.alloc(32, 9),
    nonce: 'a'.repeat(64),
    markerDigest: 'c'.repeat(64),
    containerId: 'd'.repeat(64),
    networkId: 'e'.repeat(64),
    daemonId: 'owned-daemon',
    profileHash: 'f'.repeat(64),
    bootFingerprint: '1'.repeat(64),
    deadline: 120000,
    revalidateDocker: jest.fn(async () => {
      await Promise.resolve();
      if (fail === 'docker') throw new Error('raw-secret');
    }),
    track: (close) => closers.add(close),
    untrack: (close) => {
      closers.delete(close);
    },
  };
  class Client {
    constructor(readonly config: Record<string, unknown>) {
      options.push(config);
    }
    on = jest.fn();
    async connect() {
      await Promise.resolve();
      if (fail === 'connect') throw new Error('raw-secret');
    }
    async end() {
      await Promise.resolve();
      ended.push(String(this.config.user));
      if (fail === 'close') throw new Error('raw-secret');
    }
    async query(sql: string, values?: readonly unknown[]) {
      await Promise.resolve();
      const role = String(this.config.user);
      calls.push({ sql, values, role });
      if (sql === fail || (fail === 'insert' && sql.startsWith('INSERT')))
        throw new Error('raw-secret');
      let row: Record<string, unknown> | undefined,
        kind = '';
      const low = role.endsWith('_probe');
      if (sql.startsWith('SELECT current_database')) {
        kind = low ? 'probe' : 'identity';
        row = {
          database,
          currentUser: role,
          sessionUser: role,
          databaseOid: '16384',
          ownerOid: '16385',
          roleOid: low ? '16386' : '16385',
          version: '170011',
          encoding: 'UTF8',
          catalogEncoding: 'UTF8',
          timezone: 'UTC',
          serverPort: 5432,
          backendPid: 100,
          superuser: !low,
          createDatabase: !low,
          createRole: !low,
          replication: !low,
          bypassRls: !low,
          login: true,
          canConnect: true,
          canCreate: !low,
          canTemp: !low,
        };
      } else if (sql.includes('AS schemas')) {
        kind = 'baseline';
        row = {
          schemas: ['public'],
          extensions: [
            { name: 'plpgsql', version: '1.0', schema: 'pg_catalog' },
          ],
          noRelations: true,
          noFunctions: true,
          dataDirectory: PROVISIONAL_POSTGRES_PROFILE.image.pgdata,
        };
      } else if (sql.startsWith('SELECT oid::text')) {
        kind = 'role';
        row = { oid: '16386' };
      } else if (sql.startsWith('INSERT')) {
        binding = JSON.parse(String(values![0])) as unknown;
      } else if (sql.startsWith('SELECT binding')) {
        kind = 'marker';
        row = { binding: structuredClone(binding) };
      } else if (sql.includes('AS "noSchemaCreate"')) {
        kind = 'privilege';
        row = {
          noSchemaCreate: true,
          noMembership: true,
          schemaUsage: true,
          markerSelect: true,
          noMarkerWrite: true,
        };
      }
      if (row) change?.(row, kind);
      return { rows: row ? [row] : [] };
    }
  }
  const source = readFileSync(
    join(__dirname, 'postgres-identity-probes.ts'),
    'utf8',
  );
  const output: {
    verifyOwnedPostgresIdentity?: (input: unknown) => Promise<SqlProbeResult>;
  } = {};
  runInNewContext(
    transpileModule(source, {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        target: ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports: output,
      Buffer,
      setTimeout,
      clearTimeout,
      process: { env },
      require: (id: string) => {
        if (id === 'node:crypto')
          return {
            randomBytes: () => {
              const b = Buffer.alloc(32, 7);
              secrets.push(b);
              return b;
            },
          };
        if (id === 'node:perf_hooks')
          return { performance: { now: () => time } };
        if (id === 'zod')
          return jest.requireActual<typeof import('zod')>('zod');
        if (id === './postgres-image-profile')
          return { PROVISIONAL_POSTGRES_PROFILE };
        if (id === './docker-engine-adapter')
          return {
            isOwnedSqlProbeRequest: (input: unknown) =>
              input === request && !revoked,
          };
        if (id === 'pg') return { Client };
        throw new Error('Unexpected import');
      },
    },
  );
  return {
    run: () => output.verifyOwnedPostgresIdentity!(request),
    calls,
    options,
    ended,
    secrets,
    closers,
    request,
    env,
    revoke: () => {
      revoked = true;
    },
    expire: () => {
      time = 120000;
    },
  };
}

describe('B4 fixed SQL identity consumer offline', () => {
  it('rejects unowned caller targets without pg I/O', async () => {
    for (const input of [
      undefined,
      null,
      {},
      { verified: true },
      { port: 5432, password: 'secret' },
    ])
      expect(await verifyOwnedPostgresIdentity(input)).toEqual({
        ok: false,
        code: 'SQL_REJECTED',
        substage: 'ADMISSION',
        failureKind: 'REJECTED',
      });
  });
  it('validates bootstrap, atomic marker and isolated probe role, returning no authority', async () => {
    const f = fixture();
    expect(await f.run()).toEqual({
      ok: true,
      databaseOid: '16384',
      bootstrapRoleOid: '16385',
      probeRoleOid: '16386',
      observedAtMonotonicMs: 0,
    });
    expect(f.options).toHaveLength(2);
    expect(f.options[0]).toMatchObject({
      host: '127.0.0.1',
      port: 55432,
      database: f.request.database,
      user: f.request.user,
      password: f.request.password.toString('hex'),
      ssl: false,
      options: '-c timezone=UTC -c search_path=pg_catalog',
    });
    expect(f.options[1].password).not.toBe(f.options[0].password);
    expect(
      f.calls
        .filter((c) => c.sql === 'BEGIN' || c.sql === 'COMMIT')
        .map((c) => c.sql),
    ).toEqual(['BEGIN', 'COMMIT']);
    expect(
      f.calls.some((c) =>
        /CREATE ROLE.*NOSUPERUSER.*NOCREATEDB.*NOCREATEROLE.*NOREPLICATION.*NOBYPASSRLS.*NOINHERIT/.test(
          c.sql,
        ),
      ),
    ).toBe(true);
    expect(f.calls.some((c) => c.sql.includes('REVOKE ALL ON DATABASE'))).toBe(
      true,
    );
    expect(
      f.calls.some((c) =>
        c.sql.includes('CREATE TABLE agent_test_harness.ownership_marker'),
      ),
    ).toBe(true);
    expect(
      f.calls.some((c) =>
        /CREATE TABLE (?!agent_test_harness)|migrations|DROP /i.test(c.sql),
      ),
    ).toBe(false);
    expect(f.ended).toHaveLength(2);
    expect(f.closers.size).toBe(0);
    expect(f.secrets.every((b) => b.every((v) => v === 0))).toBe(true);
    expect(JSON.stringify(await f.run())).not.toContain('password');
  });
  it.each([
    ['database', 'agent_' + 'e'.repeat(24)],
    ['currentUser', 'agent_' + 'e'.repeat(24)],
    ['sessionUser', 'agent_' + 'e'.repeat(24)],
    ['ownerOid', '999'],
    ['roleOid', '999'],
    ['version', '170010'],
    ['encoding', 'LATIN1'],
    ['catalogEncoding', 'LATIN1'],
    ['timezone', 'Asia/Bangkok'],
    ['serverPort', 5433],
    ['backendPid', null],
    ['superuser', false],
    ['createDatabase', false],
    ['createRole', false],
    ['replication', false],
    ['bypassRls', false],
    ['login', false],
    ['canConnect', false],
    ['canCreate', false],
    ['canTemp', false],
    ['unknown', 'secret'],
  ])('rejects bootstrap %s before writes', async (field, value) => {
    const f = fixture((row, kind) => {
      if (kind === 'identity') row[String(field)] = value;
    });
    expect(await f.run()).toEqual({
      ok: false,
      code: 'SQL_REJECTED',
      substage: 'BOOTSTRAP_IDENTITY',
      failureKind: 'REJECTED',
    });
    expect(f.calls.some((c) => c.sql === 'BEGIN')).toBe(false);
    expect(f.ended).toHaveLength(1);
  });
  it.each([
    'schemas',
    'extensions',
    'noRelations',
    'noFunctions',
    'dataDirectory',
  ])('rejects dirty baseline %s before writes', async (field) => {
    const f = fixture((row, kind) => {
      if (kind === 'baseline') row[field] = null;
    });
    expect((await f.run()).ok).toBe(false);
    expect(f.calls.some((c) => c.sql === 'BEGIN')).toBe(false);
  });
  it.each([
    'superuser',
    'createDatabase',
    'createRole',
    'replication',
    'bypassRls',
    'canCreate',
    'canTemp',
  ])('rejects excessive probe privilege %s', async (field) => {
    const f = fixture((row, kind) => {
      if (kind === 'probe') row[field] = true;
    });
    expect((await f.run()).ok).toBe(false);
    expect(f.ended).toHaveLength(2);
  });
  it.each([
    'noSchemaCreate',
    'noMembership',
    'schemaUsage',
    'markerSelect',
    'noMarkerWrite',
  ])('rejects probe ACL %s', async (field) => {
    const f = fixture((row, kind) => {
      if (kind === 'privilege') row[field] = false;
    });
    expect((await f.run()).ok).toBe(false);
  });
  it.each([
    'nonce',
    'markerDigest',
    'daemonId',
    'containerId',
    'networkId',
    'profileHash',
    'bootFingerprint',
    'databaseOid',
    'bootstrapRoleOid',
    'probeRoleOid',
  ])('rejects marker binding %s and rolls back', async (field) => {
    const f = fixture((row, kind) => {
      if (kind === 'marker')
        (row.binding as Record<string, unknown>)[field] = null;
    });
    expect((await f.run()).ok).toBe(false);
    expect(f.calls.some((c) => c.sql === 'ROLLBACK')).toBe(true);
    expect(f.calls.some((c) => c.sql === 'COMMIT')).toBe(false);
  });
  it.each(['connect', 'docker', 'insert', 'COMMIT', 'close'])(
    'redacts %s failure and never retries commit',
    async (fail) => {
      const f = fixture(undefined, fail);
      const result = await f.run();
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('raw-secret');
      expect(
        f.calls.filter((c) => c.sql === 'COMMIT').length,
      ).toBeLessThanOrEqual(1);
      if (fail === 'COMMIT')
        expect(result).toEqual({
          ok: false,
          code: 'SQL_OUTCOME_UNKNOWN',
          substage: 'COMMIT',
          failureKind: 'OUTCOME_UNKNOWN',
        });
      if (fail === 'connect')
        expect(result).toMatchObject({
          substage: 'BOOTSTRAP_CONNECT',
          failureKind: 'REJECTED',
        });
      if (fail === 'insert')
        expect(result).toMatchObject({
          substage: 'MARKER_WRITE',
          failureKind: 'REJECTED',
        });
      if (fail === 'close')
        expect(result).toMatchObject({
          substage: 'CLOSE',
          failureKind: 'CLOSE_FAILED',
        });
      if (fail === 'insert')
        expect(f.calls.some((c) => c.sql === 'ROLLBACK')).toBe(true);
    },
  );
  it.each(['revoke', 'expire'])(
    'blocks %s before client admission',
    async (action) => {
      const f = fixture();
      if (action === 'revoke') f.revoke();
      else f.expire();
      expect((await f.run()).ok).toBe(false);
      expect(f.options).toHaveLength(0);
    },
  );
  it('imports without SQL, credentials or infrastructure initialization', () => {
    const source = readFileSync(
      join(__dirname, 'postgres-identity-probes.ts'),
      'utf8',
    );
    expect(source).not.toMatch(
      /AppModule|dotenv|connectionString|DataSource|Pool/,
    );
    const f = fixture();
    expect(f.options).toHaveLength(0);
    expect(f.calls).toHaveLength(0);
    expect(f.secrets).toHaveLength(0);
  });
  it.each([
    'PGHOST',
    'PGPASSWORD',
    'PGOPTIONS',
    'DATABASE_URL',
    'DB_HOST',
    'POSTGRES_PASSWORD',
  ])('rejects %s environment contamination without connecting', async (key) => {
    const f = fixture();
    f.env[key] = 'synthetic-secret';
    expect(await f.run()).toEqual({
      ok: false,
      code: 'SQL_REJECTED',
      substage: 'ADMISSION',
      failureKind: 'REJECTED',
    });
    expect(f.options).toHaveLength(0);
  });
  it.each(['database', 'roleOid', 'version', 'timezone'])(
    'rejects missing %s identity field',
    async (key) => {
      const f = fixture((row, kind) => {
        if (kind === 'identity') delete row[key];
      });
      expect((await f.run()).ok).toBe(false);
      expect(f.calls.some((c) => c.sql === 'BEGIN')).toBe(false);
    },
  );
  it('rejects unknown sensitive marker fields rather than stripping them', async () => {
    const f = fixture((row, kind) => {
      if (kind === 'marker')
        (row.binding as Record<string, unknown>).password = 'synthetic-secret';
    });
    expect((await f.run()).ok).toBe(false);
    expect(f.calls.some((c) => c.sql === 'ROLLBACK')).toBe(true);
  });
  it('rejects out-of-range PostgreSQL OID without numeric coercion', async () => {
    const f = fixture((row, kind) => {
      if (kind === 'identity') row.databaseOid = '4294967296';
    });
    expect((await f.run()).ok).toBe(false);
  });
});
