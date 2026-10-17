import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { request, type ClientRequest, type RequestOptions } from 'node:http';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import * as mutations from './docker-engine-mutations';
import { PROVISIONAL_POSTGRES_PROFILE as profile } from './postgres-image-profile';

jest.mock('node:http', () => ({ request: jest.fn() }));
const http = jest.mocked(request);

describe('B5 mutation default denial', () => {
  it('exports only the four existing fixed mutations', () => {
    expect(Object.keys(mutations).sort()).toEqual(
      [
        'createOwnedDisposableNetwork',
        'createOwnedStoppedContainer',
        'startOwnedContainer',
        'writeOwnedMarker',
      ].sort(),
    );
  });
  it.each([
    undefined,
    {},
    { approved: true },
    { signature: 'forged' },
    Object.freeze({}),
  ])('rejects forged session token %s without I/O', async (token) => {
    const count = http.mock.calls.length;
    for (const result of [
      await mutations.createOwnedDisposableNetwork('fixed', {}, token),
      await mutations.createOwnedStoppedContainer('fixed', {}, token),
      await mutations.startOwnedContainer('fixed', 'a'.repeat(64), token),
      await mutations.writeOwnedMarker('fixed', {}, token),
    ])
      expect(result).toMatchObject({
        ok: false,
        code: 'DISPOSABLE_SETUP_REQUIRED',
      });
    expect(http.mock.calls).toHaveLength(count);
  });
});
const socket =
  process.platform === 'win32'
    ? '\\\\.\\pipe\\docker_engine'
    : '/var/run/docker.sock';
