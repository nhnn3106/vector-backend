import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { EventEmitter } from 'node:events';
import type { RequestOptions } from 'node:http';
import { PROVISIONAL_POSTGRES_PROFILE as profile } from './postgres-image-profile';
import {
  createOwnedPostgresHarness,
  runOwnedPostgresSmoke,
  type SessionPhase,
} from './owned-postgres-harness';

jest.mock('node:crypto', () => ({
  ...jest.requireActual<typeof import('node:crypto')>('node:crypto'),
  randomBytes: jest.fn((size: number) => Buffer.alloc(size, 1)),
}));
type Result = {
  ok: boolean;
  phase: SessionPhase;
  code?: string;
  connectionAuthorized: false;
  migrationAuthorized: false;
};
type Core = {
  snapshot(): Promise<Result>;
  advance(phase: SessionPhase, proof?: unknown): Promise<Result>;
  close(): Promise<Result>;
  revoke(reason?: unknown): Promise<Result>;
  request(permission: unknown, payload?: unknown): Promise<Result>;
  testSession(): object;
};
function simulation() {
  const filename = join(__dirname, 'owned-postgres-harness.ts');
  const source =
    readFileSync(filename, 'utf8').replace(
      'class SessionCore {',
      'class SessionCore { testSession() { return this.#session; }',
    ) +
    '\nexports.Core = SessionCore; exports.attest = (core, phase, observedAt, identity, bootFingerprint = phase === "RESOURCE_CREATED" ? null : "c".repeat(64)) => { const receipt = {}; attestations.set(receipt, {session:core.testSession(), phase, observedAt, identity, bootFingerprint}); return receipt; };';
  const compiled = transpileModule(source, {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
    },
  }).outputText;
  const exports: object = {};
  // No infrastructure dependency is loaded. Require only pure contracts/boundary.
  const localRequire = createRequire(filename);
  runInNewContext(
    compiled,
    {
      exports,
      require: (id: string): unknown => {
        if (id === 'node:crypto')
          return { randomBytes: (size: number) => Buffer.alloc(size, 1) };
        const loaded: unknown = localRequire(id);
        return loaded;
      },
      Buffer,
      Object,
      WeakMap,
      Promise,
      Number,
      Error,
    },
    { timeout: 1000 },
  );
  return exports as {
    Core: new (clock: () => number) => Core;
    attest(
      core: Core,
      phase: SessionPhase,
      observedAt: number,
      identity: string,
      bootFingerprint?: string | null,
    ): object;
  };
}
function harness() {
  const result = createOwnedPostgresHarness();
  if (!result.ok) throw new Error('Harness creation failed');
  return result.value;
}