const nonce = 'a'.repeat(64);
const network = { name: 'agent_synthetic', sessionNonce: nonce };
const container = {
  networkId: 'b'.repeat(64),
  sessionNonce: nonce,
  database: 'agent_test',
  user: 'agent_user',
  password: 'c'.repeat(64),
};
let options: RequestOptions;
let body: unknown;
let status = 201;
let headers: Record<string, string | undefined>;
let bytes: unknown;
let complete = true;
let event: string | undefined;
let stall = false;
function synthetic() {
  const source = readFileSync(
    join(__dirname, 'docker-engine-mutations.ts'),
    'utf8',
  ).replace(
    'const disposableSetupAuthorized = false;',
    'const disposableSetupAuthorized = true;',
  );
  const exports: object = {};
  runInNewContext(
    transpileModule(source, {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        target: ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      process,
      Buffer,
      setTimeout,
      clearTimeout,
      require: (id: string): unknown =>
        id === 'node:http' ? { request: http } : jest.requireActual(id),
    },
  );
  return exports as typeof mutations;
}
describe('fixed CREATE mutations, synthetic authorization only', () => {
  beforeEach(() => {
    status = 201;
    headers = { 'content-type': 'application/json' };
    bytes = Buffer.from(JSON.stringify({ Id: 'd'.repeat(64), Warnings: [] }));
    complete = true;
    event = undefined;
    stall = false;
    body = undefined;
    http.mockReset();
    http.mockImplementation((...args: unknown[]) => {
      options = args[0] as RequestOptions;
      const callback = args[1] as (message: unknown) => void;
      const req = Object.assign(new EventEmitter(), {
        destroy: jest.fn(),
        end: (encoded?: Buffer) => {
          body = encoded
            ? options.method === 'PUT'
              ? encoded
              : (JSON.parse(encoded.toString('utf8')) as unknown)
            : undefined;
          if (stall) return;
          const response = Object.assign(new EventEmitter(), {
            statusCode: status,
            headers,
            complete,
            destroy: jest.fn(),
          });
          callback(response);
          if (event) response.emit(event, new Error('password=never-return'));
          else {
            response.emit('data', bytes);
            response.emit('end');
          }
        },
      });
      return req as unknown as ClientRequest;
    });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('keeps real execution locked regardless of factory/intent claims', async () => {
    expect(
      await mutations.createOwnedDisposableNetwork(socket, network),
    ).toMatchObject({ ok: false, code: 'DISPOSABLE_SETUP_REQUIRED' });
    expect(
      await mutations.createOwnedStoppedContainer(socket, container),
    ).toMatchObject({ ok: false, code: 'DISPOSABLE_SETUP_REQUIRED' });
    expect(http).not.toHaveBeenCalled();
  });
  it('exports only four fixed-purpose operations', () => {
    expect(Object.keys(mutations).sort()).toEqual([
      'createOwnedDisposableNetwork',
      'createOwnedStoppedContainer',
      'startOwnedContainer',
      'writeOwnedMarker',
    ]);
  });
  it.each([204, 304, 200, 400, 404, 500])(
    'START accepts only empty204, status=%s',
    async (value) => {
      status = value;
      bytes = Buffer.alloc(0);
      expect(
        (await synthetic().startOwnedContainer(socket, 'b'.repeat(64))).ok,
      ).toBe(value === 204);
      expect(options.path).toBe(`/v1.48/containers/${'b'.repeat(64)}/start`);
      expect(options.method).toBe('POST');
      expect(body).toBeUndefined();
    },
  );
  it.each([200, 204, 400, 403, 404, 500])(
    'marker accepts only empty200, status=%s',
    async (value) => {
      status = value;
      bytes = Buffer.alloc(0);
      const marker = {
        kind: 'agent-disposable-target-v1',
        sessionNonce: nonce,
        containerId: 'b'.repeat(64),
        token: 'c'.repeat(64),
        database: 'agent_test',
        user: 'agent_user',
      };
      expect((await synthetic().writeOwnedMarker(socket, marker)).ok).toBe(
        value === 200,
      );
      expect(options.path).toBe(
        `/v1.48/containers/${'b'.repeat(64)}/archive?path=%2Ftmp&noOverwriteDirNonDir=1`,
      );
      expect(options.method).toBe('PUT');
      expect(Buffer.isBuffer(body)).toBe(true);
    },
  );
  it('denies real START and marker calls without any I/O', async () => {
    expect(
      (await mutations.startOwnedContainer(socket, 'b'.repeat(64))).ok,
    ).toBe(false);
    expect((await mutations.writeOwnedMarker(socket, {})).ok).toBe(false);
    expect(http).not.toHaveBeenCalled();
  });
  it('START timeout is unknown and is never retried', async () => {
    jest.useFakeTimers();
    stall = true;
    const result = synthetic().startOwnedContainer(socket, 'b'.repeat(64));
    jest.advanceTimersByTime(5000);
    expect(await result).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(http).toHaveBeenCalledTimes(1);
  });
  it('marker timeout is unknown and never retried', async () => {
    jest.useFakeTimers();
    stall = true;
    const result = synthetic().writeOwnedMarker(socket, {
      kind: 'agent-disposable-target-v1',
      sessionNonce: nonce,
      containerId: 'b'.repeat(64),
      token: 'c'.repeat(64),
      database: 'agent_test',
      user: 'agent_user',
    });
    jest.advanceTimersByTime(5000);
    expect(await result).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(http).toHaveBeenCalledTimes(1);
  });
  it.each(['body', 'truncated', 'encoding', 'length'])(
    'rejects ambiguous START response %s',
    async (kind) => {
      status = 204;
      bytes = Buffer.alloc(0);
      if (kind === 'body') bytes = Buffer.from('secret');
      if (kind === 'truncated') complete = false;
      if (kind === 'encoding') headers['content-encoding'] = 'gzip';
      if (kind === 'length') headers['content-length'] = '10';
      expect(
        await synthetic().startOwnedContainer(socket, 'b'.repeat(64)),
      ).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    },
  );
  it('uses exact session-owned bridge CREATE route and closed payload', async () => {
    expect(
      (await synthetic().createOwnedDisposableNetwork(socket, network)).ok,
    ).toBe(true);
    expect(options).toMatchObject({
      method: 'POST',
      socketPath: socket,
      path: '/v1.48/networks/create',
      agent: false,
    });
    expect(body).toEqual({
      Name: network.name,
      CheckDuplicate: true,
      Driver: 'bridge',
      Internal: false,
      Attachable: false,
      Ingress: false,
      EnableIPv6: false,
      Options: {},
      IPAM: { Driver: 'default', Options: {} },
      Labels: {
        'vector.agent.owner': 'agent-postgres-test-session-v1',
        'vector.agent.session': nonce,
        'vector.agent.disposable': 'true',
      },
    });
  });
  it('uses exact stopped-container route, tmpfs and daemon port request', async () => {
    const result = await synthetic().createOwnedStoppedContainer(
      socket,
      container,
    );
    expect(result).toMatchObject({
      ok: true,
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(options.path).toBe('/v1.48/containers/create');
    expect(body).toMatchObject({
      Image: profile.image.pullReference,
      Env: [
        'PGDATA=/var/lib/postgresql/data',
        'POSTGRES_DB=agent_test',
        'POSTGRES_USER=agent_user',
        `POSTGRES_PASSWORD=${container.password}`,
      ],
      HostConfig: {
        Mounts: [
          {
            Type: 'tmpfs',
            Target: profile.image.pgdata,
            ReadOnly: false,
            TmpfsOptions: { SizeBytes: 536870912 },
          },
        ],
        PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
        NetworkMode: container.networkId,
        CgroupnsMode: 'private',
        Memory: 2147483648,
        NanoCpus: 1000000000,
        PidsLimit: 128,
        Privileged: false,
        AutoRemove: false,
        Binds: [],
        VolumesFrom: [],
        CapAdd: [],
      },
      NetworkingConfig: { EndpointsConfig: { [container.networkId]: {} } },
    });
    expect(Object.keys(body as object).sort()).toEqual(
      [
        'AttachStderr',
        'AttachStdout',
        'Env',
        'HostConfig',
        'Image',
        'Labels',
        'NetworkingConfig',
      ].sort(),
    );
  });
  it.each([
    null,
    {},
    { ...network, name: '../escape' },
    { ...network, sessionNonce: nonce + '\n' },
    { ...network, verified: true },
    { ...network, HostConfig: {} },
    { ...network, name: 'x'.repeat(64) },
  ])('rejects invalid network intent without I/O: %j', async (value) => {
    expect(
      await synthetic().createOwnedDisposableNetwork(socket, value),
    ).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    expect(http).not.toHaveBeenCalled();
  });
  it.each([
    null,
    {},
    { ...container, networkId: 'short' },
    { ...container, database: 'postgres://secret' },
    { ...container, password: 'plain' },
    { ...container, user: 'bad;sql' },
    { ...container, Image: 'postgres:latest' },
    { ...container, HostConfig: { Privileged: true } },
  ])('rejects invalid container intent without I/O: %j', async (value) => {
    expect(
      await synthetic().createOwnedStoppedContainer(socket, value),
    ).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    expect(http).not.toHaveBeenCalled();
  });
  it.each(['tcp://remote:2375', '/tmp/docker.sock', '', '\\\\.\\pipe\\other'])(
    'rejects unsupported socket %s',
    async (value) => {
      expect(
        (await synthetic().createOwnedDisposableNetwork(value, network)).ok,
      ).toBe(false);
      expect(http).not.toHaveBeenCalled();
    },
  );
  it.each(['DOCKER_HOST', 'DB_PASSWORD', 'PGPASSWORD', 'DATABASE_URL'])(
    'rejects environment contamination %s',
    async (key) => {
      const previous = process.env[key];
      process.env[key] = 'synthetic-only';
      try {
        expect(
          (await synthetic().createOwnedDisposableNetwork(socket, network)).ok,
        ).toBe(false);
        expect(http).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    },
  );
  it.each([200, 202, 204, 301, 400, 500])(
    'fails closed for HTTP %i',
    async (value) => {
      status = value;
      expect(
        await synthetic().createOwnedDisposableNetwork(socket, network),
      ).toEqual({
        ok: false,
        code: 'OUTCOME_UNKNOWN',
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
      expect(http).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['aborted', 'error', 'close'])(
    'redacts transport event %s',
    async (value) => {
      event = value;
      const result = await synthetic().createOwnedDisposableNetwork(
        socket,
        network,
      );
      expect(result).toMatchObject({ ok: false, code: 'OUTCOME_UNKNOWN' });
      expect(JSON.stringify(result)).not.toContain('never-return');
    },
  );
  it.each([
    { 'content-type': 'text/plain' },
    { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    { 'content-type': 'application/json', 'content-length': '-1' },
    { 'content-type': 'application/json', 'content-length': '1048577' },
    { 'content-type': 'application/json', 'content-length': '0' },
  ])('rejects malformed/bounded headers %j', async (value) => {
    headers = value;
    expect(
      (await synthetic().createOwnedDisposableNetwork(socket, network)).ok,
    ).toBe(false);
  });
  it.each([
    Buffer.from('not-json-secret'),
    Buffer.from([0xff]),
    Buffer.alloc(1048577),
    'bad-chunk',
  ])('rejects invalid body %#', async (value) => {
    bytes = value;
    expect(
      (await synthetic().createOwnedDisposableNetwork(socket, network)).ok,
    ).toBe(false);
  });
  it('rejects truncated response', async () => {
    complete = false;
    expect(
      (await synthetic().createOwnedDisposableNetwork(socket, network)).ok,
    ).toBe(false);
  });
  it('times out once without retry', async () => {
    jest.useFakeTimers();
    stall = true;
    const diagnostic = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const result = synthetic().createOwnedDisposableNetwork(socket, network);
    jest.advanceTimersByTime(5000);
    expect(diagnostic).not.toHaveBeenCalled();
    jest.advanceTimersByTime(24999);
    expect(diagnostic).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(await result).toMatchObject({ ok: false, code: 'OUTCOME_UNKNOWN' });
    expect(diagnostic).toHaveBeenCalledWith(
      'B5_NETWORK_CREATE_DIAGNOSTIC TIMEOUT\n',
    );
    expect(http).toHaveBeenCalledTimes(1);
  });
  it('accepts a valid CREATE acknowledgment arriving after five seconds', async () => {
    jest.useFakeTimers();
    stall = true;
    const result = synthetic().createOwnedDisposableNetwork(socket, network);
    jest.advanceTimersByTime(5001);
    const callback = http.mock.calls[0][1] as (message: unknown) => void;
    const response = Object.assign(new EventEmitter(), {
      statusCode: 201,
      headers: { 'content-type': 'application/json' },
      complete: true,
      destroy: jest.fn(),
    });
    callback(response);
    response.emit(
      'data',
      Buffer.from(JSON.stringify({ Id: 'd'.repeat(64), Warning: '' })),
    );
    response.emit('end');
    expect(await result).toMatchObject({ ok: true });
    expect(http).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
  it('reports only a bounded reason for an invalid CREATE response', async () => {
    headers = { 'content-type': 'text/plain' };
    const diagnostic = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    expect(
      await synthetic().createOwnedDisposableNetwork(socket, network),
    ).toMatchObject({ ok: false, code: 'OUTCOME_UNKNOWN' });
    expect(diagnostic).toHaveBeenCalledWith(
      'B5_NETWORK_CREATE_DIAGNOSTIC RESPONSE_HEADERS\n',
    );
    expect(diagnostic.mock.calls.join('')).not.toContain(nonce);
  });
  it('imports without requests or environment value reads', () => {
    jest.isolateModules(() => {
      jest.requireActual('./docker-engine-mutations');
    });
    expect(http).not.toHaveBeenCalled();
  });
});