describe('B5 runner isolation offline', () => {
  it('rejects caller approval claims without stdin and returns no session, client or credential', async () => {
    expect(await runOwnedPostgresSmoke({ approved: true })).toEqual({
      ok: false,
      code: 'APPROVAL_DENIED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  });
  it('selects only the exact environment file and excludes it from normal Jest', () => {
    const config: unknown = JSON.parse(
      readFileSync(join(__dirname, 'jest-agent-harness.json'), 'utf8'),
    );
    expect(config).toMatchObject({
      rootDir: '../..',
      maxWorkers: 1,
      bail: true,
      collectCoverage: false,
      testMatch: [
        '<rootDir>/test/agent-postgres/owned-postgres-harness.environment-spec.ts',
      ],
    });
    const name = 'owned-postgres-harness.environment-spec.ts';
    expect(/.*\.spec\.ts$/.test(name)).toBe(false);
    const source = readFileSync(join(__dirname, name), 'utf8');
    expect(source).not.toMatch(
      /AppModule|dotenv|DataSource|DATABASE_URL|node:http|\bpg\b/,
    );
    expect(source.indexOf('expect(happy)')).toBeLessThan(
      source.indexOf('const failedProbe'),
    );
  });
});
describe('private owned session foundation offline', () => {
  beforeEach(() => jest.mocked(randomBytes).mockClear());
  afterEach(() => jest.restoreAllMocks());
  it('uses three independent 256-bit random buffers without exposing identity', async () => {
    const value = harness();
    expect(jest.mocked(randomBytes).mock.calls.map((call) => call[0])).toEqual([
      32, 32, 32,
    ]);
    const buffers = jest
      .mocked(randomBytes)
      .mock.results.map((result) => result.value as Buffer);
    expect(new Set(buffers).size).toBe(3);
    expect(await value.snapshot()).toEqual({
      ok: true,
      phase: 'NEW',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(JSON.stringify(value)).toBe('{}');
    expect(Object.isFrozen(value)).toBe(true);
    await value.close();
    expect(buffers.every((buffer) => buffer.every((byte) => byte === 0))).toBe(
      true,
    );
  });
  it.each([
    { sessionNonce: 'a'.repeat(64) },
    { password: 'secret' },
    { containerId: 'b'.repeat(64) },
    { inspection: {} },
    { DATABASE_URL: 'postgres://secret' },
    { verified: true },
    null,
    {},
    'value',
  ])('rejects caller session configuration %s', (input) => {
    expect(createOwnedPostgresHarness(input)).toMatchObject({
      ok: false,
      code: 'INVALID_REQUEST',
    });
    expect(randomBytes).not.toHaveBeenCalled();
  });
  it('exports no attestation, transition, constructor or generic SQL entry point', () => {
    expect(
      Object.keys(
        jest.requireActual<typeof import('./owned-postgres-harness')>(
          './owned-postgres-harness',
        ),
      ),
    ).toEqual(['createOwnedPostgresHarness', 'runOwnedPostgresSmoke']);
    expect(Object.keys(harness()).sort()).toEqual(
      [
        'snapshot',
        'createStopped',
        'verifyExternal',
        'verifyDatabase',
        'requestConnect',
        'requestMigration',
        'validateCapability',
        'revoke',
        'close',
      ].sort(),
    );
  });
  it.each([
    { verified: true },
    { sqlProof: true },
    { creationRecord: {} },
    { phase: 'DB_VERIFIED' },
    { connectionAuthorized: true },
  ])('rejects forged admission proof %s', async (proof) => {
    const value = harness();
    expect(await value.requestConnect(proof)).toMatchObject({
      code: 'INVALID_REQUEST',
      connectionAuthorized: false,
    });
    expect((await value.snapshot()).phase).toBe('NEW');
  });
  it('never grants CONNECT or MIGRATE with missing SQL proof', async () => {
    const value = harness();
    expect(await value.requestConnect()).toMatchObject({
      code: 'SQL_PROOF_UNAVAILABLE',
    });
    expect(await value.requestMigration()).toMatchObject({
      code: 'MIGRATION_DISABLED',
    });
    expect(await value.validateCapability({ verified: true })).toMatchObject({
      code: 'UNRECOGNIZED_HANDLE',
    });
  });
  it('allows strict simulated gate sequence without producing connection authority', async () => {
    const sim = simulation();
    const core = new sim.Core(() => 0);
    for (const phase of [
      'RESOURCE_CREATED',
      'EXTERNAL_VERIFIED',
      'CONNECTABLE',
      'DB_VERIFIED',
    ] as const)
      expect(
        await core.advance(phase, sim.attest(core, phase, 0, 'a'.repeat(64))),
      ).toMatchObject({ ok: true, phase, connectionAuthorized: false });
    expect(await core.request('CONNECT')).toMatchObject({
      code: 'SQL_PROOF_UNAVAILABLE',
    });
    expect(await core.close()).toMatchObject({ phase: 'CLOSED' });
  });
  it.each([
    'NEW',
    'EXTERNAL_VERIFIED',
    'CONNECTABLE',
    'DB_VERIFIED',
    'CLOSED',
    'UNKNOWN',
  ] as const)('fails closed for illegal simulated NEW -> %s', async (phase) => {
    const sim = simulation();
    const core = new sim.Core(() => 0);
    expect(await core.advance(phase as SessionPhase, {})).toMatchObject({
      ok: false,
      phase: 'REVOKED',
      code: 'ILLEGAL_TRANSITION',
    });
  });
  it.each([
    null,
    {},
    { verified: true },
    { session: {}, phase: 'RESOURCE_CREATED' },
    { identity: 'a'.repeat(64) },
  ])('rejects forged internal receipt %s', async (proof) => {
    const sim = simulation();
    const core = new sim.Core(() => 0);
    expect(await core.advance('RESOURCE_CREATED', proof)).toMatchObject({
      code: 'UNTRUSTED_PROOF',
      phase: 'REVOKED',
    });
  });
  it('rejects receipts from another session or module', async () => {
    const sim = simulation();
    const core = new sim.Core(() => 0),
      foreign = new sim.Core(() => 0);
    expect(
      await core.advance(
        'RESOURCE_CREATED',
        sim.attest(foreign, 'RESOURCE_CREATED', 0, 'a'.repeat(64)),
      ),
    ).toMatchObject({ code: 'UNTRUSTED_PROOF' });
    const other = simulation();
    const target = new sim.Core(() => 0);
    expect(
      await target.advance(
        'RESOURCE_CREATED',
        other.attest(target, 'RESOURCE_CREATED', 0, 'a'.repeat(64)),
      ),
    ).toMatchObject({ code: 'UNTRUSTED_PROOF' });
  });
  it.each([-1001, 1, NaN, Infinity])(
    'rejects stale/future observation %s',
    async (time) => {
      const sim = simulation();
      const core = new sim.Core(() => 0);
      expect(
        await core.advance(
          'RESOURCE_CREATED',
          sim.attest(core, 'RESOURCE_CREATED', time, 'a'.repeat(64)),
        ),
      ).toMatchObject({ code: 'STALE_OBSERVATION' });
    },
  );
  it('detects boot/marker/ownership fingerprint change and never resumes revoked state', async () => {
    const sim = simulation();
    const core = new sim.Core(() => 0);
    await core.advance(
      'RESOURCE_CREATED',
      sim.attest(core, 'RESOURCE_CREATED', 0, 'a'.repeat(64)),
    );
    expect(
      await core.advance(
        'EXTERNAL_VERIFIED',
        sim.attest(core, 'EXTERNAL_VERIFIED', 0, 'b'.repeat(64)),
      ),
    ).toMatchObject({ code: 'IDENTITY_MISMATCH', phase: 'REVOKED' });
    expect(
      await core.advance(
        'EXTERNAL_VERIFIED',
        sim.attest(core, 'EXTERNAL_VERIFIED', 0, 'a'.repeat(64)),
      ),
    ).toMatchObject({ code: 'REVOKED' });
    const boot = new sim.Core(() => 0);
    await boot.advance(
      'RESOURCE_CREATED',
      sim.attest(boot, 'RESOURCE_CREATED', 0, 'a'.repeat(64)),
    );
    await boot.advance(
      'EXTERNAL_VERIFIED',
      sim.attest(boot, 'EXTERNAL_VERIFIED', 0, 'a'.repeat(64), 'c'.repeat(64)),
    );
    expect(
      await boot.advance(
        'CONNECTABLE',
        sim.attest(boot, 'CONNECTABLE', 0, 'a'.repeat(64), 'd'.repeat(64)),
      ),
    ).toMatchObject({ code: 'IDENTITY_MISMATCH', phase: 'REVOKED' });
  });
  it('does not reset session deadline on progress or retries', async () => {
    const sim = simulation();
    let now = 0;
    const core = new sim.Core(() => now);
    now = 119999;
    await core.advance(
      'RESOURCE_CREATED',
      sim.attest(core, 'RESOURCE_CREATED', now, 'a'.repeat(64)),
    );
    now = 120000;
    expect(await core.snapshot()).toMatchObject({
      code: 'EXPIRED',
      phase: 'REVOKED',
    });
    now = 120001;
    expect(await core.request('CONNECT')).toMatchObject({ code: 'REVOKED' });
  });
  it.each([NaN, Infinity, -1])(
    'revokes invalid monotonic time %s',
    async (time) => {
      const sim = simulation();
      let now = 0;
      const core = new sim.Core(() => now);
      now = time;
      expect(await core.snapshot()).toMatchObject({ code: 'CLOCK_INVALID' });
    },
  );
  it('revoke and close are idempotent terminal barriers', async () => {
    const value = harness();
    const issuance = value.requestConnect();
    const close = value.close();
    expect(await issuance).toMatchObject({ code: 'REVOKED' });
    expect(await close).toMatchObject({ phase: 'CLOSED' });
    expect(await value.close()).toMatchObject({ phase: 'CLOSED' });
    const revoked = harness();
    await Promise.all([revoked.revoke(), revoked.revoke()]);
    expect(await revoked.close()).toMatchObject({ phase: 'REVOKED' });
  });
  it('unknown operation outcome revokes without automatic retry/adoption', async () => {
    const value = harness();
    expect(await value.revoke('OUTCOME_UNKNOWN')).toMatchObject({
      phase: 'REVOKED',
      code: 'OUTCOME_UNKNOWN',
    });
    expect(await value.requestConnect()).toMatchObject({ code: 'REVOKED' });
    expect(randomBytes).toHaveBeenCalledTimes(3);
  });
  it('redacts entropy provider failure', () => {
    jest.mocked(randomBytes).mockImplementationOnce(() => {
      throw new Error('password=secret');
    });
    expect(createOwnedPostgresHarness()).toEqual({
      ok: false,
      code: 'INTERNAL_FAILURE',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  });
  it('expiry also applies to public session using trusted monotonic clock', async () => {
    const clock = jest.spyOn(performance, 'now');
    clock.mockReturnValue(0);
    const value = harness();
    clock.mockReturnValue(120000);
    expect(await value.snapshot()).toMatchObject({
      phase: 'REVOKED',
      code: 'EXPIRED',
    });
  });
  it('imports without entropy, environment access or infrastructure modules', () => {
    const original = process.env;
    const forbidden = [
      'node:http',
      'pg',
      'typeorm',
      'dotenv',
      'node:child_process',
    ];
    const calls = jest.fn(() => {
      throw new Error('Infrastructure forbidden');
    });
    try {
      process.env = new Proxy(original, {
        get(target, key) {
          if (typeof key !== 'string') return undefined;
          if (
            /^(DB_|PG|POSTGRES|DOCKER|OPENROUTER|DATABASE_URL)|SECRET|PASSWORD/.test(
              key,
            )
          )
            throw new Error('Environment forbidden');
          return target[key];
        },
      });
      for (const id of forbidden) jest.doMock(id, calls);
      jest.isolateModules(() => {
        jest.requireActual<typeof import('./owned-postgres-harness')>(
          './owned-postgres-harness',
        );
        jest.requireActual<typeof import('./target-capability')>(
          './target-capability',
        );
      });
      expect(calls).not.toHaveBeenCalled();
      expect(randomBytes).not.toHaveBeenCalled();
    } finally {
      process.env = original;
      for (const id of forbidden) jest.dontMock(id);
    }
  });
  it('zeroes partial entropy allocation after provider failure', () => {
    const first = Buffer.alloc(32, 9);
    jest
      .mocked(randomBytes)
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => {
        throw new Error('raw-secret');
      });
    expect(createOwnedPostgresHarness()).toMatchObject({
      ok: false,
      code: 'INTERNAL_FAILURE',
    });
    expect(first.every((byte) => byte === 0)).toBe(true);
  });
  it('redacts monotonic clock exception and revokes session', async () => {
    const sim = simulation();
    let fail = false;
    const core = new sim.Core(() => {
      if (fail) throw new Error('raw-clock-secret');
      return 0;
    });
    fail = true;
    expect(await core.snapshot()).toMatchObject({
      phase: 'REVOKED',
      code: 'CLOCK_INVALID',
    });
    expect(await core.snapshot()).toMatchObject({ code: 'REVOKED' });
  });
  it('close barrier blocks queued external gate promotion', async () => {
    const sim = simulation();
    const core = new sim.Core(() => 0);
    const promotion = core.advance(
      'RESOURCE_CREATED',
      sim.attest(core, 'RESOURCE_CREATED', 0, 'a'.repeat(64)),
    );
    const closing = core.close();
    expect(await promotion).toMatchObject({ phase: 'REVOKED' });
    expect(await closing).toMatchObject({ phase: 'REVOKED' });
  });
  it('does not skip SQL gate from resource-created', async () => {
    const sim = simulation();
    const core = new sim.Core(() => 0);
    await core.advance(
      'RESOURCE_CREATED',
      sim.attest(core, 'RESOURCE_CREATED', 0, 'a'.repeat(64)),
    );
    expect(
      await core.advance(
        'DB_VERIFIED',
        sim.attest(core, 'DB_VERIFIED', 0, 'a'.repeat(64)),
      ),
    ).toMatchObject({ code: 'ILLEGAL_TRANSITION', phase: 'REVOKED' });
  });
  it('accepts observation freshness boundary but rejects reused receipt', async () => {
    const sim = simulation();
    const core = new sim.Core(() => 1000);
    const proof = sim.attest(core, 'RESOURCE_CREATED', 0, 'a'.repeat(64));
    expect(await core.advance('RESOURCE_CREATED', proof)).toMatchObject({
      ok: true,
    });
    expect(await core.advance('EXTERNAL_VERIFIED', proof)).toMatchObject({
      code: 'UNTRUSTED_PROOF',
    });
  });
  it('revoke reasons never stringify caller payload or reveal secrets', async () => {
    const reason = {
      toString: () => {
        throw new Error('Do not stringify');
      },
      secret: 'raw-secret',
    };
    expect(await harness().revoke(reason)).toEqual({
      ok: false,
      phase: 'REVOKED',
      code: 'REVOKED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  });
});

describe('owned CREATE to SessionCore, all transport mocked', () => {
  function composition(
    onRequest?: (options: RequestOptions) => void,
    mutate?: (raw: unknown, options: RequestOptions) => unknown,
    cleanup = false,
    reply?: (options: RequestOptions) => {
      status?: number;
      encoding?: string;
      length?: string;
      complete?: boolean;
      event?: 'aborted' | 'error' | 'close';
      stall?: boolean;
      apply?: boolean;
      body?: Buffer;
    },
    observationSeed = 0,
    sqlMode = 'none',
    sqlHook?: (stage: string) => Promise<void> | void,
  ) {
    const sqlEvents: string[] = [];
    let sqlMarker: unknown;
    class SqlClient {
      constructor(readonly options: Record<string, unknown>) {
        sqlEvents.push('construct');
      }
      on = jest.fn();
      async connect() {
        sqlEvents.push('connect');
        await sqlHook?.('connect');
      }
      async end() {
        await Promise.resolve();
        sqlEvents.push('end');
      }
      async query(text: string, values?: readonly unknown[]) {
        sqlEvents.push(text);
        await sqlHook?.(text);
        const user = String(this.options.user),
          low = user.endsWith('_probe');
        let row: unknown;
        if (text.startsWith('SELECT current_database'))
          row = {
            database: this.options.database,
            currentUser: user,
            sessionUser: user,
            databaseOid: '16384',
            ownerOid: '16385',
            roleOid: low ? '16386' : '16385',
            version: sqlMode === 'version' ? '170010' : '170011',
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
        else if (text.includes('AS schemas'))
          row = {
            schemas: ['public'],
            extensions: [
              { name: 'plpgsql', version: '1.0', schema: 'pg_catalog' },
            ],
            noRelations: true,
            noFunctions: true,
            dataDirectory: profile.image.pgdata,
          };
        else if (text.startsWith('SELECT oid::text')) row = { oid: '16386' };
        else if (text.startsWith('INSERT'))
          sqlMarker = JSON.parse(String(values![0])) as unknown;
        else if (text.startsWith('SELECT binding'))
          row = { binding: sqlMarker };
        else if (text.includes('AS "noSchemaCreate"'))
          row = {
            noSchemaCreate: true,
            noMembership: true,
            schemaUsage: true,
            markerSelect: sqlMode !== 'privilege',
            noMarkerWrite: true,
          };
        if (text === 'COMMIT' && sqlMode === 'unknown')
          throw new Error('raw-secret');
        return { rows: row ? [row] : [] };
      }
    }
    const modules = new Map<string, object>();
    const calls: RequestOptions[] = [];
    let entropy = 0;
    let networkLabels: object = {};
    let config: Record<string, unknown> = {};
    let hostConfig: object = {};
    let running = false;
    let everStarted = false;
    let containerExists = false;
    let networkExists = false;
    let archive: Buffer | undefined;
    const containerId = 'b'.repeat(64);
    const networkId = 'd'.repeat(64);
    const imageEnvironment = [
      'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/17/bin',
      'GOSU_VERSION=1.19',
      'LANG=en_US.utf8',
      'PG_MAJOR=17',
      'PG_VERSION=17.11-1.pgdg12+2',
      'PGDATA=/var/lib/postgresql/data',
    ];
    const crypto =
      jest.requireActual<typeof import('node:crypto')>('node:crypto');
    function request(
      options: RequestOptions,
      callback: (response: object) => void,
    ) {
      calls.push(options);
      const req = Object.assign(new EventEmitter(), {
        destroy: jest.fn(),
        end: (body?: Buffer) => {
          const policy = reply?.(options) ?? {};
          let status = 200;
          let raw: unknown;
          if (options.path === '/version')
            raw = {
              Version: '28.0.0',
              ApiVersion: '1.48',
              MinAPIVersion: '1.24',
              Os: 'linux',
              Arch: 'amd64',
            };
          else if (options.path === '/v1.48/info')
            raw = {
              ID: 'owned-daemon',
              OSType: 'linux',
              Architecture: 'x86_64',
              ServerVersion: '28.0.0',
              Swarm: { LocalNodeState: 'inactive' },
            };
          else if (options.path?.startsWith('/v1.48/images/'))
            raw = {
              Id: profile.image.platformManifestDigest,
              RepoDigests: [profile.image.pullReference],
              Os: 'linux',
              Architecture: 'amd64',
              Config: {
                User: '',
                Env: imageEnvironment,
                Entrypoint: ['docker-entrypoint.sh'],
                Cmd: ['postgres'],
                WorkingDir: '',
                Volumes: { [profile.image.pgdata]: {} },
                ExposedPorts: { '5432/tcp': {} },
                StopSignal: 'SIGINT',
                Labels: null,
              },
            };
          else if (options.path === '/v1.48/networks/create') {
            const value = JSON.parse(body!.toString('utf8')) as {
              Labels: object;
            };
            networkLabels = value.Labels;
            networkExists = true;
            raw = { Id: networkId, Warning: '' };
          } else if (
            options.path === `/v1.48/networks/${networkId}` &&
            options.method === 'DELETE'
          ) {
            if (policy.apply !== false) networkExists = false;
            status = 204;
            raw = null;
          } else if (
            options.path === `/v1.48/networks/${networkId}` &&
            !networkExists
          ) {
            status = 404;
            raw = { message: 'No such network' };
          } else if (options.path === `/v1.48/networks/${networkId}`)
            raw = {
              Id: networkId,
              Driver: 'bridge',
              Scope: 'local',
              Internal: false,
              Labels: networkLabels,
              Attachable: false,
              Ingress: false,
              ConfigOnly: false,
              EnableIPv6: false,
              Options: {},
              Containers:
                containerExists && (running || cleanup)
                  ? {
                      [containerId]: {
                        EndpointID: 'f'.repeat(64),
                        Name: 'owned',
                      },
                    }
                  : {},
              IPAM: {
                Driver: 'default',
                Options: {},
                Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.28.0.1' }],
              },
            };
          else if (options.path === '/v1.48/containers/create') {
            const value = JSON.parse(body!.toString('utf8')) as {
              Labels: object;
              Env: string[];
              Image: string;
              HostConfig: object;
            };
            const env = new Map(
              imageEnvironment.map((entry) => {
                const index = entry.indexOf('=');
                return [entry.slice(0, index), entry.slice(index + 1)];
              }),
            );
            for (const entry of value.Env) {
              const index = entry.indexOf('=');
              env.set(entry.slice(0, index), entry.slice(index + 1));
            }
            config = {
              User: '',
              Env: [...env].map(([name, value]) => `${name}=${value}`),
              Entrypoint: ['docker-entrypoint.sh'],
              Cmd: ['postgres'],
              WorkingDir: '',
              Volumes: { [profile.image.pgdata]: {} },
              ExposedPorts: { '5432/tcp': {} },
              StopSignal: 'SIGINT',
              Labels: value.Labels,
              Image: value.Image,
              Hostname: containerId.slice(0, 12),
              AttachStdout: true,
              AttachStderr: true,
            };
            hostConfig = value.HostConfig;
            containerExists = true;
            raw = { Id: containerId, Warnings: [] };
          } else if (
            options.path === `/v1.48/containers/${containerId}/json` &&
            !containerExists
          ) {
            status = 404;
            raw = { message: 'No such container' };
          } else if (options.path === `/v1.48/containers/${containerId}/json`)
            raw = {
              Id: containerId,
              Image: profile.image.platformManifestDigest,
              Created: '2026-10-11T00:00:00.000Z',
              RestartCount: 0,
              Path: 'docker-entrypoint.sh',
              Args: ['postgres'],
              State: {
                Status: running
                  ? 'running'
                  : everStarted
                    ? 'exited'
                    : 'created',
                Running: running,
                Paused: false,
                Restarting: false,
                OOMKilled: false,
                Dead: false,
                Pid: running ? 100 : 0,
                ExitCode: 0,
                Error: '',
                StartedAt: everStarted
                  ? '2026-10-11T00:00:01.000Z'
                  : '0001-01-01T00:00:00Z',
                FinishedAt:
                  everStarted && !running
                    ? '2026-10-11T00:00:02.000Z'
                    : '0001-01-01T00:00:00Z',
              },
              Config: config,
              HostConfig: hostConfig,
              Mounts: everStarted
                ? [
                    {
                      Type: 'tmpfs',
                      Source: '',
                      Destination: profile.image.pgdata,
                      Mode: '',
                      RW: true,
                      Propagation: '',
                    },
                  ]
                : [],
              NetworkSettings: {
                Ports: {
                  '5432/tcp': running
                    ? [{ HostIp: '127.0.0.1', HostPort: '25432' }]
                    : null,
                },
                Networks: {
                  owned: { NetworkID: networkId },
                },
              },
            };
          else if (options.path === `/v1.48/containers/${containerId}/start`) {
            running = true;
            everStarted = true;
            raw = null;
          } else if (
            options.path === `/v1.48/containers/${containerId}/stop?t=10`
          ) {
            if (policy.apply !== false) running = false;
            status = 204;
            raw = null;
          } else if (
            options.path ===
            `/v1.48/containers/${containerId}?force=false&v=false`
          ) {
            if (policy.apply !== false) containerExists = false;
            status = 204;
            raw = null;
          } else if (
            options.method === 'PUT' &&
            options.path?.includes('/archive?')
          ) {
            if (policy.apply !== false) archive = body;
            raw = null;
          } else if (
            options.method === 'GET' &&
            options.path?.includes('/archive?')
          )
            raw = archive;
          else throw new Error('Unexpected mocked route');
          onRequest?.(options);
          if (
            options.method === 'DELETE' ||
            options.path?.endsWith('/stop?t=10')
          )
            sqlEvents.push('docker-cleanup');
          const response = Object.assign(new EventEmitter(), {
            statusCode:
              policy.status ??
              (options.path?.endsWith('/start')
                ? 204
                : options.path?.endsWith('/create')
                  ? 201
                  : status),
            headers: {
              'content-type': options.path?.includes('/archive?')
                ? 'application/x-tar'
                : 'application/json',
              ...(policy.encoding
                ? { 'content-encoding': policy.encoding }
                : {}),
              ...(policy.length ? { 'content-length': policy.length } : {}),
            },
            complete: policy.complete ?? true,
            destroy: jest.fn(),
          });
          callback(response);
          if (policy.stall) return;
          const output = mutate ? mutate(raw, options) : raw;
          if (policy.event) {
            response.emit(
              policy.event,
              policy.event === 'error'
                ? new Error('synthetic-secret')
                : undefined,
            );
            return;
          }
          response.emit(
            'data',
            policy.body ??
              (output === null
                ? Buffer.alloc(0)
                : Buffer.isBuffer(output)
                  ? output
                  : Buffer.from(JSON.stringify(output))),
          );
          response.emit('end');
        },
      });
      return req;
    }
    function load(name: string): object {
      const prior = modules.get(name);
      if (prior) return prior;
      const destination: object = {};
      modules.set(name, destination);
      let source = readFileSync(join(__dirname, `${name}.ts`), 'utf8').replace(
        'const disposableSetupAuthorized = false;',
        'const disposableSetupAuthorized = true;',
      );
      if (cleanup)
        source = source.replace(
          'const cleanupExecutionAuthorized = false;',
          'const cleanupExecutionAuthorized = true;',
        );
      if (observationSeed)
        source = source.replace(
          'return await this.teardown();',
          `{ for(let index=0; index<${observationSeed}; index++) await this.read('VERSION'); return await this.teardown(); }`,
        );
      if (name === 'docker-engine-adapter')
        source = source.replace(
          'const port: OwnedDockerCreationPort = Object.freeze({',
          'exports.ledgerForTest = () => [...cleanupLedger]; exports.retainedForTest = () => material; exports.portForTest = () => port; const port: OwnedDockerCreationPort = Object.freeze({',
        );
      runInNewContext(
        transpileModule(source, {
          compilerOptions: {
            module: ModuleKind.CommonJS,
            target: ScriptTarget.ES2022,
          },
        }).outputText,
        {
          exports: destination,
          process,
          Buffer,
          setTimeout,
          clearTimeout,
          require: (id: string): unknown => {
            if (id === 'pg') {
              if (sqlMode === 'none')
                throw new Error('Unexpected PostgreSQL access');
              return { Client: SqlClient };
            }
            if (id === 'node:http') return { request };
            if (id === 'node:crypto')
              return {
                createHash: crypto.createHash,
                randomBytes: (size: number) => Buffer.alloc(size, ++entropy),
              };
            if (
              id === './docker-engine-adapter' ||
              id === './docker-engine-mutations' ||
              id === './postgres-identity-probes'
            )
              return load(id.slice(2));
            return jest.requireActual(id);
          },
        },
      );
      return destination;
    }
    const module = load(
      'owned-postgres-harness',
    ) as typeof import('./owned-postgres-harness');
    const created = module.createOwnedPostgresHarness();
    if (!created.ok) throw new Error('Synthetic harness unavailable');
    return {
      value: created.value,
      calls,
      sqlEvents,
      retained: () =>
        (
          modules.get('docker-engine-adapter') as
            | {
                retainedForTest():
                  | { nonce: Buffer; marker: Buffer; password: Buffer }
                  | undefined;
              }
            | undefined
        )?.retainedForTest(),
      entropyCount: () => entropy,
      ledger: () =>
        (
          modules.get('docker-engine-adapter') as {
            ledgerForTest(): readonly {
              version: number;
              marker: string;
              startDispatched: boolean;
              container: {
                stage: string;
                createdAt?: string;
                actualHostPort?: number;
                boot?: object;
              } | null;
              intent: {
                environment: readonly { name: string; valueDigest: string }[];
                markerDigest: string;
              };
            }[];
          }
        ).ledgerForTest(),
      port: () =>
        (
          modules.get('docker-engine-adapter') as {
            portForTest(): import('./docker-engine-adapter').OwnedDockerCreationPort;
          }
        ).portForTest(),
    };
  }
  afterEach(() => jest.restoreAllMocks());
  // T2 enables only isolated VM gates. All fixed HTTP requests remain mocked.
  it('B4 composed SQL proof keeps EXTERNAL_VERIFIED, denies capabilities and closes before cleanup', async () => {
    const f = composition(undefined, undefined, true, undefined, 0, 'valid');
    expect((await f.value.createStopped()).ok).toBe(true);
    expect((await f.value.verifyExternal()).ok).toBe(true);
    const canonical = f.retained()!.password;
    expect(await f.value.verifyDatabase()).toMatchObject({
      ok: true,
      phase: 'EXTERNAL_VERIFIED',
      sqlVerification: 'SQL_VERIFIED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(await f.value.requestConnect()).toMatchObject({
      code: 'SQL_PROOF_UNAVAILABLE',
    });
    expect(await f.value.requestMigration()).toMatchObject({
      code: 'MIGRATION_DISABLED',
    });
    const before = f.sqlEvents.length;
    await f.value.verifyDatabase();
    expect(f.sqlEvents).toHaveLength(before);
    expect(await f.value.close()).toMatchObject({
      phase: 'REVOKED',
      cleanup: { status: 'COMPLETE' },
    });
    const firstDelete = f.sqlEvents.indexOf('docker-cleanup');
    expect(f.sqlEvents.lastIndexOf('end')).toBeLessThan(firstDelete);
    expect(canonical.every((v) => v === 0)).toBe(true);
  });
  it.each(['version', 'privilege', 'unknown'])(
    'B4 %s SQL failure revokes without DDL retry',
    async (mode) => {
      const f = composition(undefined, undefined, true, undefined, 0, mode);
      await f.value.createStopped();
      await f.value.verifyExternal();
      expect(await f.value.verifyDatabase()).toMatchObject({
        ok: false,
        phase: 'REVOKED',
        code: mode === 'unknown' ? 'OUTCOME_UNKNOWN' : 'IDENTITY_MISMATCH',
      });
      expect(
        f.sqlEvents.filter((v) => v === 'COMMIT').length,
      ).toBeLessThanOrEqual(1);
      expect(await f.value.close()).toMatchObject({
        phase: 'REVOKED',
        cleanup: { status: 'COMPLETE' },
      });
    },
  );
  it.each(['connect', 'BEGIN', 'COMMIT'])(
    'B4 close during %s blocks late proof and closes clients before cleanup',
    async (stage) => {
      let release = () => {};
      let arrived = () => {};
      const entered = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const pause = new Promise<void>((resolve) => {
        release = resolve;
      });
      const f = composition(
        undefined,
        undefined,
        true,
        undefined,
        0,
        'valid',
        async (current) => {
          if (current === stage) {
            arrived();
            await pause;
          }
        },
      );
      await f.value.createStopped();
      await f.value.verifyExternal();
      const sql = f.value.verifyDatabase();
      await entered;
      const close = f.value.close();
      release();
      expect(await sql).toMatchObject({ ok: false, phase: 'REVOKED' });
      expect(await close).toMatchObject({
        phase: 'REVOKED',
        cleanup: { status: 'COMPLETE' },
      });
      expect(f.sqlEvents.lastIndexOf('end')).toBeLessThan(
        f.sqlEvents.indexOf('docker-cleanup'),
      );
      expect(await f.value.snapshot()).not.toHaveProperty('sqlVerification');
    },
  );
  it('B4 requires actual external acquisition, not public SQL claims', async () => {
    const f = composition(undefined, undefined, true, undefined, 0, 'valid');
    expect(await f.value.verifyDatabase()).toMatchObject({
      code: 'ILLEGAL_TRANSITION',
    });
    expect(await f.value.verifyDatabase({ verified: true })).toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(f.sqlEvents).toEqual([]);
  });
  it('B4 SQL receipts reject clone and replay on their exact owner', async () => {
    const f = composition(undefined, undefined, true, undefined, 0, 'valid');
    await f.value.createStopped();
    await f.value.verifyExternal();
    const issued = await f.port().verifySqlIdentity();
    if (!issued.ok || !('receipt' in issued))
      throw new Error('Missing mock SQL proof');
    expect(f.port().consumeSqlReceipt({ ...issued.receipt })).toMatchObject({
      ok: false,
    });
    expect(f.port().consumeSqlReceipt(issued.receipt)).toMatchObject({
      ok: true,
    });
    expect(f.port().consumeSqlReceipt(issued.receipt)).toMatchObject({
      ok: false,
    });
    await f.value.close();
  });
  it('B4 SQL receipt rejects cross-session use and revocation', async () => {
    const first = composition(
      undefined,
      undefined,
      true,
      undefined,
      0,
      'valid',
    );
    const second = composition(
      undefined,
      undefined,
      true,
      undefined,
      0,
      'valid',
    );
    await first.value.createStopped();
    await first.value.verifyExternal();
    await second.value.createStopped();
    await second.value.verifyExternal();
    const issued = await first.port().verifySqlIdentity();
    if (!issued.ok || !('receipt' in issued))
      throw new Error('Missing mock proof');
    expect(second.port().consumeSqlReceipt(issued.receipt)).toMatchObject({
      ok: false,
    });
    await first.value.revoke();
    expect(first.port().consumeSqlReceipt(issued.receipt)).toMatchObject({
      ok: false,
    });
    await first.value.close();
    await second.value.close();
  });
  it('B4 cached success cannot survive the original session deadline', async () => {
    const clock = jest.spyOn(performance, 'now');
    clock.mockReturnValue(0);
    const f = composition(undefined, undefined, true, undefined, 0, 'valid');
    await f.value.createStopped();
    await f.value.verifyExternal();
    expect((await f.value.verifyDatabase()).ok).toBe(true);
    clock.mockReturnValue(120000);
    expect(await f.value.verifyDatabase()).toMatchObject({
      ok: false,
      phase: 'REVOKED',
      code: 'EXPIRED',
    });
    expect(await f.value.snapshot()).not.toHaveProperty('sqlVerification');
    await f.value.close();
  });
  it('B4 rechecks Docker immediately before SQL connection and rejects boot replacement', async () => {
    let sqlStage = false;
    const f = composition(
      undefined,
      (raw, options) => {
        if (
          sqlStage &&
          options.path?.endsWith('/json') &&
          typeof raw === 'object' &&
          raw !== null &&
          'State' in raw
        ) {
          const copy = structuredClone(raw) as { State: { Pid: number } };
          copy.State.Pid++;
          return copy;
        }
        return raw;
      },
      true,
      undefined,
      0,
      'valid',
    );
    await f.value.createStopped();
    await f.value.verifyExternal();
    sqlStage = true;
    expect(await f.value.verifyDatabase()).toMatchObject({
      ok: false,
      phase: 'REVOKED',
    });
    expect(f.sqlEvents).toEqual([]);
  });
  async function t2Fixture(
    phase: 'RUNNING' | 'CREATED' | 'NETWORK_ONLY' = 'RUNNING',
    mutate?: (
      raw: unknown,
      options: RequestOptions,
      cleaning: boolean,
    ) => unknown,
    reply?: (
      options: RequestOptions,
      cleaning: boolean,
    ) => ReturnType<NonNullable<Parameters<typeof composition>[3]>>,
    onRequest?: (options: RequestOptions, cleaning: boolean) => void,
  ) {
    let cleaning = false;
    let initialNetworkRejected = false;
    const session = composition(
      (options) => onRequest?.(options, cleaning),
      (raw, options) => {
        if (
          phase === 'NETWORK_ONLY' &&
          !cleaning &&
          !initialNetworkRejected &&
          options.method === 'GET' &&
          options.path?.includes('/networks/')
        ) {
          initialNetworkRejected = true;
          return { ...(raw as object), Internal: true };
        }
        return mutate ? mutate(raw, options, cleaning) : raw;
      },
      true,
      (options) => reply?.(options, cleaning) ?? {},
    );
    await session.value.createStopped();
    if (phase === 'RUNNING') await session.value.verifyExternal();
    const beforeCleanup = session.calls.length;
    return {
      ...session,
      beforeCleanup,
      close: () => {
        cleaning = true;
        return session.value.close();
      },
    };
  }
  const stopRoute = `/v1.48/containers/${'b'.repeat(64)}/stop?t=10`;
  const containerDelete = `/v1.48/containers/${'b'.repeat(64)}?force=false&v=false`;
  const networkDelete = `/v1.48/networks/${'d'.repeat(64)}`;
  it.each(['RUNNING', 'CREATED', 'NETWORK_ONLY'] as const)(
    'T2 completes %s with exact absence and terminal REVOKED',
    async (phase) => {
      const session = await t2Fixture(phase);
      const result = await session.close();
      expect(result).toMatchObject({
        phase: 'REVOKED',
        cleanup: {
          status: 'COMPLETE',
          container:
            phase === 'NETWORK_ONLY' ? 'NOT_CREATED' : 'ABSENT_VERIFIED',
          network: 'ABSENT_VERIFIED',
          connectionAuthorized: false,
          migrationAuthorized: false,
        },
      });
      const calls = session.calls.slice(session.beforeCleanup);
      expect(
        calls.filter((call) => call.method !== 'GET').map((call) => call.path),
      ).toEqual(
        phase === 'RUNNING'
          ? [stopRoute, containerDelete, networkDelete]
          : phase === 'CREATED'
            ? [containerDelete, networkDelete]
            : [networkDelete],
      );
      expect(
        calls.filter((call) => call.method === 'GET').length,
      ).toBeLessThanOrEqual(32);
      expect((await session.value.snapshot()).phase).toBe('REVOKED');
      expect((await session.value.requestConnect()).connectionAuthorized).toBe(
        false,
      );
      expect((await session.value.requestMigration()).migrationAuthorized).toBe(
        false,
      );
      expect(session.retained()).toBeUndefined();
      expect(JSON.stringify(result)).not.toMatch(
        /password|token|postgres:\/\//i,
      );
      expect(await session.close()).toEqual(result);
    },
  );
  it.each([204, 304])(
    'T2 STOP %s requires strict post-stop proof',
    async (status) => {
      const session = await t2Fixture(
        'RUNNING',
        undefined,
        (options, cleaning) =>
          cleaning && options.path === stopRoute ? { status } : {},
      );
      expect((await session.close()).cleanup?.status).toBe('COMPLETE');
      expect(
        session.calls.filter((call) => call.path === stopRoute),
      ).toHaveLength(1);
    },
  );
  it.each([
    [204, 'COMPLETE'],
    [304, 'ORPHANED'],
  ] as const)(
    'T2 post-stop exit 137 with STOP %s is %s',
    async (status, expected) => {
      const session = await t2Fixture(
        'RUNNING',
        (raw, options, cleaning) => {
          if (
            !cleaning ||
            !options.path?.includes('/containers/') ||
            !options.path.endsWith('/json') ||
            typeof raw !== 'object' ||
            raw === null ||
            !('State' in raw)
          )
            return raw;
          const copy = structuredClone(raw) as {
            State: { Running: boolean; ExitCode: number };
          };
          if (!copy.State.Running) copy.State.ExitCode = 137;
          return copy;
        },
        (options, cleaning) =>
          cleaning && options.path === stopRoute ? { status } : {},
      );
      const outcome = (await session.close()).cleanup;
      expect(outcome).toMatchObject({ status: expected });
    },
  );
  it('T2 refuses STOP acknowledgment if post-state remains running', async () => {
    const session = await t2Fixture(
      'RUNNING',
      undefined,
      (options, cleaning) =>
        cleaning && options.path === stopRoute ? { apply: false } : {},
    );
    expect((await session.close()).cleanup?.status).toBe('ORPHANED');
    expect(session.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });
  it.each([400, 403, 409, 500])(
    'T2 DELETE %s never retries or claims absence from status',
    async (status) => {
      const session = await t2Fixture(
        'CREATED',
        undefined,
        (options, cleaning) =>
          cleaning && options.path === containerDelete
            ? { status, apply: false }
            : {},
      );
      const result = await session.close();
      expect(result.cleanup?.status).toBe('ORPHANED');
      expect(result.cleanup?.container).toBe('RETAINED');
      expect(
        session.calls.filter((call) => call.path === containerDelete),
      ).toHaveLength(1);
      expect(
        session.calls.some(
          (call) => call.path === networkDelete && call.method === 'DELETE',
        ),
      ).toBe(false);
    },
  );
  it.each([false, true])(
    'T2 mutation404 requires independent exact GET404 (deleted=%s)',
    async (apply) => {
      const session = await t2Fixture(
        'CREATED',
        undefined,
        (options, cleaning) =>
          cleaning && options.path === containerDelete
            ? { status: 404, apply }
            : {},
      );
      expect((await session.close()).cleanup?.status).toBe(
        apply ? 'COMPLETE' : 'ORPHANED',
      );
      expect(
        session.calls.filter((call) => call.path === containerDelete),
      ).toHaveLength(1);
    },
  );
  it.each(['container', 'network'])(
    'T2 DELETE204 but %s still exists is not COMPLETE',
    async (resource) => {
      const path = resource === 'container' ? containerDelete : networkDelete;
      const session = await t2Fixture(
        'CREATED',
        undefined,
        (options, cleaning) =>
          cleaning && options.path === path && options.method === 'DELETE'
            ? { apply: false }
            : {},
      );
      expect((await session.close()).cleanup?.status).toBe('ORPHANED');
      expect(
        session.calls.filter(
          (call) => call.path === path && call.method === 'DELETE',
        ),
      ).toHaveLength(1);
    },
  );
  const unsafeCleanup: [string, unknown][] = [
    ['Id', 'c'.repeat(64)],
    ['Image', 'sha256:' + 'c'.repeat(64)],
    ['Created', '2026-10-11T00:00:04Z'],
    ['Config.Labels', {}],
    ['Config.Env', []],
    ['HostConfig.Privileged', true],
    ['HostConfig.Binds', ['/prod:/tmp']],
    ['HostConfig.Mounts', []],
    ['HostConfig.Memory', 1],
    ['HostConfig.NetworkMode', 'host'],
    ['Mounts', []],
    ['RestartCount', 1],
    ['State.Pid', 101],
    ['State.StartedAt', '2026-10-11T00:00:02Z'],
    ['NetworkSettings.Ports', {}],
    ['NetworkSettings.Networks', {}],
  ];
  it.each(unsafeCleanup)(
    'T2 rejects cleanup container %s before STOP/DELETE',
    async (path, value) => {
      const session = await t2Fixture('RUNNING', (raw, options, cleaning) => {
        if (
          !cleaning ||
          !options.path?.endsWith('/json') ||
          !options.path.includes('/containers/')
        )
          return raw;
        const copy = structuredClone(raw) as Record<string, unknown>;
        const keys = path.split('.');
        let cursor = copy;
        for (const key of keys.slice(0, -1))
          cursor = cursor[key] as Record<string, unknown>;
        cursor[keys.at(-1)!] = value;
        return copy;
      });
      expect((await session.close()).cleanup?.status).toBe('ORPHANED');
      expect(
        session.calls.some(
          (call) => call.path === stopRoute || call.method === 'DELETE',
        ),
      ).toBe(false);
    },
  );
  it.each(['missing', 'duplicate', 'unknown', 'digest-mismatch'])(
    'T2 rejects %s environment after secret zeroing',
    async (mode) => {
      const session = await t2Fixture('RUNNING', (raw, options, cleaning) => {
        if (
          !cleaning ||
          !options.path?.endsWith('/json') ||
          !options.path.includes('/containers/')
        )
          return raw;
        const copy = structuredClone(raw) as { Config: { Env: string[] } };
        if (mode === 'missing') copy.Config.Env.pop();
        if (mode === 'duplicate') copy.Config.Env.push(copy.Config.Env[0]);
        if (mode === 'unknown') copy.Config.Env.push('DATABASE_URL=synthetic');
        if (mode === 'digest-mismatch')
          copy.Config.Env[copy.Config.Env.length - 1] =
            'POSTGRES_PASSWORD=changed';
        return copy;
      });
      expect((await session.close()).cleanup?.status).toBe('ORPHANED');
      expect(session.calls.some((call) => call.method === 'DELETE')).toBe(
        false,
      );
    },
  );
  it.each(['daemon', 'image', 'network', 'marker'])(
    'T2 refuses wrong %s proof without destructive request',
    async (kind) => {
      const session = await t2Fixture('RUNNING', (raw, options, cleaning) => {
        if (!cleaning) return raw;
        if (kind === 'daemon' && options.path === '/v1.48/info')
          return { ...(raw as object), ID: 'other-daemon' };
        if (kind === 'image' && options.path?.includes('/images/'))
          return { ...(raw as object), Id: 'sha256:' + 'c'.repeat(64) };
        if (kind === 'network' && options.path?.includes('/networks/'))
          return {
            ...(raw as object),
            Containers: {
              ['c'.repeat(64)]: { EndpointID: 'f'.repeat(64), Name: 'other' },
            },
          };
        if (kind === 'marker' && options.path?.includes('/archive?'))
          return Buffer.alloc(2048);
        return raw;
      });
      const result = await session.close();
      expect(result.cleanup?.status).toBe('ORPHANED');
      expect(
        session.calls.some(
          (call) => call.path === stopRoute || call.method === 'DELETE',
        ),
      ).toBe(false);
    },
  );
  it.each(['unsafe-exit', 'pid', 'boot', 'mount'])(
    'T2 rejects post-stop %s before DELETE',
    async (kind) => {
      const session = await t2Fixture('RUNNING', (raw, options, cleaning) => {
        if (
          !cleaning ||
          !options.path?.endsWith('/json') ||
          !options.path.includes('/containers/')
        )
          return raw;
        const copy = structuredClone(raw) as {
          State: {
            Running: boolean;
            ExitCode: number;
            Pid: number;
            StartedAt: string;
          };
          Mounts: unknown[];
        };
        if (copy.State.Running) return raw;
        if (kind === 'unsafe-exit') copy.State.ExitCode = 42;
        if (kind === 'pid') copy.State.Pid = 1;
        if (kind === 'boot') copy.State.StartedAt = '2026-10-11T00:00:02Z';
        if (kind === 'mount') copy.Mounts = [];
        return copy;
      });
      expect((await session.close()).cleanup?.status).toBe('ORPHANED');
      expect(
        session.calls.filter((call) => call.path === stopRoute),
      ).toHaveLength(1);
      expect(session.calls.some((call) => call.method === 'DELETE')).toBe(
        false,
      );
    },
  );
  it.each(['attached', 'unknown-shape', 'wrong-label', 'external'])(
    'T2 refuses unsafe empty network %s after container removal',
    async (kind) => {
      let removed = false;
      const session = await t2Fixture(
        'CREATED',
        (raw, options, cleaning) => {
          if (
            !cleaning ||
            !removed ||
            options.path !== networkDelete ||
            options.method !== 'GET'
          )
            return raw;
          if (kind === 'attached')
            return {
              ...(raw as object),
              Containers: {
                ['c'.repeat(64)]: { EndpointID: 'f'.repeat(64), Name: 'other' },
              },
            };
          if (kind === 'unknown-shape')
            return { ...(raw as object), Endpoints: {} };
          if (kind === 'wrong-label') return { ...(raw as object), Labels: {} };
          return { ...(raw as object), Internal: true };
        },
        undefined,
        (options, cleaning) => {
          if (cleaning && options.path === containerDelete) removed = true;
        },
      );
      const result = await session.close();
      expect(result.cleanup).toMatchObject({
        status: 'ORPHANED',
        container: 'ABSENT_VERIFIED',
        network: 'RETAINED',
      });
      expect(
        session.calls.some(
          (call) => call.path === networkDelete && call.method === 'DELETE',
        ),
      ).toBe(false);
    },
  );
  it('T2 counts 32 actual observation dispatches and refuses the 33rd', async () => {
    const session = composition(undefined, undefined, true, undefined, 32);
    await session.value.createStopped();
    const before = session.calls.length;
    expect((await session.value.close()).cleanup).toMatchObject({
      status: 'ORPHANED',
      code: 'OBSERVATION_BUDGET_EXHAUSTED',
    });
    expect(
      session.calls.slice(before).filter((call) => call.method === 'GET'),
    ).toHaveLength(32);
    expect(session.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });
  it.each(['STOP', 'CONTAINER_REMOVE', 'NETWORK_REMOVE'])(
    'T2 %s timeout reconciles once without mutation replay',
    async (action) => {
      jest.useFakeTimers({ doNotFake: ['performance'] });
      try {
        const path =
          action === 'STOP'
            ? stopRoute
            : action === 'CONTAINER_REMOVE'
              ? containerDelete
              : networkDelete;
        const session = await t2Fixture(
          'RUNNING',
          undefined,
          (options, cleaning) =>
            cleaning && options.path === path && options.method !== 'GET'
              ? { stall: true }
              : {},
        );
        const close = session.close();
        await jest.advanceTimersByTimeAsync(action === 'STOP' ? 12000 : 5000);
        expect((await close).cleanup?.status).toBe('COMPLETE');
        expect(
          session.calls.filter(
            (call) => call.path === path && call.method !== 'GET',
          ),
        ).toHaveLength(1);
      } finally {
        jest.useRealTimers();
      }
    },
    20000,
  );
  it.each(['candidate', 'missing-created', 'unknown-start'])(
    'T2 refuses %s lineage before cleanup GET/DELETE',
    async (kind) => {
      const session = composition(
        undefined,
        (raw, options) => {
          if (
            kind === 'candidate' &&
            options.path === '/v1.48/containers/create'
          )
            return { Id: 'b'.repeat(64) };
          if (
            kind === 'missing-created' &&
            options.path?.endsWith('/json') &&
            options.path.includes('/containers/')
          )
            return { ...(raw as object), Created: null };
          return raw;
        },
        true,
        (options) =>
          kind === 'unknown-start' && options.path?.endsWith('/start')
            ? { body: Buffer.from('unknown-reply') }
            : {},
      );
      await session.value.createStopped();
      if (kind === 'unknown-start') await session.value.verifyExternal();
      const count = session.calls.length;
      expect((await session.value.close()).cleanup?.status).toBe('ORPHANED');
      expect(session.calls).toHaveLength(count);
    },
  );
  it.each([
    'NOT_SENT',
    'ACKNOWLEDGED',
    'OUTCOME_UNKNOWN',
    'READ_BACK_VERIFIED',
  ])('T2 marker stage %s never grants authority by itself', async (stage) => {
    let initialNetworkFault = false;
    let readingFailed = false;
    const session = composition(
      undefined,
      (raw, options) => {
        if (
          stage === 'NOT_SENT' &&
          !initialNetworkFault &&
          options.path === networkDelete &&
          raw &&
          typeof raw === 'object' &&
          'Containers' in raw &&
          Object.keys(raw.Containers as object).length
        ) {
          initialNetworkFault = true;
          return { ...(raw as object), Internal: true };
        }
        if (
          stage === 'ACKNOWLEDGED' &&
          !readingFailed &&
          options.method === 'GET' &&
          options.path?.includes('/archive?')
        ) {
          readingFailed = true;
          return Buffer.alloc(2048);
        }
        return raw;
      },
      true,
      (options) =>
        stage === 'OUTCOME_UNKNOWN' && options.method === 'PUT'
          ? { body: Buffer.from('ambiguous-write') }
          : {},
    );
    await session.value.createStopped();
    await session.value.verifyExternal();
    expect(session.ledger().at(-1)?.marker).toBe(stage);
    const stageBefore = session.ledger().at(-1)?.marker;
    const puts = session.calls.filter((call) => call.method === 'PUT').length;
    expect((await session.value.close()).cleanup?.status).toBe('COMPLETE');
    expect(session.ledger().at(-1)?.marker).toBe(stageBefore);
    expect(session.calls.filter((call) => call.method === 'PUT')).toHaveLength(
      puts,
    );
  });
  it('T2 unknown marker without matching read proof cannot authorize STOP or DELETE', async () => {
    const session = composition(undefined, undefined, true, (options) =>
      options.method === 'PUT'
        ? { apply: false, body: Buffer.from('ambiguous-write') }
        : {},
    );
    await session.value.createStopped();
    await session.value.verifyExternal();
    expect(session.ledger().at(-1)?.marker).toBe('OUTCOME_UNKNOWN');
    expect((await session.value.close()).cleanup?.status).toBe('ORPHANED');
    expect(
      session.calls.some(
        (call) => call.path === stopRoute || call.method === 'DELETE',
      ),
    ).toBe(false);
    expect(session.ledger().at(-1)?.marker).toBe('OUTCOME_UNKNOWN');
  });
  it.each([
    'encoded',
    'truncated',
    'nonempty',
    'bad-length',
    'aborted',
    'error',
    'closed',
  ])(
    'T2 %s DELETE response cannot claim success or trigger retry',
    async (mode) => {
      const session = await t2Fixture(
        'CREATED',
        undefined,
        (options, cleaning) => {
          if (!cleaning || options.path !== containerDelete) return {};
          return {
            apply: false,
            ...(mode === 'encoded' ? { encoding: 'gzip' } : {}),
            ...(mode === 'truncated' ? { complete: false } : {}),
            ...(mode === 'nonempty'
              ? { body: Buffer.from('synthetic-secret') }
              : {}),
            ...(mode === 'bad-length' ? { length: '1' } : {}),
            ...(mode === 'aborted' ? { event: 'aborted' as const } : {}),
            ...(mode === 'error' ? { event: 'error' as const } : {}),
            ...(mode === 'closed' ? { event: 'close' as const } : {}),
          };
        },
      );
      const result = await session.close();
      expect(result.cleanup?.status).toBe('ORPHANED');
      expect(JSON.stringify(result)).not.toContain('synthetic-secret');
      expect(
        session.calls.filter((call) => call.path === containerDelete),
      ).toHaveLength(1);
      expect(
        session.calls.some(
          (call) => call.path === networkDelete && call.method === 'DELETE',
        ),
      ).toBe(false);
    },
  );
  it.each(['malformed-json', 'bad-utf8', 'encoded', 'truncated', 'body-limit'])(
    'T2 fails closed for %s observation',
    async (mode) => {
      const session = await t2Fixture(
        'CREATED',
        undefined,
        (options, cleaning) => {
          if (!cleaning || options.path !== '/v1.48/info') return {};
          if (mode === 'malformed-json') return { body: Buffer.from('{') };
          if (mode === 'bad-utf8') return { body: Buffer.from([0xff]) };
          if (mode === 'encoded') return { encoding: 'gzip' };
          if (mode === 'truncated') return { complete: false };
          return { length: '1048577' };
        },
      );
      expect((await session.close()).cleanup?.status).toBe('ORPHANED');
      expect(session.calls.some((call) => call.method === 'DELETE')).toBe(
        false,
      );
    },
  );
  it.each(['malformed', 'encoded', 'truncated', 'daemon-changed'])(
    'T2 refuses ambiguous %s GET404 absence',
    async (mode) => {
      let removed = false;
      const session = await t2Fixture(
        'CREATED',
        (raw, options, cleaning) => {
          if (
            cleaning &&
            removed &&
            mode === 'daemon-changed' &&
            options.path === '/v1.48/info'
          )
            return { ...(raw as object), ID: 'other-daemon' };
          return raw;
        },
        (options, cleaning) => {
          if (
            !cleaning ||
            !removed ||
            !options.path?.endsWith('/json') ||
            !options.path.includes('/containers/')
          )
            return {};
          if (mode === 'malformed') return { body: Buffer.from('{}') };
          if (mode === 'encoded') return { encoding: 'gzip' };
          if (mode === 'truncated') return { complete: false };
          return {};
        },
        (options, cleaning) => {
          if (cleaning && options.path === containerDelete) removed = true;
        },
      );
      expect((await session.close()).cleanup).toMatchObject({
        status: 'ORPHANED',
        container: 'RETAINED',
      });
      expect(
        session.calls.some(
          (call) => call.path === networkDelete && call.method === 'DELETE',
        ),
      ).toBe(false);
    },
  );
  it.each(['STOP', 'CONTAINER_REMOVE', 'NETWORK_REMOVE'])(
    'T2 concurrent close/revoke during %s joins one flight without revival',
    async (action) => {
      let repeatClose: Promise<unknown> | undefined;
      let revoked: Promise<unknown> | undefined;
      let during:
        | ReturnType<ReturnType<typeof composition>['value']['snapshot']>
        | undefined;
      const path =
        action === 'STOP'
          ? stopRoute
          : action === 'CONTAINER_REMOVE'
            ? containerDelete
            : networkDelete;
      const session = await t2Fixture(
        'RUNNING',
        undefined,
        undefined,
        (options, cleaning) => {
          if (cleaning && options.path === path && options.method !== 'GET') {
            repeatClose = session.value.close();
            revoked = session.value.revoke();
            during = session.value.snapshot();
          }
        },
      );
      const first = session.close();
      expect((await first).cleanup?.status).toBe('COMPLETE');
      expect(repeatClose).toBe(first);
      await revoked;
      expect((await during!)?.phase).toBe('REVOKED');
      expect((await session.value.snapshot()).phase).toBe('REVOKED');
      expect(
        session.calls.filter(
          (call) => call.path === path && call.method !== 'GET',
        ),
      ).toHaveLength(1);
    },
  );
  it.each(['stale', 'grace-expired', 'backward', 'invalid'])(
    'T2 denies mutation when cleanup clock becomes %s',
    async (mode) => {
      let now = 100;
      jest.spyOn(performance, 'now').mockImplementation(() => now);
      const session = await t2Fixture(
        'CREATED',
        undefined,
        undefined,
        (options, cleaning) => {
          if (
            cleaning &&
            options.method === 'GET' &&
            options.path === networkDelete
          )
            now =
              mode === 'stale'
                ? 1101
                : mode === 'grace-expired'
                  ? 180100
                  : mode === 'backward'
                    ? 99
                    : NaN;
        },
      );
      const result = await session.close();
      expect(result.cleanup?.status).toBe('ORPHANED');
      expect(result.cleanup?.code).toBe(
        mode === 'stale'
          ? 'STALE_OBSERVATION'
          : mode === 'grace-expired'
            ? 'CLEANUP_EXPIRED'
            : 'CLOCK_INVALID',
      );
      expect(session.calls.some((call) => call.method === 'DELETE')).toBe(
        false,
      );
    },
  );
  it.each(['START', 'PUT'])(
    'T2 closes during late %s without FIFO deadlock, adopts no new boot',
    async (action) => {
      let close:
        | ReturnType<ReturnType<typeof composition>['value']['close']>
        | undefined;
      const session = composition(
        (options) => {
          if (
            (action === 'START' && options.path?.endsWith('/start')) ||
            (action === 'PUT' && options.method === 'PUT')
          )
            close ??= session.value.close();
        },
        undefined,
        true,
      );
      await session.value.createStopped();
      await session.value.verifyExternal();
      const result = await close!;
      expect(result.phase).toBe('REVOKED');
      expect(result.cleanup?.status).toBe(
        action === 'START' ? 'ORPHANED' : 'COMPLETE',
      );
      expect(session.retained()).toBeUndefined();
      if (action === 'START')
        expect(session.calls.some((call) => call.method === 'DELETE')).toBe(
          false,
        );
    },
  );
  describe.each(['STOP', 'CONTAINER_REMOVE', 'NETWORK_REMOVE'])(
    'T2 %s status failures',
    (action) => {
      it.each([400, 403, 404, 409, 500])(
        'status%s with no effect cannot complete or replay',
        async (status) => {
          const path =
            action === 'STOP'
              ? stopRoute
              : action === 'CONTAINER_REMOVE'
                ? containerDelete
                : networkDelete;
          const session = await t2Fixture(
            'RUNNING',
            undefined,
            (options, cleaning) =>
              cleaning && options.path === path && options.method !== 'GET'
                ? { status, apply: false }
                : {},
          );
          const result = await session.close();
          expect(result.cleanup?.status).toBe('ORPHANED');
          expect(
            session.calls.filter(
              (call) => call.path === path && call.method !== 'GET',
            ),
          ).toHaveLength(1);
          if (action === 'STOP')
            expect(session.calls.some((call) => call.method === 'DELETE')).toBe(
              false,
            );
        },
      );
    },
  );
  it.each(['STOP', 'CONTAINER_REMOVE', 'NETWORK_REMOVE'])(
    'T2 unknown %s timeout with surviving resource retains orphan',
    async (action) => {
      jest.useFakeTimers({ doNotFake: ['performance'] });
      try {
        const path =
          action === 'STOP'
            ? stopRoute
            : action === 'CONTAINER_REMOVE'
              ? containerDelete
              : networkDelete;
        const session = await t2Fixture(
          'RUNNING',
          undefined,
          (options, cleaning) =>
            cleaning && options.path === path && options.method !== 'GET'
              ? { stall: true, apply: false }
              : {},
        );
        const close = session.close();
        await jest.advanceTimersByTimeAsync(action === 'STOP' ? 12000 : 5000);
        expect((await close).cleanup?.status).toBe('ORPHANED');
        expect(
          session.calls.filter(
            (call) => call.path === path && call.method !== 'GET',
          ),
        ).toHaveLength(1);
        if (action === 'STOP')
          expect(session.calls.some((call) => call.method === 'DELETE')).toBe(
            false,
          );
      } finally {
        jest.useRealTimers();
      }
    },
    20000,
  );
  it.each(['STOP', 'CONTAINER_REMOVE'])(
    'T2 grace expiry during %s refuses late success and further requests',
    async (action) => {
      let now = 100;
      jest.spyOn(performance, 'now').mockImplementation(() => now);
      const path = action === 'STOP' ? stopRoute : containerDelete;
      const session = await t2Fixture(
        'RUNNING',
        undefined,
        undefined,
        (options, cleaning) => {
          if (cleaning && options.path === path && options.method !== 'GET')
            now = 180100;
        },
      );
      const result = await session.close();
      expect(result.cleanup).toMatchObject({
        status: 'ORPHANED',
        code: 'CLEANUP_EXPIRED',
      });
      const last = session.calls.at(-1)!;
      expect(last.path).toBe(path);
      expect(
        session.calls.filter(
          (call) => call.path === path && call.method !== 'GET',
        ),
      ).toHaveLength(1);
      expect((await session.value.snapshot()).phase).toBe('REVOKED');
    },
  );
  it('T2 fails closed on local socket environment contamination after revoke', async () => {
    const session = await t2Fixture('CREATED');
    const prior = process.env.DOCKER_HOST;
    const before = session.calls.length;
    process.env.DOCKER_HOST = 'tcp://synthetic-untrusted';
    try {
      expect((await session.close()).cleanup).toMatchObject({
        status: 'ORPHANED',
        code: 'OWNERSHIP_MISMATCH',
      });
      expect(session.calls).toHaveLength(before);
    } finally {
      if (prior === undefined) delete process.env.DOCKER_HOST;
      else process.env.DOCKER_HOST = prior;
    }
  });
  it.each([200, 302, 502])(
    'T2 unsupported DELETE status%s fails closed even if resource disappears',
    async (status) => {
      const session = await t2Fixture(
        'CREATED',
        undefined,
        (options, cleaning) =>
          cleaning && options.path === containerDelete ? { status } : {},
      );
      expect((await session.close()).cleanup).toMatchObject({
        status: 'ORPHANED',
        code: 'UNSUPPORTED_RESPONSE',
        container: 'RETAINED',
      });
      expect(
        session.calls.some(
          (call) => call.path === networkDelete && call.method === 'DELETE',
        ),
      ).toBe(false);
      expect(
        session.calls.filter((call) => call.path === containerDelete),
      ).toHaveLength(1);
    },
  );
  it('retains complete post-zero ledger and independent cleanup result after external verification', async () => {
    const session = composition();
    await session.value.createStopped();
    await session.value.verifyExternal();
    const ledger = session.ledger();
    const proof = ledger.at(-1)!;
    expect(proof.container).toMatchObject({
      stage: 'RUNNING_IDENTITY_VERIFIED',
      actualHostPort: 25432,
    });
    expect(proof.container?.boot).toBeDefined();
    expect(ledger.map((entry) => entry.marker)).toEqual(
      expect.arrayContaining([
        'NOT_SENT',
        'WRITE_IN_FLIGHT',
        'ACKNOWLEDGED',
        'READ_BACK_VERIFIED',
      ]),
    );
    expect(proof.intent.environment).toHaveLength(9);
    const retained = session.retained()!;
    const count = session.calls.length;
    const result = await session.value.close();
    expect(result).toMatchObject({
      phase: 'REVOKED',
      code: 'CLEANUP_REQUIRED',
      cleanup: {
        status: 'PENDING',
        container: 'RETAINED',
        network: 'RETAINED',
        connectionAuthorized: false,
        migrationAuthorized: false,
      },
    });
    expect(session.ledger().at(-1)).toBe(proof);
    for (const value of [retained.nonce, retained.marker, retained.password])
      expect(value.every((byte) => byte === 0)).toBe(true);
    expect(session.calls).toHaveLength(count);
    expect(JSON.stringify(session.ledger())).not.toContain('06'.repeat(32));
    expect((await session.value.snapshot()).phase).toBe('REVOKED');
    expect((await session.value.requestConnect()).connectionAuthorized).toBe(
      false,
    );
    expect((await session.value.requestMigration()).migrationAuthorized).toBe(
      false,
    );
  });
  it.each([
    'CREATE_NETWORK',
    'CREATE_CONTAINER',
    'INITIAL_INSPECT',
    'START',
    'PUT',
    'GET',
  ])(
    'close during %s settles without Core FIFO deadlock or false completion',
    async (phase) => {
      let closing:
        | ReturnType<ReturnType<typeof composition>['value']['close']>
        | undefined;
      const session = composition((options) => {
        if (
          (phase === 'CREATE_NETWORK' &&
            options.path === '/v1.48/networks/create') ||
          (phase === 'CREATE_CONTAINER' &&
            options.path === '/v1.48/containers/create') ||
          (phase === 'INITIAL_INSPECT' &&
            options.path?.endsWith('/json') &&
            options.path.includes('/containers/')) ||
          (phase === 'START' && options.path?.endsWith('/start')) ||
          (phase === 'PUT' && options.method === 'PUT') ||
          (phase === 'GET' &&
            options.method === 'GET' &&
            options.path?.includes('/archive?'))
        ) {
          closing ??= session.value.close();
        }
      });
      await session.value.createStopped();
      if (!closing) await session.value.verifyExternal();
      expect(closing).toBeDefined();
      const result = await closing!;
      expect(result.phase).toBe('REVOKED');
      expect(result.cleanup?.status).not.toBe('COMPLETE');
      expect(session.retained()).toBeUndefined();
      const marker = session.ledger().at(-1)!.marker;
      if (phase === 'START') {
        expect(marker).toBe('NOT_SENT');
        expect(result.cleanup).toMatchObject({
          status: 'ORPHANED',
          code: 'BOOT_MISMATCH',
        });
      }
      if (phase === 'PUT' || phase === 'GET')
        expect(marker).toBe('ACKNOWLEDGED');
      expect(
        session.calls.some(
          (call) => call.method === 'DELETE' || call.path?.includes('/stop'),
        ),
      ).toBe(false);
    },
  );
  it('joins concurrent close calls and preserves terminal REVOKED after explicit revoke', async () => {
    const session = composition();
    await session.value.createStopped();
    await session.value.revoke();
    const first = session.value.close();
    const second = session.value.close();
    expect(second).toBe(first);
    expect(await first).toMatchObject({
      phase: 'REVOKED',
      cleanup: { status: 'PENDING' },
    });
    expect(await session.value.close()).toEqual(await first);
    expect((await session.value.snapshot()).phase).toBe('REVOKED');
  });
  it.each(['WRITE_FAILURE', 'READ_FAILURE'])(
    'retains independent marker %s provenance without rewriting it',
    async (mode) => {
      const session = composition(undefined, (raw, options) => {
        if (
          mode === 'READ_FAILURE' &&
          options.method === 'GET' &&
          options.path?.includes('/archive?')
        )
          return Buffer.from('invalid-tar');
        if (mode === 'WRITE_FAILURE' && options.method === 'PUT')
          return Buffer.from('unexpected-body');
        return raw;
      });
      await session.value.createStopped();
      expect((await session.value.verifyExternal()).ok).toBe(false);
      const stage = session.ledger().at(-1)!.marker;
      expect(stage).toBe(
        mode === 'WRITE_FAILURE' ? 'OUTCOME_UNKNOWN' : 'ACKNOWLEDGED',
      );
      const puts = session.calls.filter((call) => call.method === 'PUT').length;
      expect((await session.value.close()).cleanup?.status).toBe('PENDING');
      expect(session.ledger().at(-1)!.marker).toBe(stage);
      expect(
        session.calls.filter((call) => call.method === 'PUT'),
      ).toHaveLength(puts);
    },
  );
  it('completes mocked START/marker without SQL authority or secret regeneration', async () => {
    const session = composition();
    await session.value.createStopped();
    const retained = session.retained();
    expect(await session.value.verifyExternal()).toMatchObject({
      ok: true,
      phase: 'EXTERNAL_VERIFIED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(session.retained()).toBe(retained);
    expect(session.entropyCount()).toBe(6);
    expect(
      session.calls.filter((x) => x.path?.endsWith('/start')),
    ).toHaveLength(1);
    expect(session.calls.filter((x) => x.method === 'PUT')).toHaveLength(1);
    expect(await session.value.requestConnect()).toMatchObject({
      code: 'SQL_PROOF_UNAVAILABLE',
    });
  });
  it('external receipt is opaque, single-use, and cannot be cloned or cross-session replayed', async () => {
    const session = composition();
    await session.value.createStopped();
    const result = await session.port().startAndVerifyExternal();
    if (!result.ok) throw new Error('Synthetic external verification failed');
    expect(Object.keys(result.receipt)).toEqual([]);
    expect(
      session.port().consumeExternalReceipt({ ...result.receipt }).ok,
    ).toBe(false);
    const other = composition();
    await other.value.createStopped();
    expect(other.port().consumeExternalReceipt(result.receipt).ok).toBe(false);
    expect(session.port().consumeExternalReceipt(result.receipt).ok).toBe(true);
    expect(session.port().consumeExternalReceipt(result.receipt).ok).toBe(
      false,
    );
  });
  it('rejects external receipt after one-second freshness window', async () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
    const session = composition();
    await session.value.createStopped();
    const result = await session.port().startAndVerifyExternal();
    if (!result.ok) throw new Error('Synthetic verification failed');
    clock.mockReturnValue(1001);
    expect(session.port().consumeExternalReceipt(result.receipt)).toMatchObject(
      { code: 'STALE_OBSERVATION' },
    );
    expect(session.retained()).toBeUndefined();
  });
  it('original deadline expires during START and prevents marker write', async () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
    const session = composition((options) => {
      if (options.path?.endsWith('/start')) clock.mockReturnValue(120000);
    });
    await session.value.createStopped();
    expect(await session.value.verifyExternal()).toMatchObject({
      ok: false,
      phase: 'REVOKED',
      code: 'EXPIRED',
    });
    expect(session.retained()).toBeUndefined();
    expect(session.calls.some((x) => x.method === 'PUT')).toBe(false);
  });
  it('rejects stale RUNNING-to-network evidence before marker write', async () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
    const session = composition((options) => {
      if (
        options.path?.includes('/networks/') &&
        session.calls.some((x) => x.path?.endsWith('/start'))
      )
        clock.mockReturnValue(1001);
    });
    await session.value.createStopped();
    expect(await session.value.verifyExternal()).toMatchObject({
      ok: false,
      phase: 'REVOKED',
    });
    expect(session.calls.some((x) => x.method === 'PUT')).toBe(false);
  });
  it.each(['token', 'sessionNonce', 'containerId', 'database', 'user'])(
    'rejects marker %s mismatch',
    async (field) => {
      const codec = jest.requireActual<typeof import('./docker-inspection')>(
        './docker-inspection',
      );
      const session = composition(undefined, (raw, options) => {
        if (options.method !== 'GET' || !options.path?.includes('/archive?'))
          return raw;
        const decoded = codec.decodeOwnershipMarkerArchive(raw);
        if (!decoded.ok) throw new Error('Synthetic marker invalid');
        const encoded = codec.encodeOwnershipMarkerArchive({
          ...decoded.value,
          [field]:
            field === 'database' || field === 'user'
              ? 'agent_wrong'
              : 'a'.repeat(64),
        });
        if (!encoded.ok) throw new Error('Synthetic marker encode rejected');
        return encoded.value;
      });
      await session.value.createStopped();
      expect(await session.value.verifyExternal()).toMatchObject({
        ok: false,
        phase: 'REVOKED',
      });
      expect(session.retained()).toBeUndefined();
    },
  );
  it.each(['port', 'boot'])(
    'rejects changed %s during marker I/O',
    async (field) => {
      let runningReads = 0;
      const session = composition(undefined, (raw, options) => {
        if (
          !options.path?.endsWith('/json') ||
          !raw ||
          typeof raw !== 'object' ||
          !('State' in raw) ||
          !(raw.State as { Running: boolean }).Running
        )
          return raw;
        if (++runningReads < 2) return raw;
        const copy = JSON.parse(JSON.stringify(raw)) as {
          State: { Pid: number };
          NetworkSettings: { Ports: Record<string, unknown> };
        };
        if (field === 'boot') copy.State.Pid = 101;
        else
          copy.NetworkSettings.Ports['5432/tcp'] = [
            { HostIp: '127.0.0.1', HostPort: '25433' },
          ];
        return copy;
      });
      await session.value.createStopped();
      expect(await session.value.verifyExternal()).toMatchObject({
        ok: false,
        phase: 'REVOKED',
      });
    },
  );
  it('rejects unexpected owned-network attachments before marker write', async () => {
    const session = composition(undefined, (raw, options) => {
      if (
        options.path?.includes('/networks/') &&
        raw &&
        typeof raw === 'object' &&
        'Containers' in raw &&
        Object.keys(raw.Containers as object).length
      )
        return {
          ...raw,
          Containers: {
            ['e'.repeat(64)]: { EndpointID: 'f'.repeat(64), Name: 'other' },
          },
        };
      return raw;
    });
    await session.value.createStopped();
    expect(await session.value.verifyExternal()).toMatchObject({
      ok: false,
      phase: 'REVOKED',
    });
    expect(session.calls.some((x) => x.method === 'PUT')).toBe(false);
  });
  it.each([
    'Image',
    'RestartCount',
    'State.Pid',
    'State.StartedAt',
    'Mounts',
    'HostConfig.Privileged',
    'NetworkSettings.Ports',
    'Config.Env',
    'NetworkSettings.Networks',
  ])(
    'rejects unsafe RUNNING observation %s before marker write',
    async (path) => {
      const session = composition(undefined, (raw, options) => {
        if (
          !options.path?.endsWith('/json') ||
          !raw ||
          typeof raw !== 'object' ||
          !('State' in raw) ||
          !(raw.State as { Running: boolean }).Running
        )
          return raw;
        const copy = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
        const parts = path.split('.');
        let cursor = copy;
        for (const part of parts.slice(0, -1))
          cursor = cursor[part] as Record<string, unknown>;
        cursor[parts[parts.length - 1]] = path === 'RestartCount' ? 1 : null;
        return copy;
      });
      await session.value.createStopped();
      expect(await session.value.verifyExternal()).toMatchObject({
        ok: false,
        phase: 'REVOKED',
      });
      expect(session.retained()).toBeUndefined();
      expect(session.calls.filter((x) => x.method === 'PUT')).toHaveLength(0);
    },
  );
  it.each(['START', 'PUT', 'GET'])(
    'closing barrier wins during %s',
    async (phase) => {
      let close: Promise<unknown> | undefined;
      const session = composition((options) => {
        if (
          (phase === 'START' && options.path?.endsWith('/start')) ||
          (phase === 'PUT' && options.method === 'PUT') ||
          (phase === 'GET' &&
            options.method === 'GET' &&
            options.path?.includes('/archive?'))
        )
          close = session.value.close();
      });
      await session.value.createStopped();
      expect(await session.value.verifyExternal()).toMatchObject({
        ok: false,
        connectionAuthorized: false,
      });
      await close;
      expect(await session.value.snapshot()).toMatchObject({
        phase: 'REVOKED',
      });
      expect(session.retained()).toBeUndefined();
    },
  );
  it('shares concurrent external admission and rejects caller options', async () => {
    const session = composition();
    await session.value.createStopped();
    expect(
      await session.value.verifyExternal({ containerId: 'forged' }),
    ).toMatchObject({ code: 'INVALID_REQUEST' });
    const first = session.value.verifyExternal();
    expect(session.value.verifyExternal()).toBe(first);
    expect(await first).toMatchObject({ phase: 'EXTERNAL_VERIFIED' });
    expect(
      session.calls.filter((x) => x.path?.endsWith('/start')),
    ).toHaveLength(1);
  });
  it.each(['marker malformed', 'start nonempty', 'marker write nonempty'])(
    'fails closed on %s',
    async (kind) => {
      const session = composition(undefined, (raw, options) => {
        if (
          kind === 'marker malformed' &&
          options.method === 'GET' &&
          options.path?.includes('/archive?')
        )
          return Buffer.from('invalid tar');
        if (kind === 'start nonempty' && options.path?.endsWith('/start'))
          return { error: 'secret-redacted' };
        if (kind === 'marker write nonempty' && options.method === 'PUT')
          return { error: 'secret-redacted' };
        return raw;
      });
      await session.value.createStopped();
      const result = await session.value.verifyExternal();
      expect(result).toMatchObject({ ok: false, phase: 'REVOKED' });
      expect(JSON.stringify(result)).not.toContain('secret-redacted');
      expect(session.retained()).toBeUndefined();
    },
  );
  it('keeps Docker material separate from Core entropy and erases on concurrent close', async () => {
    const session = composition();
    expect(await session.value.createStopped()).toMatchObject({
      phase: 'RESOURCE_CREATED',
    });
    const retained = session.retained();
    expect(retained?.nonce.toString('hex')).toBe('04'.repeat(32));
    expect(retained?.marker.toString('hex')).toBe('05'.repeat(32));
    expect(retained?.password.toString('hex')).toBe('06'.repeat(32));
    expect(session.entropyCount()).toBe(6);
    const connect = session.value.requestConnect();
    const close = session.value.close();
    expect(session.retained()).toBeUndefined();
    expect(retained?.password.equals(Buffer.alloc(32))).toBe(true);
    expect(await connect).toMatchObject({ connectionAuthorized: false });
    expect(await close).toMatchObject({
      phase: 'REVOKED',
      code: 'CLEANUP_REQUIRED',
    });
    expect(session.entropyCount()).toBe(6);
  });
  it('production setup denies real execution before any ownership claim', async () => {
    const value = harness();
    expect(await value.createStopped()).toMatchObject({
      phase: 'NEW',
      ok: false,
      code: 'DISPOSABLE_SETUP_REQUIRED',
    });
    expect(await value.close()).toMatchObject({ phase: 'CLOSED' });
  });
  it('promotes only the actual mocked production CREATE/inspect/consume path', async () => {
    const { value, calls } = composition();
    const result = await value.createStopped();
    expect(result).toEqual({
      ok: true,
      phase: 'RESOURCE_CREATED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(
      calls.filter((call) => call.method === 'POST').map((call) => call.path),
    ).toEqual(['/v1.48/networks/create', '/v1.48/containers/create']);
    expect(await value.requestConnect()).toMatchObject({
      code: 'SQL_PROOF_UNAVAILABLE',
    });
    expect(await value.requestMigration()).toMatchObject({
      code: 'MIGRATION_DISABLED',
    });
    expect(await value.close()).toMatchObject({
      phase: 'REVOKED',
      code: 'CLEANUP_REQUIRED',
    });
    expect(
      calls.some((call) => /start|stop|archive|delete/.test(call.path ?? '')),
    ).toBe(false);
  });
  it('single-flights SessionCore acquisition and replay without new POST', async () => {
    const { value, calls } = composition();
    const first = value.createStopped();
    const second = value.createStopped();
    expect(first).toBe(second);
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect((await value.createStopped()).ok).toBe(true);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);
  });
  it.each([
    {},
    { verified: true },
    { receipt: {} },
    { session: {} },
    { creationResponse: {} },
  ])('rejects caller phase/producer claims %j', async (input) => {
    const { value, calls } = composition();
    expect(await value.createStopped(input)).toMatchObject({
      code: 'INVALID_REQUEST',
      phase: 'NEW',
    });
    expect(calls).toHaveLength(0);
  });
  it('preserves original SessionCore deadline across lazy setup', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(10);
    const { value, calls } = composition();
    jest.spyOn(performance, 'now').mockReturnValue(120010);
    expect(await value.createStopped()).toMatchObject({
      phase: 'REVOKED',
      code: 'EXPIRED',
    });
    expect(calls).toHaveLength(0);
  });
  it.each([
    '/v1.48/networks/create',
    '/v1.48/containers/create',
    `/v1.48/containers/${'b'.repeat(64)}/json`,
  ])('close wins late acquisition during %s', async (path) => {
    let close: Promise<unknown> | undefined;
    const { value, calls } = composition((options) => {
      if (options.path === path) close = value.close();
    });
    expect((await value.createStopped()).ok).toBe(false);
    expect(close).toBeDefined();
    expect(await close).toMatchObject({
      phase: 'REVOKED',
      code: 'CLEANUP_REQUIRED',
    });
    expect((await value.snapshot()).phase).toBe('REVOKED');
    expect(
      calls.some((call) => /start|stop|archive|delete/.test(call.path ?? '')),
    ).toBe(false);
  });
  it('close before setup prevents lazy operation acquisition', async () => {
    const { value, calls } = composition();
    await value.close();
    expect((await value.createStopped()).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
