import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { performance } from 'node:perf_hooks';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  request,
  type ClientRequest,
  type IncomingMessage,
  type RequestOptions,
} from 'node:http';
import {
  createDockerObservationAdapter,
  DOCKER_JSON_MAX_BYTES,
  DOCKER_REQUEST_DEADLINE_MS,
  createOwnedDockerCreationPort,
  isOwnedSqlProbeRequest,
  consumeOwnedSmokeMutation,
  runSignedPostgresSmoke,
} from './docker-engine-adapter';
import { encodeOwnershipMarkerArchive } from './docker-inspection';
import { PROVISIONAL_POSTGRES_PROFILE as profile } from './postgres-image-profile';

jest.mock('node:http', () => ({ request: jest.fn() }));
const mockedRequest = jest.mocked(request);

// Synthetic signing keys exist ONLY in this mocked VM; reviewed pins stay in source.
function signedFixture(
  options: {
    invalidKey?: boolean;
    missingKey?: boolean;
    reviewedPins?: boolean;
    failureStage?: 'PRE_CREATE' | 'CREATE' | 'EXTERNAL' | 'SQL' | 'CLEANUP';
    protocol?: 'VALID' | 'UNSIGNED' | 'REPLAY' | 'ORPHAN';
  } = {},
) {
  const pair = generateKeyPairSync('ed25519');
  const der = pair.publicKey.export({ format: 'der', type: 'spki' });
  const fingerprint = createHash('sha256').update(der).digest('hex');
  let wall = 1800000000000,
    mono = 100;
  const filename = join(__dirname, 'docker-engine-adapter.ts');
  let source = readFileSync(filename, 'utf8');
  if (options.failureStage) {
    source =
      source.replace(
        'function buildOwnedDockerCreationPort(',
        'function unusedCreationPort(',
      ) +
      `
      function buildOwnedDockerCreationPort() {
        const scenario = '${options.failureStage}';
        const port = {
          createStoppedAndInspect: async () => {
            if (scenario !== 'PRE_CREATE') smokeCreateCalls.get(port).reached = true;
            return ['PRE_CREATE','CREATE'].includes(scenario) ? {ok:false,code:'DOCKER_REJECTED'} : {ok:true,receipt:{}};
          },
          consumeCreatedReceipt: () => ({ok:true}),
          startAndVerifyExternal: async () => scenario === 'EXTERNAL' ? {ok:false,code:'IDENTITY_MISMATCH'} : {ok:true,receipt:{}},
          consumeExternalReceipt: () => ({ok:true}),
          verifySqlIdentity: async () => scenario === 'SQL' ? {ok:false,code:'SQL_REJECTED',substage:'BASELINE',failureKind:'REJECTED'} : {ok:true,receipt:{}},
          consumeSqlReceipt: () => ({ok:true,databaseOid:'1',bootstrapRoleOid:'2',probeRoleOid:'3'}),
          sqlStatus: () => 'SQL_VERIFIED', revoke: () => {},
          cleanupOwned: async () => {throw new Error('synthetic-sensitive-not-exported');},
        };
        smokeCreateCalls.set(port,{reached:false});
        return {ok:true,value:port};
      }
    `;
  }
  let invocations = 0;
  const stdin = Object.assign(new EventEmitter(), {
    pause: jest.fn(),
    resume: () => {
      const bytes = Buffer.from(JSON.stringify(artifact) + '\n');
      queueMicrotask(() => stdin.emit('data', bytes));
    },
  });
  let artifact: unknown;
  if (options.protocol)
    source =
      source.replace(
        'async function performSignedSmoke(',
        'async function unusedSmokeTransport(',
      ) +
      `\nasync function performSignedSmoke(approval) {
    countSmokeForTest(); return Object.freeze({ok:${options.protocol === 'ORPHAN' ? 'false' : 'true'},
    code:'${options.protocol === 'ORPHAN' ? 'ORPHANED' : 'PASS'}',smokeCase:approval.smokeCase,
    connectionAuthorized:false,migrationAuthorized:false,cleanup:{status:'${options.protocol === 'ORPHAN' ? 'ORPHANED' : 'COMPLETE'}',
    container:'${options.protocol === 'ORPHAN' ? 'UNKNOWN' : 'ABSENT_VERIFIED'}',network:'ABSENT_VERIFIED'}});
  }`;
  if (!options.reviewedPins)
    source = source
      .replace(
        /const APPROVED_SMOKE_PUBLIC_KEY_DER_HEX: string =\s*'[^']*';/,
        `const APPROVED_SMOKE_PUBLIC_KEY_DER_HEX: string = '${options.missingKey ? '' : options.invalidKey ? '00'.repeat(44) : der.toString('hex')}';`,
      )
      .replace(
        /const APPROVED_SMOKE_PUBLIC_KEY_SHA256: string =\s*'[^']*';/,
        `const APPROVED_SMOKE_PUBLIC_KEY_SHA256: string = '${options.missingKey ? '' : fingerprint}';`,
      );
  source += `\nexports.fixture = {
    perform: payload => performSignedSmoke(payload),
    key: () => smokePinnedKey(),
    challenge: () => new SmokeChallenge('HAPPY_PATH'),
    payload: c => ({version:1,purpose:'B5_DISPOSABLE_POSTGRES_SMOKE',challenge:c.challenge,
      publicKeyFingerprint:APPROVED_SMOKE_PUBLIC_KEY_SHA256,issuedAtMs:Date.now(),expiresAtMs:Date.now()+120000,
      scope:'ONE_SESSION_ONE_TARGET',smokeCase:'HAPPY_PATH',profileSha256:smokeDigest(JSON.stringify(PROVISIONAL_POSTGRES_PROFILE)),
      operations:[...SMOKE_OPERATIONS],sources:smokeInventory()}),
    authority: payload => new SmokeAdmission(payload),
    build: authority => buildOwnedDockerCreationPort(authority),
    token: (authority,session,operation,socket,payload) => {const token={};smokeMutations.set(token,{operation,socket,
      digest:smokeDigest(JSON.stringify(payload)),valid:()=>authority.operational(session)&&authority.cleanup(session)}); return token;}
  };`;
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
      __dirname,
      process: options.protocol
        ? {
            ...process,
            stdin,
            stdout: {
              write: (text: string) => {
                const bytes = Buffer.from(text.trim());
                if (options.protocol !== 'REPLAY' || artifact === undefined)
                  artifact = {
                    payloadBase64: bytes.toString('base64'),
                    signatureHex:
                      options.protocol === 'UNSIGNED'
                        ? '00'.repeat(64)
                        : sign(null, bytes, pair.privateKey).toString('hex'),
                  };
              },
            },
          }
        : process,
      countSmokeForTest: () => {
        invocations++;
      },
      Buffer,
      setTimeout,
      clearTimeout,
      Date: { now: () => wall },
      require: (id: string): unknown =>
        id === 'node:http'
          ? { request: mockedRequest }
          : id === 'node:perf_hooks'
            ? { performance: { now: () => mono } }
            : jest.requireActual(id),
    },
  );
  type Challenge = {
    challenge: string;
    consume(raw: unknown): Record<string, unknown> | undefined;
  };
  type Authority = {
    deadline: number;
    cleanupDeadline: number;
    claim(session: object): boolean;
    operational(session: object): boolean;
    cleanup(session: object): boolean;
    revoke(session: object): void;
  };
  const module = exports as typeof import('./docker-engine-adapter') & {
    fixture: {
      perform(
        payload: Record<string, unknown>,
      ): Promise<import('./docker-engine-adapter').SmokeReport>;
      key(): ReturnType<typeof generateKeyPairSync>['publicKey'];
      challenge(): Challenge;
      payload(c: Challenge): Record<string, unknown>;
      authority(payload: Record<string, unknown>): Authority;
      build(
        authority: Authority,
      ): ReturnType<typeof createOwnedDockerCreationPort>;
      token(
        authority: Authority,
        session: object,
        op: string,
        socket: string,
        payload: unknown,
      ): object;
    };
  };
  const mutationExports: object = {};
  runInNewContext(
    transpileModule(
      readFileSync(join(__dirname, 'docker-engine-mutations.ts'), 'utf8'),
      {
        compilerOptions: {
          module: ModuleKind.CommonJS,
          target: ScriptTarget.ES2022,
        },
      },
    ).outputText,
    {
      exports: mutationExports,
      process,
      Buffer,
      setTimeout,
      clearTimeout,
      require: (id: string): unknown =>
        id === './docker-engine-adapter'
          ? module
          : id === 'node:http'
            ? { request: mockedRequest }
            : jest.requireActual(id),
    },
  );
  return {
    module,
    invocationCount: () => invocations,
    mutations: mutationExports as typeof import('./docker-engine-mutations'),
    sign: (payload: unknown, text = JSON.stringify(payload)) => {
      const bytes = Buffer.from(text);
      return {
        payloadBase64: bytes.toString('base64'),
        signatureHex: sign(null, bytes, pair.privateKey).toString('hex'),
      };
    },
    advance: (milliseconds: number) => {
      wall += milliseconds;
      mono += milliseconds;
    },
  };
}

describe('B5 signed approval offline boundary', () => {
  it('loads only the rotated reviewed Ed25519 trust anchor without Docker I/O', () => {
    const count = mockedRequest.mock.calls.length;
    const f = signedFixture({ reviewedPins: true });
    const key = f.module.fixture.key();
    expect(key.asymmetricKeyType).toBe('ed25519');
    const der = key.export({ format: 'der', type: 'spki' });
    expect(der.toString('hex')).toBe(
      '302a300506032b6570032100c2ae8d135c3f80e967ca0de5c955fb60cb82784fd8e0f0b8b4687fae0ba51c40',
    );
    expect(createHash('sha256').update(der).digest('hex')).toBe(
      '7e76f4d25f2dd3d8ea7c66c0ec95c3c0423b97d58de47c7c542bf49d04d67ed9',
    );
    const source = readFileSync(
      join(__dirname, 'docker-engine-adapter.ts'),
      'utf8',
    );
    expect(source).not.toContain(
      'b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2',
    );
    expect(source).not.toContain(
      '302a300506032b6570032100c40b0276f89ed50a086a9316d194cec998af0b2b910ae29e13ffa34d76064377',
    );
    const challenge = f.module.fixture.challenge();
    const payload = f.module.fixture.payload(challenge);
    payload.publicKeyFingerprint =
      'b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2';
    expect(challenge.consume(f.sign(payload))).toBeUndefined();
    expect(mockedRequest.mock.calls).toHaveLength(count);
  });
  it('rejects an otherwise valid synthetic signature carrying the old fingerprint', () => {
    const f = signedFixture();
    const challenge = f.module.fixture.challenge();
    const payload = f.module.fixture.payload(challenge);
    payload.publicKeyFingerprint =
      'b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2';
    expect(challenge.consume(f.sign(payload))).toBeUndefined();
  });
  it('stdin protocol requires new signed challenge per case and stops after two scoped admissions', async () => {
    const f = signedFixture({ protocol: 'VALID' });
    expect(await f.module.runSignedPostgresSmoke()).toMatchObject({
      ok: true,
      smokeCase: 'HAPPY_PATH',
    });
    expect(await f.module.runSignedPostgresSmoke()).toMatchObject({
      ok: true,
      smokeCase: 'SQL_ADMISSION_FAILURE',
    });
    expect(await f.module.runSignedPostgresSmoke()).toMatchObject({
      ok: false,
      code: 'APPROVAL_DENIED',
    });
    expect(f.invocationCount()).toBe(2);
  });
  it('stdin replay and unsigned artifacts cannot dispatch a new scoped flow', async () => {
    const replay = signedFixture({ protocol: 'REPLAY' });
    expect((await replay.module.runSignedPostgresSmoke()).ok).toBe(true);
    expect(await replay.module.runSignedPostgresSmoke()).toMatchObject({
      code: 'APPROVAL_DENIED',
    });
    expect(replay.invocationCount()).toBe(1);
    const unsigned = signedFixture({ protocol: 'UNSIGNED' });
    expect(await unsigned.module.runSignedPostgresSmoke()).toMatchObject({
      code: 'APPROVAL_DENIED',
    });
    expect(unsigned.invocationCount()).toBe(0);
  });
  it('orphaned admitted flow prevents any further target admission', async () => {
    const f = signedFixture({ protocol: 'ORPHAN' });
    expect(await f.module.runSignedPostgresSmoke()).toMatchObject({
      ok: false,
      code: 'ORPHANED',
    });
    expect(await f.module.runSignedPostgresSmoke()).toMatchObject({
      code: 'APPROVAL_DENIED',
    });
    expect(f.invocationCount()).toBe(1);
  });
  it('denies unprovisioned key and caller configuration without Docker or SQL', async () => {
    const count = mockedRequest.mock.calls.length;
    const unprovisioned = signedFixture({ missingKey: true });
    expect(await unprovisioned.module.runSignedPostgresSmoke()).toMatchObject({
      ok: false,
      code: 'KEY_NOT_PROVISIONED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(await runSignedPostgresSmoke({ approved: true })).toMatchObject({
      code: 'APPROVAL_DENIED',
    });
    expect(mockedRequest.mock.calls).toHaveLength(count);
  });
  it.each([{ missingKey: true }, { invalidKey: true }])(
    'rejects missing or malformed pinned key %s',
    (options) => {
      const f = signedFixture(options),
        c = f.module.fixture.challenge();
      expect(c.consume(f.sign(f.module.fixture.payload(c)))).toBeUndefined();
    },
  );
  it('verifies exact Ed25519 bytes and burns the challenge against replay', () => {
    const f = signedFixture(),
      c = f.module.fixture.challenge(),
      payload = f.module.fixture.payload(c);
    const artifact = f.sign(payload);
    expect(c.consume(artifact)).toEqual(payload);
    expect(c.consume(artifact)).toBeUndefined();
    expect(f.module.fixture.challenge().consume(artifact)).toBeUndefined();
  });
  it.each([
    'missing-signature',
    'unknown-envelope',
    'wrong-signer',
    'wrong-source-hash',
  ])('rejects artifact boundary %s', (variant) => {
    const f = signedFixture(),
      c = f.module.fixture.challenge(),
      payload = f.module.fixture.payload(c);
    if (variant === 'wrong-source-hash') {
      const sources = payload.sources as { path: string; sha256: string }[];
      sources[0].sha256 = '0'.repeat(64);
    }
    const raw: Record<string, unknown> =
      variant === 'wrong-signer'
        ? signedFixture().sign(payload)
        : f.sign(payload);
    if (variant === 'missing-signature') delete raw.signatureHex;
    if (variant === 'unknown-envelope') raw.approved = true;
    expect(c.consume(raw)).toBeUndefined();
  });
  it.each([
    'challenge',
    'publicKeyFingerprint',
    'profileSha256',
    'sources',
    'operations',
    'scope',
    'smokeCase',
    'expiresAtMs',
    'issuedAtMs',
    'unknown',
    'missing',
  ])('rejects signed payload mismatch %s', (field) => {
    const f = signedFixture(),
      c = f.module.fixture.challenge(),
      payload = f.module.fixture.payload(c);
    if (field === 'unknown') payload.secret = 'forbidden';
    else if (field === 'missing') delete payload.scope;
    else if (field === 'sources') payload.sources = [];
    else if (field === 'operations') payload.operations = ['PRUNE'];
    else if (field === 'expiresAtMs') payload.expiresAtMs = 0;
    else if (field === 'issuedAtMs') payload.issuedAtMs = 1900000000000;
    else payload[field] = 'forged';
    expect(c.consume(f.sign(payload))).toBeUndefined();
  });
  it('rejects bad signature, duplicate JSON keys and elapsed challenge', () => {
    for (const variant of ['signature', 'duplicate', 'expired']) {
      const f = signedFixture(),
        c = f.module.fixture.challenge(),
        payload = f.module.fixture.payload(c);
      let artifact = f.sign(payload);
      if (variant === 'signature') artifact.signatureHex = '00'.repeat(64);
      if (variant === 'duplicate')
        artifact = f.sign(
          payload,
          JSON.stringify(payload).replace('{', '{"version":1,'),
        );
      if (variant === 'expired') f.advance(60000);
      expect(c.consume(artifact)).toBeUndefined();
    }
  });
  it('admits one session; independent cleanup survives revoke but not grace expiry', () => {
    const f = signedFixture(),
      c = f.module.fixture.challenge(),
      payload = c.consume(f.sign(f.module.fixture.payload(c)))!;
    const authority = f.module.fixture.authority(payload),
      session = {};
    expect(authority.claim(session)).toBe(true);
    expect(authority.claim({})).toBe(false);
    expect(authority.cleanup({})).toBe(false);
    const deadline = authority.deadline;
    authority.revoke(session);
    expect(authority.operational(session)).toBe(false);
    f.advance(120001);
    expect(authority.cleanup(session)).toBe(true);
    expect(authority.deadline).toBe(deadline);
    f.advance(59999);
    expect(authority.cleanup(session)).toBe(false);
  });
  it('refuses before CREATE when cleanup cannot be authorized', () => {
    const f = signedFixture(),
      c = f.module.fixture.challenge(),
      payload = c.consume(f.sign(f.module.fixture.payload(c)))!;
    const authority = f.module.fixture.authority(payload);
    authority.cleanup = () => false;
    const count = mockedRequest.mock.calls.length;
    expect(f.module.fixture.build(authority)).toMatchObject({ ok: false });
    expect(mockedRequest.mock.calls).toHaveLength(count);
  });
  it('binds mutation to exact operation, socket, payload and one-time membership', () => {
    const f = signedFixture(),
      c = f.module.fixture.challenge(),
      payload = c.consume(f.sign(f.module.fixture.payload(c)))!;
    const authority = f.module.fixture.authority(payload),
      session = {};
    expect(authority.claim(session)).toBe(true);
    const token = f.module.fixture.token(
      authority,
      session,
      'START',
      'fixed',
      'owned-id',
    );
    expect(
      f.module.consumeOwnedSmokeMutation(token, 'START', 'fixed', 'owned-id'),
    ).toBe(true);
    expect(
      f.module.consumeOwnedSmokeMutation(token, 'START', 'fixed', 'owned-id'),
    ).toBe(false);
    for (const args of [
      ['MARKER', 'fixed', 'owned-id'],
      ['START', 'remote', 'owned-id'],
      ['START', 'fixed', 'other-id'],
    ]) {
      const t = f.module.fixture.token(
        authority,
        session,
        'START',
        'fixed',
        'owned-id',
      );
      expect(
        f.module.consumeOwnedSmokeMutation(
          t,
          ...(args as [string, string, string]),
        ),
      ).toBe(false);
    }
    authority.revoke(session);
    expect(
      f.module.consumeOwnedSmokeMutation(
        f.module.fixture.token(
          authority,
          session,
          'START',
          'fixed',
          'owned-id',
        ),
        'START',
        'fixed',
        'owned-id',
      ),
    ).toBe(false);
    expect(consumeOwnedSmokeMutation({}, 'START', 'fixed', 'owned-id')).toBe(
      false,
    );
  });
  it('a validated signed session dispatches exactly the four reviewed fixed mutations', async () => {
    calls.length = 0;
    responsePlan.length = 0;
    requests.length = 0;
    installTransport();
    const f = signedFixture(),
      c = f.module.fixture.challenge();
    const payload = c.consume(f.sign(f.module.fixture.payload(c)))!;
    const authority = f.module.fixture.authority(payload),
      session = {};
    expect(authority.claim(session)).toBe(true);
    const socket =
      process.platform === 'win32'
        ? '\\\\.\\pipe\\docker_engine'
        : '/var/run/docker.sock';
    const nonce = 'a'.repeat(64),
      id = 'b'.repeat(64);
    const network = { name: 'agent_signed', sessionNonce: nonce };
    const container = {
      networkId: id,
      sessionNonce: nonce,
      database: 'agent_test',
      user: 'agent_user',
      password: 'c'.repeat(64),
    };
    const marker = {
      kind: 'agent-disposable-target-v1',
      sessionNonce: nonce,
      token: 'd'.repeat(64),
      containerId: id,
      database: 'agent_test',
      user: 'agent_user',
    };
    responsePlan.push({
      status: 201,
      body: Buffer.from(JSON.stringify({ Id: id, Warning: '' })),
    });
    expect(
      (
        await f.mutations.createOwnedDisposableNetwork(
          socket,
          network,
          f.module.fixture.token(
            authority,
            session,
            'NETWORK_CREATE',
            socket,
            network,
          ),
        )
      ).ok,
    ).toBe(true);
    responsePlan.push({
      status: 201,
      body: Buffer.from(JSON.stringify({ Id: id, Warnings: [] })),
    });
    expect(
      (
        await f.mutations.createOwnedStoppedContainer(
          socket,
          container,
          f.module.fixture.token(
            authority,
            session,
            'CONTAINER_CREATE',
            socket,
            container,
          ),
        )
      ).ok,
    ).toBe(true);
    responsePlan.push({ status: 204, body: Buffer.alloc(0) });
    const start = f.module.fixture.token(
      authority,
      session,
      'START',
      socket,
      id,
    );
    expect((await f.mutations.startOwnedContainer(socket, id, start)).ok).toBe(
      true,
    );
    expect((await f.mutations.startOwnedContainer(socket, id, start)).ok).toBe(
      false,
    );
    responsePlan.push({ status: 200, body: Buffer.alloc(0) });
    expect(
      (
        await f.mutations.writeOwnedMarker(
          socket,
          marker,
          f.module.fixture.token(authority, session, 'MARKER', socket, marker),
        )
      ).ok,
    ).toBe(true);
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ['POST', '/v1.48/networks/create'],
      ['POST', '/v1.48/containers/create'],
      ['POST', `/v1.48/containers/${id}/start`],
      [
        'PUT',
        `/v1.48/containers/${id}/archive?path=%2Ftmp&noOverwriteDirNonDir=1`,
      ],
    ]);
    const cross = f.module.fixture.token(authority, {}, 'START', socket, id);
    expect((await f.mutations.startOwnedContainer(socket, id, cross)).ok).toBe(
      false,
    );
    f.advance(120001);
    const expired = f.module.fixture.token(
      authority,
      session,
      'START',
      socket,
      id,
    );
    expect(
      (await f.mutations.startOwnedContainer(socket, id, expired)).ok,
    ).toBe(false);
    expect(calls).toHaveLength(4);
  });
});
describe('B4 SQL owner boundary', () => {
  it.each([
    undefined,
    null,
    {},
    { verified: true },
    { database: 'business', port: 5432 },
    Object.freeze({}),
  ])('rejects forged SQL request membership %s', (input) => {
    expect(isOwnedSqlProbeRequest(input)).toBe(false);
  });
  it('keeps SQL verification closed in production and rejects caller config', async () => {
    const created = createOwnedDockerCreationPort();
    if (!created.ok) throw new Error('Pure port construction failed');
    const count = mockedRequest.mock.calls.length;
    expect(await created.value.verifySqlIdentity()).toEqual({
      ok: false,
      code: 'SQL_REJECTED',
      substage: 'ADMISSION',
      failureKind: 'REJECTED',
    });
    expect(await created.value.verifySqlIdentity({ verified: true })).toEqual({
      ok: false,
      code: 'SQL_REJECTED',
      substage: 'ADMISSION',
      failureKind: 'REJECTED',
    });
    expect(created.value.consumeSqlReceipt({})).toEqual({
      ok: false,
      code: 'SQL_REJECTED',
    });
    expect(created.value.sqlStatus()).toBe('NOT_VERIFIED');
    expect(mockedRequest.mock.calls).toHaveLength(count);
  });
});
const engine = {
  Version: '28.0.0',
  ApiVersion: '1.48',
  MinAPIVersion: '1.24',
  Os: 'linux',
  Arch: 'amd64',
};
const calls: RequestOptions[] = [];
const responsePlan: {
  status?: number;
  type?: string;
  encoding?: string;
  length?: string;
  body?: Buffer;
  complete?: boolean;
  event?: 'aborted' | 'error' | 'close';
  throw?: boolean;
  stall?: boolean;
  streamStall?: boolean;
}[] = [];
const requests: (EventEmitter & { end: jest.Mock; destroy: jest.Mock })[] = [];
function installTransport(): void {
  mockedRequest.mockImplementation((...args: unknown[]) => {
    const [options, callback] = args;
    calls.push(options as RequestOptions);
    const req = Object.assign(new EventEmitter(), {
      end: jest.fn(),
      destroy: jest.fn(),
    });
    requests.push(req);
    const plan = responsePlan.shift() ?? {
      body: Buffer.from(JSON.stringify(engine)),
    };
    if (plan.throw)
      throw Object.assign(new Error('postgres://raw-secret'), {
        toString: () => {
          throw new Error('Must not stringify');
        },
      });
    req.end.mockImplementation(() => {
      if (plan.stall) return;
      const message = Object.assign(new EventEmitter(), {
        statusCode: plan.status ?? 200,
        headers: {
          'content-type': plan.type ?? 'application/json',
          ...(plan.encoding ? { 'content-encoding': plan.encoding } : {}),
          ...(plan.length ? { 'content-length': plan.length } : {}),
        },
        complete: plan.complete ?? true,
        destroy: jest.fn(),
      });
      if (typeof callback !== 'function')
        throw new Error('Missing mock callback');
      const receive = callback as (message: IncomingMessage) => void;
      receive(message as unknown as IncomingMessage);
      if (plan.event === 'error')
        message.emit('error', new Error('raw-secret'));
      else if (plan.event) message.emit(plan.event);
      else {
        if (plan.body) message.emit('data', plan.body);
        if (plan.streamStall) return;
        message.emit('end');
        message.emit('close');
      }
    });
    return req as unknown as ClientRequest;
  });
}
function adapter() {
  const result = createDockerObservationAdapter();
  if (!result.ok) throw new Error('Synthetic adapter unavailable');
  return result.value;
}
function record() {
  return {
    sessionNonce: 'a'.repeat(64),
    containerId: 'b'.repeat(64),
    imageId: profile.image.platformManifestDigest,
    networkId: 'd'.repeat(64),
    database: 'agent_test',
    user: 'agent_user',
    markerToken: 'e'.repeat(64),
    host: '127.0.0.1',
    port: 54321,
    dataDirectory: '/var/lib/postgresql/data',
    environment: [
      'PGDATA',
      'POSTGRES_DB',
      'POSTGRES_USER',
      'POSTGRES_PASSWORD',
    ].map((name) => ({ name, valueDigest: 'f'.repeat(64) })),
  };
}
describe('fixed local Docker observation adapter with mocked HTTP only', () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    process.env = { ...originalEnv };
    for (const key of [
      'DOCKER_HOST',
      'DOCKER_CONTEXT',
      'DOCKER_CONFIG',
      'DOCKER_TLS_VERIFY',
      'DOCKER_CERT_PATH',
      'DOCKER_API_VERSION',
    ])
      delete process.env[key];
    calls.length = 0;
    requests.length = 0;
    responsePlan.length = 0;
    mockedRequest.mockReset();
    installTransport();
  });
  afterEach(() => {
    process.env = originalEnv;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
  it('constructs/imports without requests and exposes only ten fixed observations', () => {
    const instance = adapter();
    expect(Object.keys(instance).sort()).toEqual(
      [
        'inspectCreatedContainer',
        'captureInitialDaemonIdentity',
        'inspectLifecycleContainer',
        'inspectEmptyOwnedNetwork',
        'getInfo',
        'getVersion',
        'inspectContainer',
        'inspectNetwork',
        'inspectProfileImage',
        'readOwnershipMarker',
      ].sort(),
    );
    expect(Object.isFrozen(instance)).toBe(true);
    expect(mockedRequest).not.toHaveBeenCalled();
    jest.isolateModules(() => {
      expect(() => {
        jest.requireActual<typeof import('./docker-engine-adapter')>(
          './docker-engine-adapter',
        );
      }).not.toThrow();
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('uses a fixed local socket without remote/proxy/credentials options', async () => {
    expect(await adapter().getVersion()).toMatchObject({
      ok: true,
      connectionAuthorized: false,
    });
    expect(calls).toEqual([
      {
        socketPath:
          process.platform === 'win32'
            ? '\\\\.\\pipe\\docker_engine'
            : '/var/run/docker.sock',
        path: '/version',
        method: 'GET',
        agent: false,
        headers: { Accept: 'application/json' },
      },
    ]);
  });
  it.each([
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'DOCKER_CONFIG',
    'DOCKER_TLS_VERIFY',
    'DOCKER_CERT_PATH',
    'DOCKER_API_VERSION',
    'docker_host',
  ])('rejects inherited %s without reading its value', (key) => {
    process.env[key] = 'postgres://raw-secret';
    expect(createDockerObservationAdapter()).toEqual({
      ok: false,
      code: 'ENVIRONMENT_CONTAMINATION',
      connectionAuthorized: false,
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it.each([
    {},
    { socketPath: '/evil' },
    { host: 'localhost' },
    { DOCKER_HOST: 'remote' },
    { verified: true },
    null,
    'docker://remote',
  ])('rejects caller transport override %s', (input) => {
    expect(createDockerObservationAdapter(input)).toMatchObject({
      ok: false,
      code: 'INVALID_REQUEST',
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('checks environment contamination again before every observation', async () => {
    const instance = adapter();
    process.env.DOCKER_HOST = 'secret';
    expect(await instance.getVersion()).toMatchObject({
      code: 'ENVIRONMENT_CONTAMINATION',
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('rejects unsupported operating systems', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!descriptor) throw new Error('Missing platform descriptor');
    try {
      Object.defineProperty(process, 'platform', {
        ...descriptor,
        value: 'darwin',
      });
      expect(createDockerObservationAdapter()).toMatchObject({
        code: 'UNSUPPORTED_PLATFORM',
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  });
  it.each([
    'b',
    'b'.repeat(63),
    'B'.repeat(64),
    '../containers/id',
    'x'.repeat(64),
    `${'b'.repeat(64)}?x=1`,
    null,
    1,
  ])('rejects route injection/invalid marker ID %s before HTTP', async (id) => {
    expect(await adapter().readOwnershipMarker(id)).toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('rejects invalid network/container/info expectations before HTTP', async () => {
    expect(
      await adapter().inspectContainer({ record: record(), createdAt: 'bad' }),
    ).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(
      await adapter().inspectNetwork({ ...record(), networkId: '../evil' }),
    ).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await adapter().getInfo('../info')).toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it.each([
    [
      'image',
      `/v1.48/images/postgres@${profile.image.platformManifestDigest}/json`,
    ],
    ['network', `/v1.48/networks/${'d'.repeat(64)}`],
    ['container', `/v1.48/containers/${'b'.repeat(64)}/json`],
    ['info', '/v1.48/info'],
  ])(
    'uses exact %s route and requires version preflight',
    async (kind, path) => {
      responsePlan.push(
        { body: Buffer.from(JSON.stringify(engine)) },
        { body: Buffer.from('{}') },
      );
      const instance = adapter();
      const result =
        kind === 'image'
          ? await instance.inspectProfileImage()
          : kind === 'network'
            ? await instance.inspectNetwork(record())
            : kind === 'container'
              ? await instance.inspectContainer({
                  record: record(),
                  createdAt: '2026-10-11T00:00:00Z',
                })
              : await instance.getInfo('daemon-id');
      expect(result.ok).toBe(false);
      expect(calls.map((call) => call.path)).toEqual(['/version', path]);
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    },
  );
  it('reads only fixed marker archive path and returns strict sanitized marker', async () => {
    const expected = record();
    const marker = {
      kind: 'agent-disposable-target-v1',
      sessionNonce: expected.sessionNonce,
      containerId: expected.containerId,
      token: expected.markerToken,
      database: expected.database,
      user: expected.user,
    };
    const encoded = encodeOwnershipMarkerArchive(marker);
    if (!encoded.ok) throw new Error('Invalid fixture');
    responsePlan.push(
      { body: Buffer.from(JSON.stringify(engine)) },
      { type: 'application/x-tar', body: encoded.value },
    );
    expect(await adapter().readOwnershipMarker(expected.containerId)).toEqual({
      ok: true,
      value: marker,
      connectionAuthorized: false,
    });
    expect(calls[1].path).toBe(
      `/v1.48/containers/${expected.containerId}/archive?path=%2Ftmp%2Fvector-agent-ownership.json`,
    );
  });
  it('unsupported Engine/API blocks versioned requests without fallback', async () => {
    responsePlan.push({
      body: Buffer.from(JSON.stringify({ ...engine, ApiVersion: '1.47' })),
    });
    expect(await adapter().inspectProfileImage()).toMatchObject({
      code: 'UNSUPPORTED_API',
    });
    expect(calls.map((call) => call.path)).toEqual(['/version']);
  });
  it.each([201, 299])(
    'accepts 2xx %i only with validated response',
    async (status) => {
      responsePlan.push({ status, body: Buffer.from(JSON.stringify(engine)) });
      expect((await adapter().getVersion()).ok).toBe(true);
    },
  );
  it.each([301, 302, 400, 401, 404, 429, 500, 503])(
    'rejects HTTP %i without redirect or raw error payload',
    async (status) => {
      responsePlan.push({ status, body: Buffer.from('raw-secret') });
      expect(await adapter().getVersion()).toEqual({
        ok: false,
        code: 'HTTP_STATUS',
        connectionAuthorized: false,
      });
      expect(calls).toHaveLength(1);
    },
  );
  it.each([
    [{ body: Buffer.from('raw-secret') }, 'MALFORMED_JSON'],
    [{ body: Buffer.from([255]) }, 'MALFORMED_JSON'],
    [{ body: Buffer.from('{}') }, 'RESPONSE_INVALID'],
    [{ type: 'text/html' }, 'RESPONSE_INVALID'],
    [{ encoding: 'gzip' }, 'RESPONSE_INVALID'],
    [{ length: 'NaN' }, 'RESPONSE_INVALID'],
    [{ length: '001' }, 'RESPONSE_INVALID'],
    [{ length: String(DOCKER_JSON_MAX_BYTES + 1) }, 'BODY_TOO_LARGE'],
    [{ body: Buffer.alloc(DOCKER_JSON_MAX_BYTES + 1) }, 'BODY_TOO_LARGE'],
    [{ body: Buffer.from('{}'), length: '20' }, 'BODY_TRUNCATED'],
    [{ body: Buffer.from('{}'), complete: false }, 'BODY_TRUNCATED'],
    [{ event: 'aborted' }, 'BODY_TRUNCATED'],
    [{ event: 'close' }, 'BODY_TRUNCATED'],
    [{ event: 'error' }, 'TRANSPORT_ERROR'],
    [{ throw: true }, 'TRANSPORT_ERROR'],
  ])('classifies bounded response failure %s', async (plan, code) => {
    responsePlan.push(plan as (typeof responsePlan)[number]);
    const result = await adapter().getVersion();
    expect(result).toEqual({ ok: false, code, connectionAuthorized: false });
    expect(JSON.stringify(result)).not.toContain('raw-secret');
    expect(calls).toHaveLength(1);
  });
  it('bounds archive before parsing', async () => {
    responsePlan.push(
      { body: Buffer.from(JSON.stringify(engine)) },
      { type: 'application/x-tar', body: Buffer.alloc(16385) },
    );
    expect(await adapter().readOwnershipMarker('b'.repeat(64))).toMatchObject({
      code: 'BODY_TOO_LARGE',
    });
  });
  it('enforces total wall-clock deadline without relying on socket idle timeout', async () => {
    jest.useFakeTimers();
    responsePlan.push({ stall: true });
    const pending = adapter().getVersion();
    jest.advanceTimersByTime(DOCKER_REQUEST_DEADLINE_MS - 1);
    expect(requests[0].destroy).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(await pending).toEqual({
      ok: false,
      code: 'TIMEOUT',
      connectionAuthorized: false,
    });
    expect(requests[0].destroy).toHaveBeenCalledTimes(1);
    requests[0].emit('error', new Error('late-secret'));
    expect(jest.getTimerCount()).toBe(0);
    expect(calls).toHaveLength(1);
  });
  it('bounds a stalled response after receiving partial bytes', async () => {
    jest.useFakeTimers();
    responsePlan.push({ body: Buffer.from('{'), streamStall: true });
    const pending = adapter().getVersion();
    jest.advanceTimersByTime(5000);
    expect(await pending).toMatchObject({ code: 'TIMEOUT' });
    expect(jest.getTimerCount()).toBe(0);
  });
  it('counts serialized UTF8 bytes, accepts exact cap and refuses cap+1', async () => {
    const json = Buffer.from(JSON.stringify(engine));
    responsePlan.push({
      body: Buffer.concat([
        json,
        Buffer.alloc(DOCKER_JSON_MAX_BYTES - json.length, 32),
      ]),
    });
    expect((await adapter().getVersion()).ok).toBe(true);
    responsePlan.push({
      body: Buffer.from(
        JSON.stringify({
          ...engine,
          ignored: '界'.repeat(Math.ceil(DOCKER_JSON_MAX_BYTES / 3)),
        }),
      ),
    });
    expect(await adapter().getVersion()).toMatchObject({
      code: 'BODY_TOO_LARGE',
    });
  });
  it('redacts request errors without stringification or fallback', async () => {
    responsePlan.push({ stall: true });
    const pending = adapter().getVersion();
    requests[0].emit('error', new Error('password=raw-secret'));
    expect(await pending).toEqual({
      ok: false,
      code: 'TRANSPORT_ERROR',
      connectionAuthorized: false,
    });
    expect(calls).toHaveLength(1);
  });
  it('imports without reading database, provider or Docker secrets', () => {
    const original = process.env;
    const secretReads = jest.fn();
    try {
      process.env = new Proxy(original, {
        get(target, key) {
          if (typeof key !== 'string') return undefined;
          if (
            /^(DATABASE_URL|DB_|PG|POSTGRES|DOCKER|OPENROUTER)|SECRET|PASSWORD/.test(
              key,
            )
          ) {
            secretReads(key);
            throw new Error('Secret access forbidden');
          }
          return target[key];
        },
      });
      jest.isolateModules(() => {
        jest.requireActual<typeof import('./docker-engine-adapter')>(
          './docker-engine-adapter',
        );
      });
      expect(secretReads).not.toHaveBeenCalled();
      expect(mockedRequest).not.toHaveBeenCalled();
    } finally {
      process.env = original;
    }
  });
  const info = {
    ID: 'daemon-initial',
    OSType: 'linux',
    Architecture: 'x86_64',
    ServerVersion: '28.0.0',
    Swarm: { LocalNodeState: 'inactive' },
  };
  function enqueue(...values: unknown[]) {
    for (const value of values)
      responsePlan.push({ body: Buffer.from(JSON.stringify(value)) });
  }
  async function captured() {
    const instance = adapter();
    enqueue(engine, info);
    expect(await instance.captureInitialDaemonIdentity()).toMatchObject({
      ok: true,
      connectionAuthorized: false,
      value: { daemonId: info.ID, daemonBootInstance: 'UNVERIFIED' },
    });
    return instance;
  }
  function ownedFixture(
    phase: 'STOPPED_BEFORE_START' | 'RUNNING' | 'STOPPED_AFTER_STOP',
  ) {
    const env = {
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/17/bin',
      GOSU_VERSION: '1.19',
      LANG: 'en_US.utf8',
      PG_MAJOR: '17',
      PG_VERSION: '17.11-1.pgdg12+2',
      PGDATA: '/var/lib/postgresql/data',
      POSTGRES_DB: 'agent_test',
      POSTGRES_USER: 'agent_user',
      POSTGRES_PASSWORD: 'synthetic-only',
    };
    const identity = {
      ...record(),
      environment: Object.entries(env).map(([name, value]) => ({
        name,
        valueDigest: createHash('sha256').update(value).digest('hex'),
      })),
    };
    const createdAt = '2026-10-11T00:00:00.000Z';
    const boot = {
      startedAt: '2026-10-11T00:00:01.000Z',
      pid: 123,
      restartCount: 0,
    };
    const labels = {
      'vector.agent.owner': 'agent-postgres-test-session-v1',
      'vector.agent.session': identity.sessionNonce,
      'vector.agent.disposable': 'true',
    };
    const mount = {
      Type: 'tmpfs',
      Source: '',
      Destination: env.PGDATA,
      Mode: '',
      RW: true,
      Propagation: '',
    };
    const raw = {
      Id: identity.containerId,
      Image: identity.imageId,
      Created: createdAt,
      RestartCount: 0,
      Path: 'docker-entrypoint.sh',
      Args: ['postgres'],
      State: {
        Status:
          phase === 'RUNNING'
            ? 'running'
            : phase === 'STOPPED_BEFORE_START'
              ? 'created'
              : 'exited',
        Running: phase === 'RUNNING',
        Paused: false,
        Restarting: false,
        OOMKilled: false,
        Dead: false,
        Pid: phase === 'RUNNING' ? 123 : 0,
        ExitCode: 0,
        Error: '',
        StartedAt:
          phase === 'STOPPED_BEFORE_START'
            ? '0001-01-01T00:00:00Z'
            : boot.startedAt,
        FinishedAt:
          phase === 'STOPPED_AFTER_STOP'
            ? '2026-10-11T00:00:02.000Z'
            : '0001-01-01T00:00:00Z',
      },
      Config: {
        User: '',
        Env: Object.entries(env).map(([key, value]) => key + '=' + value),
        Entrypoint: ['docker-entrypoint.sh'],
        Cmd: ['postgres'],
        WorkingDir: '',
        Volumes: { [env.PGDATA]: {} },
        ExposedPorts: { '5432/tcp': {} },
        StopSignal: 'SIGINT',
        Labels: labels,
        Image: profile.image.pullReference,
        Hostname: identity.containerId.slice(0, 12),
        AttachStdout: true,
        AttachStderr: true,
      },
      HostConfig: {
        Binds: null,
        Mounts: [
          {
            Type: 'tmpfs',
            Target: env.PGDATA,
            Source: '',
            ReadOnly: false,
            TmpfsOptions: { SizeBytes: 536870912 },
          },
        ],
        VolumesFrom: null,
        Privileged: false,
        CapAdd: null,
        Devices: [],
        PidMode: '',
        IpcMode: 'private',
        NetworkMode: identity.networkId,
        RestartPolicy: { Name: 'no', MaximumRetryCount: 0 },
        ExtraHosts: null,
        PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
        PublishAllPorts: false,
        ReadonlyRootfs: false,
        AutoRemove: false,
        Memory: 2147483648,
        NanoCpus: 1000000000,
        PidsLimit: 128,
      },
      Mounts: phase === 'STOPPED_BEFORE_START' ? [] : [mount],
      NetworkSettings: {
        Ports:
          phase === 'RUNNING'
            ? { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '54321' }] }
            : { '5432/tcp': null },
        Networks: { owned: { NetworkID: identity.networkId } },
      },
    };
    const expected =
      phase === 'STOPPED_AFTER_STOP'
        ? { phase, record: identity, createdAt, boot }
        : { phase, record: { ...identity, port: null }, createdAt };
    const network = {
      Id: identity.networkId,
      Driver: 'bridge',
      Scope: 'local',
      Internal: false,
      Labels: labels,
      Attachable: false,
      Ingress: false,
      ConfigOnly: false,
      EnableIPv6: false,
      Options: {},
      Containers: {},
      IPAM: {
        Driver: 'default',
        Options: {},
        Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.28.0.1' }],
      },
    };
    return {
      raw,
      expected,
      network,
      networkExpected: {
        networkId: identity.networkId,
        sessionNonce: identity.sessionNonce,
      },
    };
  }
  it.each([
    null,
    'daemon-id',
    { expectedDaemonId: 'daemon-initial' },
    info,
    { verified: true },
  ])('rejects caller-created initial identity before HTTP', async (input) => {
    expect(await adapter().captureInitialDaemonIdentity(input)).toMatchObject({
      code: 'INVALID_REQUEST',
      connectionAuthorized: false,
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('captures exclusively from fixed version/info routes, without exposing boot proof', async () => {
    const instance = await captured();
    expect(calls.map((call) => call.path)).toEqual(['/version', '/v1.48/info']);
    enqueue(engine, info);
    expect(await instance.captureInitialDaemonIdentity()).toMatchObject({
      ok: true,
    });
    expect(calls.map((call) => call.path)).toEqual([
      '/version',
      '/v1.48/info',
      '/version',
      '/v1.48/info',
    ]);
  });
  it('shares one initial capture among concurrent callers', async () => {
    const instance = adapter();
    enqueue(engine, info);
    const results = await Promise.all([
      instance.captureInitialDaemonIdentity(),
      instance.captureInitialDaemonIdentity(),
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(calls).toHaveLength(2);
  });
  it.each([
    { ...info, ID: null },
    { ...info, ID: '' },
    { ...info, OSType: 'windows' },
    { ...info, Architecture: 'arm64' },
    { ...info, ServerVersion: '27.0.0' },
    { ...info, Swarm: { LocalNodeState: 'active' } },
  ])(
    'fails closed permanently for unsupported initial identity',
    async (value) => {
      const instance = adapter();
      enqueue(engine, value);
      expect((await instance.captureInitialDaemonIdentity()).ok).toBe(false);
      const count = calls.length;
      expect((await instance.captureInitialDaemonIdentity()).ok).toBe(false);
      expect(calls).toHaveLength(count);
    },
  );
  it('rejects daemon replacement before the target request and cannot repin', async () => {
    const instance = await captured();
    enqueue(engine, { ...info, ID: 'replacement' });
    const f = ownedFixture('RUNNING');
    expect(await instance.inspectLifecycleContainer(f.expected)).toMatchObject({
      code: 'CONTAINER_MISMATCH',
    });
    expect(calls.map((call) => call.path)).not.toContain(
      '/v1.48/containers/' + record().containerId + '/json',
    );
    const count = calls.length;
    expect((await instance.captureInitialDaemonIdentity()).ok).toBe(false);
    expect((await instance.inspectProfileImage()).ok).toBe(false);
    expect(calls).toHaveLength(count);
  });
  it.each(['STOPPED_BEFORE_START', 'RUNNING', 'STOPPED_AFTER_STOP'] as const)(
    'observes %s only after pinning and fresh daemon comparison',
    async (phase) => {
      const instance = await captured();
      const f = ownedFixture(phase);
      enqueue(engine, info, f.raw);
      expect(
        await instance.inspectLifecycleContainer(f.expected),
      ).toMatchObject({
        ok: true,
        connectionAuthorized: false,
        value: { phase },
      });
      expect(calls.slice(2).map((call) => call.path)).toEqual([
        '/version',
        '/v1.48/info',
        '/v1.48/containers/' + record().containerId + '/json',
      ]);
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    },
  );
  it('observes zero endpoints only on exact fixed owned network route', async () => {
    const instance = await captured();
    const f = ownedFixture('RUNNING');
    enqueue(engine, info, f.network);
    expect(
      await instance.inspectEmptyOwnedNetwork(f.networkExpected),
    ).toMatchObject({ ok: true, connectionAuthorized: false });
    expect(calls.at(-1)?.path).toBe('/v1.48/networks/' + record().networkId);
  });
  it('requires initial capture before lifecycle or empty-network requests', async () => {
    const instance = adapter();
    const f = ownedFixture('RUNNING');
    expect((await instance.inspectLifecycleContainer(f.expected)).ok).toBe(
      false,
    );
    expect(
      (await instance.inspectEmptyOwnedNetwork(f.networkExpected)).ok,
    ).toBe(false);
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it.each([
    {},
    null,
    { phase: 'STOPPED_BEFORE_START' },
    { verified: true },
    { networkId: '../evil', sessionNonce: 'a'.repeat(64) },
  ])('rejects malformed lifecycle/network input without I/O', async (value) => {
    expect((await adapter().inspectLifecycleContainer(value)).ok).toBe(false);
    expect((await adapter().inspectEmptyOwnedNetwork(value)).ok).toBe(false);
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('validates actual port, rather than accepting caller expectation or inventing a port', async () => {
    const instance = await captured();
    const f = ownedFixture('RUNNING');
    Reflect.set(f.raw.NetworkSettings, 'Ports', {});
    enqueue(engine, info, f.raw);
    expect((await instance.inspectLifecycleContainer(f.expected)).ok).toBe(
      false,
    );
  });
  it('redacts raw errors during initial capture and blocks later observations', async () => {
    const instance = adapter();
    responsePlan.push({ throw: true });
    const result = await instance.captureInitialDaemonIdentity();
    expect(result).toMatchObject({ ok: false, code: 'TRANSPORT_ERROR' });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect((await instance.inspectProfileImage()).ok).toBe(false);
  });
  it('rechecks pinned daemon before marker archive access', async () => {
    const instance = await captured();
    enqueue(engine, { ...info, ID: 'replacement' });
    expect((await instance.readOwnershipMarker(record().containerId)).ok).toBe(
      false,
    );
    expect(calls.some((call) => call.path?.includes('/archive'))).toBe(false);
  });
  it('does not allow version observations to bypass a pinned identity mismatch', async () => {
    const instance = await captured();
    enqueue(engine, { ...info, ID: 'replacement' });
    expect((await instance.getVersion()).ok).toBe(false);
    const count = calls.length;
    expect((await instance.getVersion()).ok).toBe(false);
    expect(calls).toHaveLength(count);
  });
  it('keeps current port and historical boot explicit after stop', async () => {
    const instance = await captured();
    const f = ownedFixture('STOPPED_AFTER_STOP');
    enqueue(engine, info, f.raw);
    expect(await instance.inspectLifecycleContainer(f.expected)).toMatchObject({
      value: {
        actualBinding: null,
        boot: null,
        priorRunningBoot: { pid: 123 },
      },
    });
  });
  function instrumentedCreation() {
    const source = readFileSync(
      join(__dirname, 'docker-engine-adapter.ts'),
      'utf8',
    ).replace(
      'const adapter = Object.freeze({',
      'exports.retainForTest = (response, draft) => pendingCreations.retain(observationOwner, response, draft); const adapter = Object.freeze({',
    );
    const compiled = transpileModule(source, {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        target: ScriptTarget.ES2022,
      },
    }).outputText;
    const exports: object = {};
    runInNewContext(
      compiled,
      {
        exports,
        Buffer,
        process,
        setTimeout,
        clearTimeout,
        require: (id: string): unknown =>
          id === 'node:http'
            ? { request: mockedRequest }
            : jest.requireActual(id),
      },
      { timeout: 1000 },
    );
    return exports as typeof import('./docker-engine-adapter') & {
      retainForTest(response: unknown, draft: unknown): object | undefined;
    };
  }
  async function creationFixture() {
    const module = instrumentedCreation();
    const result = module.createDockerObservationAdapter();
    if (!result.ok) throw new Error('Adapter unavailable');
    const instance = result.value;
    enqueue(engine, info);
    expect((await instance.captureInitialDaemonIdentity()).ok).toBe(true);
    const f = ownedFixture('STOPPED_BEFORE_START');
    const handle = module.retainForTest(
      { Id: f.raw.Id, Warnings: [] },
      f.expected.record,
    );
    if (!handle) throw new Error('Pending creation unavailable');
    return { module, instance, handle, f };
  }
  it.each([
    null,
    {},
    record(),
    { ...record(), port: null },
    { verified: true },
    { createdAt: '2026-10-11T00:00:00Z' },
  ])('rejects caller-forged pending record before HTTP', async (value) => {
    expect(await adapter().inspectCreatedContainer(value)).toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('captures Created from actual mocked inspect, and never grants authorization', async () => {
    const { instance, handle, f } = await creationFixture();
    enqueue(engine, info, f.raw);
    expect(await instance.inspectCreatedContainer(handle)).toMatchObject({
      ok: true,
      connectionAuthorized: false,
      value: { createdAt: f.raw.Created, containerId: f.raw.Id },
    });
    expect(calls.at(-1)?.path).toBe('/v1.48/containers/' + f.raw.Id + '/json');
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
  it('rechecks subsequent capture without replacing the pinned timestamp', async () => {
    const { instance, handle, f } = await creationFixture();
    enqueue(engine, info, f.raw);
    expect((await instance.inspectCreatedContainer(handle)).ok).toBe(true);
    enqueue(engine, info, { ...f.raw, Created: '2026-10-11T00:00:00.001Z' });
    expect(await instance.inspectCreatedContainer(handle)).toMatchObject({
      code: 'CONTAINER_MISMATCH',
    });
    const count = calls.length;
    expect((await instance.inspectCreatedContainer(handle)).ok).toBe(false);
    expect(calls).toHaveLength(count);
  });
  it('shares a single in-flight capture', async () => {
    const { instance, handle, f } = await creationFixture();
    const count = calls.length;
    enqueue(engine, info, f.raw);
    const values = await Promise.all([
      instance.inspectCreatedContainer(handle),
      instance.inspectCreatedContainer(handle),
    ]);
    expect(values.every((value) => value.ok)).toBe(true);
    expect(calls.length - count).toBe(3);
  });
  it('rejects replayed caller timestamp before later inspect', async () => {
    const { instance, handle, f } = await creationFixture();
    enqueue(engine, info, f.raw);
    await instance.inspectCreatedContainer(handle);
    const count = calls.length;
    expect(
      await instance.inspectLifecycleContainer({
        ...f.expected,
        createdAt: '2026-10-11T00:00:05Z',
      }),
    ).toMatchObject({ code: 'CONTAINER_MISMATCH' });
    expect(calls).toHaveLength(count);
  });
  it.each([undefined, null, 0, '', 'malformed'])(
    'rejects invalid captured Created %s',
    async (value) => {
      const { instance, handle, f } = await creationFixture();
      const raw: object = { ...f.raw, Created: value };
      enqueue(engine, info, raw);
      expect((await instance.inspectCreatedContainer(handle)).ok).toBe(false);
    },
  );
  it('rejects cloned, cross-adapter and cross-module pending handles', async () => {
    const { instance, handle } = await creationFixture();
    const count = calls.length;
    for (const value of [{ ...handle }, structuredClone(handle)])
      expect((await instance.inspectCreatedContainer(value)).ok).toBe(false);
    expect((await adapter().inspectCreatedContainer(handle)).ok).toBe(false);
    const other = instrumentedCreation().createDockerObservationAdapter();
    if (!other.ok) throw new Error('Unavailable');
    expect((await other.value.inspectCreatedContainer(handle)).ok).toBe(false);
    expect(calls).toHaveLength(count);
  });
  it.each([
    { Id: 'short', Warnings: [] },
    { Id: 'b'.repeat(64), Warnings: ['unknown'] },
    { Id: 'c'.repeat(64), Warnings: [] },
    { Id: 'b'.repeat(64), Warnings: [], verified: true },
  ])(
    'private synthetic producer rejects invalid create identity',
    async (response) => {
      const { module, f } = await creationFixture();
      expect(module.retainForTest(response, f.expected.record)).toBeUndefined();
    },
  );
  it('rejects stale capture without pinning it', async () => {
    const { instance, handle, f } = await creationFixture();
    const clock = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1001);
    enqueue(engine, info, f.raw);
    expect(await instance.inspectCreatedContainer(handle)).toMatchObject({
      code: 'TIMEOUT',
    });
    clock.mockRestore();
  });
  it('redacts clock failures during capture', async () => {
    const { instance, handle } = await creationFixture();
    jest.spyOn(performance, 'now').mockImplementation(() => {
      throw new Error('raw-secret');
    });
    const result = await instance.inspectCreatedContainer(handle);
    expect(result).toMatchObject({ code: 'RESPONSE_INVALID' });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('returned description mutation cannot replace the private creation pin', async () => {
    const { instance, handle, f } = await creationFixture();
    enqueue(engine, info, f.raw);
    const first = await instance.inspectCreatedContainer(handle);
    if (!first.ok) throw new Error('Rejected fixture');
    Reflect.set(first.value, 'createdAt', '2026-10-11T00:00:05Z');
    enqueue(engine, info, f.raw);
    expect(await instance.inspectCreatedContainer(handle)).toMatchObject({
      ok: true,
      value: { createdAt: f.raw.Created },
    });
  });
  it.each([-1, NaN, Infinity])(
    'rejects invalid monotonic capture time %s',
    async (time) => {
      const { instance, handle, f } = await creationFixture();
      jest.spyOn(performance, 'now').mockReturnValue(time);
      enqueue(engine, info, f.raw);
      expect((await instance.inspectCreatedContainer(handle)).ok).toBe(false);
    },
  );

  function ownedModule(allowCleanup = false) {
    const exports: object = {};
    const mutationExports: object = {};
    let entropy = 0;
    function execute(
      filename: string,
      destination: object,
      adapterModule: boolean,
    ) {
      let source = readFileSync(join(__dirname, filename), 'utf8').replace(
        'const disposableSetupAuthorized = false;',
        'const disposableSetupAuthorized = true;',
      );
      if (adapterModule && allowCleanup)
        source = source.replace(
          'const cleanupExecutionAuthorized = false;',
          'const cleanupExecutionAuthorized = true;',
        );
      if (adapterModule)
        source = source
          .replace(
            'class CleanupAdmissionBook {',
            'exports.newBookForTest = () => new CleanupAdmissionBook(Object.freeze({})); class CleanupAdmissionBook {',
          )
          .replace(
            'const port: OwnedDockerCreationPort = Object.freeze({',
            'exports.holdForTest = () => { inFlight = new Promise(() => {}); }; exports.ledgerForTest = () => [...cleanupLedger]; exports.breakCleanupBindingForTest = (key, value) => { cleanupBinding = key ? Object.freeze({...cleanupBinding, [key]: value}) : undefined; }; exports.cleanupForTest = () => ({...cleanupCandidate}); exports.materialForTest = () => material; exports.corruptMaterialForTest = (key, value) => { material = {...material, [key]: value}; }; exports.entropyForTest = () => entropyCountForTest(); const port: OwnedDockerCreationPort = Object.freeze({',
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
          entropyCountForTest: () => entropy,
          require: (id: string): unknown => {
            if (id === 'node:http') return { request: mockedRequest };
            if (id === 'node:crypto')
              return {
                createHash,
                randomBytes: (size: number) => Buffer.alloc(size, ++entropy),
              };
            if (id === './docker-engine-mutations') return mutationExports;
            return jest.requireActual(id);
          },
        },
      );
    }
    execute('docker-engine-mutations.ts', mutationExports, false);
    execute('docker-engine-adapter.ts', exports, true);
    return exports as typeof import('./docker-engine-adapter') & {
      cleanupForTest(): Record<string, string>;
      ledgerForTest(): readonly {
        version: number;
        intent: {
          operationalDeadline: number;
          cleanupDeadline: number;
          environment: readonly { name: string; valueDigest: string }[];
          markerDigest: string;
          digestRepresentation: string;
          database: string;
          user: string;
        };
        network: { id?: string; stage: string } | null;
        container: { id?: string; stage: string; createdAt?: string } | null;
        startDispatched: boolean;
        marker: string;
      }[];
      breakCleanupBindingForTest(key?: string, value?: unknown): void;
      holdForTest(): void;
      newBookForTest(): {
        observe(): boolean;
        unused(): boolean;
        reserve(action: unknown, epoch: number): object | undefined;
        consume(token: object, action: unknown, epoch: number): boolean;
      };
      materialForTest():
        | undefined
        | {
            nonce: Buffer;
            marker: Buffer;
            password: Buffer;
            database: string;
            user: string;
          };
      corruptMaterialForTest(key: string, value: unknown): void;
      entropyForTest(): number;
    };
  }
  it('bounds private future observation accounting to 32, without dispatch or authority', () => {
    const book = ownedModule().newBookForTest();
    expect(book.unused()).toBe(true);
    for (let index = 0; index < 32; index++) expect(book.observe()).toBe(true);
    expect(book.observe()).toBe(false);
    expect(book.unused()).toBe(false);
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it.each(['STOP', 'CONTAINER_REMOVE', 'NETWORK_REMOVE'])(
    'future private slot %s is one-use, nonrefundable and cross-owner safe',
    (action) => {
      const module = ownedModule();
      const book = module.newBookForTest();
      const other = module.newBookForTest();
      const token = book.reserve(action, 1)!;
      expect(Object.keys(token)).toEqual([]);
      expect(other.consume(token, action, 1)).toBe(false);
      expect(book.consume({ ...token }, action, 1)).toBe(false);
      expect(book.consume(token, action, 1)).toBe(true);
      expect(book.consume(token, action, 1)).toBe(false);
      expect(book.reserve(action, 1)).toBeUndefined();
      expect(mockedRequest).not.toHaveBeenCalled();
    },
  );
  it.each(['wrong-epoch', 'wrong-action'])(
    'invalid %s consumes accounting token without refund',
    (mode) => {
      const book = ownedModule().newBookForTest();
      const token = book.reserve('STOP', 1)!;
      expect(
        book.consume(
          token,
          mode === 'wrong-action' ? 'CONTAINER_REMOVE' : 'STOP',
          mode === 'wrong-epoch' ? 2 : 1,
        ),
      ).toBe(false);
      expect(book.consume(token, 'STOP', 1)).toBe(false);
      expect(book.reserve('STOP', 1)).toBeUndefined();
    },
  );
  it.each([null, {}, 'PRUNE', 'DELETE_ANY', undefined])(
    'rejects unsupported future mutation slot %j',
    (action) => {
      expect(ownedModule().newBookForTest().reserve(action, 0)).toBeUndefined();
      expect(mockedRequest).not.toHaveBeenCalled();
    },
  );
  it.each([-1, NaN, Infinity, 0.5])(
    'rejects invalid future accounting epoch %s',
    (epoch) => {
      expect(
        ownedModule().newBookForTest().reserve('STOP', epoch),
      ).toBeUndefined();
    },
  );
  it('operational invalid clock permanently denies cleanup, even after clock restoration', async () => {
    let now = 100;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const { port } = ownedPort();
    ownedResponses();
    await port.createStoppedAndInspect();
    now = 99;
    expect((await port.startAndVerifyExternal()).ok).toBe(false);
    now = 101;
    expect(await port.cleanupOwned()).toMatchObject({
      status: 'REFUSED',
      code: 'CLOCK_INVALID',
    });
  });
  it.each(['unsettled', 'grace-expired'])(
    'bounds independent quiescence %s without renewal',
    async (mode) => {
      let now = 100;
      jest.spyOn(performance, 'now').mockImplementation(() => now);
      jest.useFakeTimers({ doNotFake: ['performance'] });
      const { module, port } = ownedPort();
      port.tightenDeadline(200);
      ownedResponses();
      await port.createStoppedAndInspect();
      module.holdForTest();
      try {
        const cleanup = port.cleanupOwned();
        expect(port.cleanupOwned()).toBe(cleanup);
        now = mode === 'grace-expired' ? 60200 : 5100;
        await jest.advanceTimersByTimeAsync(5000);
        expect(await cleanup).toMatchObject({
          status: mode === 'grace-expired' ? 'REFUSED' : 'ORPHANED',
          code:
            mode === 'grace-expired'
              ? 'CLEANUP_EXPIRED'
              : 'IN_FLIGHT_UNSETTLED',
        });
        expect(port.cleanupOwned()).toBe(cleanup);
        expect(module.materialForTest()).toBeUndefined();
      } finally {
        jest.useRealTimers();
      }
    },
  );
  it('pins immutable nonsecret intent before first CREATE and retains complete digests after zero', async () => {
    const { module, port } = ownedPort();
    ownedResponses();
    const transport = mockedRequest.getMockImplementation()!;
    let firstLedger: ReturnType<typeof module.ledgerForTest> | undefined;
    mockedRequest.mockImplementation((...args: unknown[]) => {
      if ((args[0] as RequestOptions).path === '/v1.48/networks/create')
        firstLedger = module.ledgerForTest();
      return transport(...(args as Parameters<typeof request>));
    });
    expect((await port.createStoppedAndInspect()).ok).toBe(true);
    const proof = module.ledgerForTest().at(-1)!;
    expect(firstLedger?.at(-1)?.intent).toBe(proof.intent);
    expect(firstLedger?.at(-1)?.network?.stage).toBe('CANDIDATE_ONLY');
    expect(proof.container?.stage).toBe('CONTAINER_IDENTITY_VERIFIED');
    expect(proof.network?.stage).toBe('CREATE_ACKNOWLEDGED');
    expect(proof.marker).toBe('NOT_SENT');
    expect(
      proof.intent.cleanupDeadline - proof.intent.operationalDeadline,
    ).toBeCloseTo(60000, 6);
    expect(proof.intent.environment).toHaveLength(9);
    expect(Object.isFrozen(proof)).toBe(true);
    expect(Object.isFrozen(proof.intent)).toBe(true);
    expect(Object.isFrozen(proof.intent.environment)).toBe(true);
    expect(proof.intent.environment.every(Object.isFrozen)).toBe(true);
    const retained = module.materialForTest()!;
    port.revoke();
    for (const value of [retained.nonce, retained.marker, retained.password])
      expect(value.every((byte) => byte === 0)).toBe(true);
    expect(module.ledgerForTest().at(-1)).toBe(proof);
    const serialized = JSON.stringify(module.ledgerForTest());
    expect(serialized).not.toContain('02'.repeat(32));
    expect(serialized).not.toContain('03'.repeat(32));
    expect(serialized).not.toContain('markerToken');
    expect(serialized).not.toContain('postgres://');
    expect(proof.intent.markerDigest).toBe(
      createHash('sha256').update('02'.repeat(32), 'utf8').digest('hex'),
    );
    expect(proof.intent.digestRepresentation).toBe('TOKEN_HEX_UTF8_SHA256_V1');
    expect(await port.cleanupOwned()).toMatchObject({
      status: 'PENDING',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  });
  it.each(['network', 'container'])(
    'keeps ID-only %s response as candidate, never acknowledgment',
    async (kind) => {
      const { module, port } = ownedPort();
      ownedResponses();
      const diagnostic = jest
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
      responsePlan[kind === 'network' ? 5 : 9].body = Buffer.from(
        JSON.stringify({ Id: (kind === 'network' ? 'd' : 'b').repeat(64) }),
      );
      expect((await port.createStoppedAndInspect()).ok).toBe(false);
      expect(
        module.ledgerForTest().at(-1)?.[kind as 'network' | 'container']?.stage,
      ).toBe('CANDIDATE_ONLY');
      expect((await port.cleanupOwned()).status).toBe('ORPHANED');
      if (kind === 'network')
        expect(diagnostic).toHaveBeenCalledWith(
          'B5_NETWORK_CREATE_DIAGNOSTIC RESPONSE_SCHEMA\n',
        );
    },
  );
  it.each(['/v1.48/networks/create', '/v1.48/containers/create'])(
    'records late accepted response during revoke %s without trust revival',
    async (path) => {
      const { module, port } = ownedPort();
      ownedResponses();
      const transport = mockedRequest.getMockImplementation()!;
      mockedRequest.mockImplementation((...args: unknown[]) => {
        const req = transport(...(args as Parameters<typeof request>));
        if ((args[0] as RequestOptions).path === path) {
          const pending = requests.at(-1)!;
          const end = pending.end.getMockImplementation()!;
          pending.end.mockImplementation((...values: unknown[]) => {
            port.revoke();
            const result: unknown = end(...values);
            return result;
          });
        }
        return req;
      });
      expect((await port.createStoppedAndInspect()).ok).toBe(false);
      const proof = module.ledgerForTest().at(-1)!;
      expect(
        path.includes('networks')
          ? proof.network?.stage
          : proof.container?.stage,
      ).toBe('CREATE_ACKNOWLEDGED');
      expect(proof.container?.createdAt).toBeUndefined();
      expect(module.materialForTest()).toBeUndefined();
      expect(port.consumeCreatedReceipt({}).ok).toBe(false);
      expect((await port.cleanupOwned()).status).not.toBe('COMPLETE');
    },
  );
  it.each([
    {},
    { verified: true },
    { containerId: 'b'.repeat(64) },
    { epoch: 0 },
    null,
  ])('rejects caller cleanup proof/options %j', async (proof) => {
    const { port } = ownedPort();
    expect(await port.cleanupOwned(proof)).toMatchObject({
      status: 'REFUSED',
      code: 'INVALID_REQUEST',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('denies broken exact private binding without any cleanup dispatch', async () => {
    const { module, port } = ownedPort();
    ownedResponses();
    await port.createStoppedAndInspect();
    module.breakCleanupBindingForTest();
    const count = calls.length;
    expect(await port.cleanupOwned()).toMatchObject({
      status: 'REFUSED',
      code: 'OWNERSHIP_MISMATCH',
    });
    expect(calls).toHaveLength(count);
  });
  it.each(['session', 'operation', 'adapter', 'owner', 'port'])(
    'rejects forged/cloned/cross-owner cleanup %s association',
    async (key) => {
      const first = ownedPort();
      ownedResponses();
      await first.port.createStoppedAndInspect();
      const second = ownedPort();
      first.module.breakCleanupBindingForTest(
        key,
        key === 'port' ? second.port : Object.freeze({}),
      );
      const count = calls.length;
      expect(await first.port.cleanupOwned()).toMatchObject({
        status: 'REFUSED',
        code: 'OWNERSHIP_MISMATCH',
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
      expect(calls).toHaveLength(count);
      expect((await second.port.cleanupOwned()).status).toBe('NOT_REQUIRED');
    },
  );
  it('shares cleanup flight, leaves all future permits unissued and never completes resources', async () => {
    const { port } = ownedPort();
    ownedResponses();
    await port.createStoppedAndInspect();
    const count = calls.length;
    const first = port.cleanupOwned();
    expect(port.cleanupOwned()).toBe(first);
    expect(await first).toMatchObject({
      status: 'PENDING',
      container: 'RETAINED',
      network: 'RETAINED',
    });
    expect(calls).toHaveLength(count);
    expect(
      calls.some(
        (call) => call.method === 'DELETE' || call.path?.includes('/stop'),
      ),
    ).toBe(false);
    expect((await port.startAndVerifyExternal()).ok).toBe(false);
  });
  it('uses original tightened deadline plus grace after operational expiry', async () => {
    let now = 100;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const { port } = ownedPort();
    expect(port.tightenDeadline(200).ok).toBe(true);
    ownedResponses();
    await port.createStoppedAndInspect();
    now = 201;
    expect((await port.startAndVerifyExternal()).ok).toBe(false);
    expect(await port.cleanupOwned()).toMatchObject({ status: 'PENDING' });
  });
  it.each([60200, 60201, Infinity, NaN, -1])(
    'denies expired/invalid independent cleanup clock %s',
    async (time) => {
      let now = 100;
      jest.spyOn(performance, 'now').mockImplementation(() => now);
      const { port } = ownedPort();
      port.tightenDeadline(200);
      ownedResponses();
      await port.createStoppedAndInspect();
      now = time;
      expect(await port.cleanupOwned()).toMatchObject({
        status: 'REFUSED',
        code:
          Number.isFinite(time) && time >= 60200
            ? 'CLEANUP_EXPIRED'
            : 'CLOCK_INVALID',
      });
    },
  );
  it('cannot renew pinned original deadline or cleanup grace after CREATE', async () => {
    const { module, port } = ownedPort();
    ownedResponses();
    await port.createStoppedAndInspect();
    const deadline = module.ledgerForTest().at(-1)!.intent.cleanupDeadline;
    expect(port.tightenDeadline(Number.MAX_SAFE_INTEGER)).toMatchObject({
      ok: false,
      code: 'INVALID_STATE',
    });
    expect(module.ledgerForTest().at(-1)!.intent.cleanupDeadline).toBe(
      deadline,
    );
  });
  function ownedResponses() {
    const f = ownedFixture('STOPPED_BEFORE_START');
    const nonce = '01'.repeat(32);
    f.raw.Config.Labels['vector.agent.session'] = nonce;
    f.network.Labels['vector.agent.session'] = nonce;
    f.raw.Config.Env = f.raw.Config.Env.filter(
      (entry) => !entry.startsWith('POSTGRES_'),
    ).concat([
      `POSTGRES_DB=agent_${nonce.slice(0, 24)}`,
      `POSTGRES_USER=agent_${nonce.slice(24, 48)}`,
      `POSTGRES_PASSWORD=${'03'.repeat(32)}`,
    ]);
    const image = {
      Id: profile.image.platformManifestDigest,
      RepoDigests: [profile.image.pullReference],
      Os: 'linux',
      Architecture: 'amd64',
      Config: {
        User: '',
        Env: f.raw.Config.Env.filter((entry) => !entry.startsWith('POSTGRES_')),
        Entrypoint: ['docker-entrypoint.sh'],
        Cmd: ['postgres'],
        WorkingDir: '',
        Volumes: { [profile.image.pgdata]: {} },
        ExposedPorts: { '5432/tcp': {} },
        StopSignal: 'SIGINT',
        Labels: null,
      },
    };
    enqueue(engine, info, engine, info, image);
    responsePlan.push({
      status: 201,
      body: Buffer.from(JSON.stringify({ Id: f.network.Id, Warning: '' })),
    });
    enqueue(engine, info, f.network);
    responsePlan.push({
      status: 201,
      body: Buffer.from(JSON.stringify({ Id: f.raw.Id, Warnings: [] })),
    });
    enqueue(engine, info, engine, info, f.raw);
    return f;
  }
  it('retains created identity when Docker defers the owned NetworkID until start', async () => {
    const { port } = ownedPort();
    const f = ownedResponses();
    Reflect.set(f.raw.NetworkSettings, 'Networks', {
      [`agent_${f.raw.Config.Labels['vector.agent.session'].slice(0, 32)}`]: {
        NetworkID: '',
      },
    });
    responsePlan[14].body = Buffer.from(JSON.stringify(f.raw));

    expect(await port.createStoppedAndInspect()).toMatchObject({ ok: true });
    expect(
      calls.some((call) => /\/start|\/archive/.test(call.path ?? '')),
    ).toBe(false);
  });
  it('reports bounded image preflight failure before any Docker mutation', async () => {
    const { port } = ownedPort();
    ownedResponses();
    const image = JSON.parse(responsePlan[4].body!.toString('utf8')) as {
      Config: { StopSignal: string };
    };
    image.Config.StopSignal = 'SIGTERM';
    responsePlan[4].body = Buffer.from(JSON.stringify(image));
    const diagnostic = jest
      .spyOn(process.stderr, 'write')
      .mockReturnValue(true);

    expect(await port.createStoppedAndInspect()).toMatchObject({
      ok: false,
      code: 'DOCKER_REJECTED',
    });
    expect(diagnostic).toHaveBeenCalledWith(
      'B5_IMAGE_PREFLIGHT_DIAGNOSTIC IMAGE_MISMATCH\n',
    );
    expect(calls).toHaveLength(5);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
  it('T2 uses independently gated GET after revoke without reviving operational adapter', async () => {
    const { module, port } = ownedPort(ownedModule(true));
    ownedResponses();
    await port.createStoppedAndInspect();
    const ledger = module.ledgerForTest().at(-1)!;
    port.revoke();
    const before = calls.length;
    enqueue(engine, info); // Image proof then fails closed on default synthetic response.
    expect(await port.cleanupOwned()).toMatchObject({
      status: 'ORPHANED',
      code: 'OWNERSHIP_MISMATCH',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(calls.slice(before).map((call) => call.path)).toEqual([
      '/version',
      '/v1.48/info',
      `/v1.48/images/postgres@${profile.image.platformManifestDigest}/json`,
    ]);
    expect((await port.startAndVerifyExternal()).ok).toBe(false);
    expect(module.materialForTest()).toBeUndefined();
    expect(module.ledgerForTest().at(-1)).toBe(ledger);
    expect(calls.slice(before).every((call) => call.method === 'GET')).toBe(
      true,
    );
  });
  it.each([
    { cleanupExecutionAuthorized: true },
    { containerId: 'b'.repeat(64), operation: 'DELETE' },
    { path: '/containers/prune' },
    { force: true, v: true },
    { socketPath: 'tcp://remote' },
  ])(
    'T2 refuses caller mutation/gate override %j with no I/O',
    async (input) => {
      const result = createOwnedDockerCreationPort();
      if (!result.ok) throw new Error('Synthetic port unavailable');
      expect(await result.value.cleanupOwned(input)).toMatchObject({
        status: 'REFUSED',
        code: 'INVALID_REQUEST',
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    },
  );
  it('reports no cleanup required without setup and grants no authority or I/O', async () => {
    const result = createOwnedDockerCreationPort();
    if (!result.ok) throw new Error('Synthetic port unavailable');
    expect(await result.value.cleanupOwned()).toEqual({
      status: 'NOT_REQUIRED',
      container: 'NOT_CREATED',
      network: 'NOT_CREATED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  function ownedPort(module = ownedModule()) {
    const result = module.createOwnedDockerCreationPort();
    if (!result.ok) throw new Error('Synthetic port unavailable');
    return { module, port: result.value };
  }
  it.each([null, {}, { verified: true }, 'fake', Object.freeze({})])(
    'rejects forged external receipt %j',
    (receipt) => {
      const { port } = ownedPort();
      expect(port.consumeExternalReceipt(receipt)).toMatchObject({
        ok: false,
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    },
  );
  it('external verification has no caller target/options or out-of-order access', async () => {
    const { port } = ownedPort();
    expect(
      await port.startAndVerifyExternal({ containerId: 'b'.repeat(64) }),
    ).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await port.startAndVerifyExternal()).toMatchObject({
      code: 'INVALID_STATE',
    });
    port.revoke();
    expect(await port.startAndVerifyExternal()).toMatchObject({
      code: 'REVOKED',
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('retains original CREATE material through receipt consumption without regeneration', async () => {
    const { module, port } = ownedPort();
    const fixture = ownedResponses();
    const result = await port.createStoppedAndInspect();
    if (!result.ok) throw new Error('Synthetic CREATE rejected');
    const material = module.materialForTest();
    if (!material) throw new Error('Missing canonical material');
    expect(material.nonce.toString('hex')).toBe('01'.repeat(32));
    expect(material.marker.toString('hex')).toBe('02'.repeat(32));
    expect(material.password.toString('hex')).toBe('03'.repeat(32));
    expect(fixture.raw.Config.Env).toContain(
      `POSTGRES_PASSWORD=${material.password.toString('hex')}`,
    );
    expect(fixture.raw.Config.Env).toContain(
      `POSTGRES_DB=${material.database}`,
    );
    expect(fixture.raw.Config.Env).toContain(`POSTGRES_USER=${material.user}`);
    expect(fixture.raw.Config.Labels['vector.agent.session']).toBe(
      material.nonce.toString('hex'),
    );
    expect(port.consumeCreatedReceipt(result.receipt).ok).toBe(true);
    expect(module.materialForTest()).toBe(material);
    expect(module.entropyForTest()).toBe(3);
    const cleanup = module.cleanupForTest();
    expect(cleanup.markerDigest).toBe(
      createHash('sha256')
        .update(material.marker.toString('hex'))
        .digest('hex'),
    );
    expect(cleanup).not.toHaveProperty('password');
    expect(cleanup).not.toHaveProperty('marker');
    port.revoke();
    expect(module.materialForTest()).toBeUndefined();
    for (const buffer of [material.nonce, material.marker, material.password])
      expect(buffer.equals(Buffer.alloc(32))).toBe(true);
    expect(module.cleanupForTest()).toEqual(cleanup);
  });
  it.each([
    'session',
    'operation',
    'epoch',
    'adapter',
    'owner',
    'port',
    'profile',
    'identity',
    'database',
    'user',
    'nonce',
    'marker',
    'password',
  ])('rejects canonical material binding mismatch: %s', async (key) => {
    const { module, port } = ownedPort();
    ownedResponses();
    const result = await port.createStoppedAndInspect();
    if (!result.ok) throw new Error('Synthetic CREATE rejected');
    module.corruptMaterialForTest(key, {});
    expect(port.consumeCreatedReceipt(result.receipt)).toMatchObject({
      ok: false,
      code: 'IDENTITY_MISMATCH',
    });
    expect(module.materialForTest()).toBeUndefined();
  });
  it('expiry zeroes retained material and prevents receipt consumption', async () => {
    const { module, port } = ownedPort();
    ownedResponses();
    const result = await port.createStoppedAndInspect();
    if (!result.ok) throw new Error('Synthetic CREATE rejected');
    const material = module.materialForTest();
    jest.spyOn(performance, 'now').mockReturnValue(1e12);
    expect(port.consumeCreatedReceipt(result.receipt)).toMatchObject({
      code: 'EXPIRED',
    });
    expect(module.materialForTest()).toBeUndefined();
    expect(material?.password.equals(Buffer.alloc(32))).toBe(true);
  });
  it('production owned factory never opens the DISPOSABLE-SETUP gate', async () => {
    const result = createOwnedDockerCreationPort();
    if (!result.ok) throw new Error('Factory rejected');
    expect(await result.value.createStoppedAndInspect()).toMatchObject({
      ok: false,
      code: 'DISPOSABLE_SETUP_REQUIRED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('composes fixed mocked CREATE to initial inspection and one receipt', async () => {
    const { module, port } = ownedPort();
    const f = ownedResponses();
    const result = await port.createStoppedAndInspect();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.code);
    expect(Object.keys(result.receipt)).toEqual([]);
    expect(port.consumeCreatedReceipt(result.receipt)).toMatchObject({
      ok: true,
      value: {
        phase: 'RESOURCE_CREATED',
        containerId: f.raw.Id,
        networkId: f.network.Id,
        createdAt: f.raw.Created,
        bootFingerprint: null,
      },
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(port.consumeCreatedReceipt(result.receipt).ok).toBe(false);
    expect((await port.createStoppedAndInspect()).ok).toBe(false);
    expect(
      calls.filter((call) => call.method === 'POST').map((call) => call.path),
    ).toEqual(['/v1.48/networks/create', '/v1.48/containers/create']);
    expect(calls).toHaveLength(15);
    expect(module.cleanupForTest()).toMatchObject({
      containerId: f.raw.Id,
      networkId: f.network.Id,
      createdAt: f.raw.Created,
    });
    const endCall: unknown = requests[9].end.mock.calls[0];
    if (!Array.isArray(endCall)) throw new Error('Missing fixed POST body');
    const payload: unknown = endCall[0];
    if (!Buffer.isBuffer(payload)) throw new Error('Invalid fixed POST body');
    expect(JSON.parse(payload.toString('utf8'))).toMatchObject({
      Image: profile.image.pullReference,
      HostConfig: {
        NetworkMode: f.network.Id,
        PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
      },
    });
  });
  it('single-flights concurrent acquisition with no repeated CREATE', async () => {
    const { port } = ownedPort();
    ownedResponses();
    const first = port.createStoppedAndInspect();
    const second = port.createStoppedAndInspect();
    expect(first).toBe(second);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);
  });
  it.each([null, {}, { verified: true }, { Id: 'b'.repeat(64), Warnings: [] }])(
    'rejects caller producer input %j',
    async (input) => {
      const { port } = ownedPort();
      expect(await port.createStoppedAndInspect(input)).toMatchObject({
        ok: false,
        code: 'INVALID_REQUEST',
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    },
  );
  it.each([
    null,
    {},
    { verified: true },
    { connectionAuthorized: true },
    'token',
  ])('rejects forged receipt %j', (receipt) => {
    expect(ownedPort().port.consumeCreatedReceipt(receipt).ok).toBe(false);
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('rejects cloned, cross-port and cross-module receipts', async () => {
    const { module, port } = ownedPort();
    ownedResponses();
    const result = await port.createStoppedAndInspect();
    if (!result.ok) throw new Error(result.code);
    for (const clone of [
      { ...result.receipt },
      Object.create(result.receipt) as object,
      JSON.parse(JSON.stringify(result.receipt)) as unknown,
    ])
      expect(port.consumeCreatedReceipt(clone).ok).toBe(false);
    expect(
      ownedPort(module).port.consumeCreatedReceipt(result.receipt).ok,
    ).toBe(false);
    expect(ownedPort().port.consumeCreatedReceipt(result.receipt).ok).toBe(
      false,
    );
    expect(port.consumeCreatedReceipt(result.receipt).ok).toBe(true);
  });
  it.each(['stale', 'expired', 'revoked'])(
    'rejects %s receipt',
    async (kind) => {
      jest.spyOn(performance, 'now').mockReturnValue(10);
      const { port } = ownedPort();
      ownedResponses();
      const result = await port.createStoppedAndInspect();
      if (!result.ok) throw new Error(result.code);
      if (kind === 'revoked') port.revoke();
      else
        jest
          .spyOn(performance, 'now')
          .mockReturnValue(kind === 'stale' ? 1011 : 120010);
      expect(port.consumeCreatedReceipt(result.receipt).ok).toBe(false);
    },
  );
  it('tightens the original deadline without reset/extension', async () => {
    jest.spyOn(performance, 'now').mockReturnValue(10);
    const { port } = ownedPort();
    expect(port.tightenDeadline(30).ok).toBe(true);
    expect(port.tightenDeadline(999999).ok).toBe(true);
    jest.spyOn(performance, 'now').mockReturnValue(30);
    expect(await port.createStoppedAndInspect()).toMatchObject({
      ok: false,
      code: 'EXPIRED',
    });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it.each([NaN, Infinity, -1, '30', { verified: true }])(
    'rejects invalid deadline %j',
    (value) => {
      expect(ownedPort().port.tightenDeadline(value).ok).toBe(false);
    },
  );
  it.each([4, 8, 11, 14])(
    'rejects changed identity/security at response %i',
    async (index) => {
      const { port } = ownedPort();
      ownedResponses();
      const raw = JSON.parse(
        responsePlan[index].body!.toString('utf8'),
      ) as Record<string, unknown>;
      if (index === 4) raw.Id = 'sha256:' + '0'.repeat(64);
      else if (index === 8) raw.Id = '0'.repeat(64);
      else if (index === 11) raw.ID = 'wrong-daemon';
      else raw.Id = '0'.repeat(64);
      responsePlan[index].body = Buffer.from(JSON.stringify(raw));
      expect((await port.createStoppedAndInspect()).ok).toBe(false);
      expect((await port.createStoppedAndInspect()).ok).toBe(false);
      expect(
        calls.filter((call) => call.method === 'POST').length,
      ).toBeLessThanOrEqual(2);
    },
  );
  it.each([undefined, null, 10, 'not-a-time'])(
    'rejects invalid observed Created %j',
    async (value) => {
      const { port } = ownedPort();
      const f = ownedResponses();
      responsePlan[14].body = Buffer.from(
        JSON.stringify({ ...f.raw, Created: value }),
      );
      expect((await port.createStoppedAndInspect()).ok).toBe(false);
    },
  );
  it.each([
    { Warnings: [] },
    { Id: 'short', Warnings: [] },
    { Id: 'b'.repeat(64), Warnings: ['secret-warning'] },
  ])('rejects unknown container CREATE outcome %j', async (raw) => {
    const { module, port } = ownedPort();
    const f = ownedResponses();
    responsePlan[9].body = Buffer.from(JSON.stringify(raw));
    expect(await port.createStoppedAndInspect()).toMatchObject({
      ok: false,
      code: 'OUTCOME_UNKNOWN',
    });
    const candidate = module.cleanupForTest();
    expect(candidate.networkId).toBe(f.network.Id);
    expect(candidate.containerId).toBe(
      'Id' in raw && typeof raw.Id === 'string' && raw.Id.length === 64
        ? raw.Id
        : undefined,
    );
    expect(JSON.stringify(candidate)).not.toContain('secret-warning');
    expect(module.materialForTest()).toBeUndefined();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);
  });
  it.each([
    '/v1.48/networks/create',
    '/v1.48/containers/create',
    `/v1.48/containers/${'b'.repeat(64)}/json`,
  ])('revocation barrier wins late completion during %s', async (path) => {
    const { module, port } = ownedPort();
    ownedResponses();
    const original = mockedRequest.getMockImplementation()!;
    mockedRequest.mockImplementation((...args: unknown[]) => {
      const req = original(...(args as Parameters<typeof request>));
      if ((args[0] as RequestOptions).path === path) {
        const fake = requests[requests.length - 1];
        const end = fake.end.getMockImplementation()!;
        fake.end.mockImplementation((...values: unknown[]) => {
          const value: unknown = end(...values);
          port.revoke();
          return value;
        });
      }
      return req;
    });
    expect((await port.createStoppedAndInspect()).ok).toBe(false);
    expect(port.consumeCreatedReceipt({}).ok).toBe(false);
    expect(module.cleanupForTest().networkId).toBe('d'.repeat(64));
    expect(module.materialForTest()).toBeUndefined();
    expect(
      calls.some((call) => /start|stop|archive|delete/.test(call.path ?? '')),
    ).toBe(false);
  });
  it('rejects factory/profile overrides without observation or authority', () => {
    for (const input of [
      { profileId: 'postgres:latest' },
      { verified: true },
      { transport: {} },
      { sessionNonce: 'a'.repeat(64) },
    ])
      expect(createOwnedDockerCreationPort(input)).toMatchObject({
        ok: false,
        code: 'INVALID_REQUEST',
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
    expect(mockedRequest).not.toHaveBeenCalled();
  });
  it('stops internal observation awaits after revocation during preflight', async () => {
    const { port } = ownedPort();
    ownedResponses();
    const original = mockedRequest.getMockImplementation()!;
    mockedRequest.mockImplementation((...args: unknown[]) => {
      const req = original(...(args as Parameters<typeof request>));
      const fake = requests[requests.length - 1];
      const end = fake.end.getMockImplementation()!;
      fake.end.mockImplementation((...values: unknown[]) => {
        const result: unknown = end(...values);
        port.revoke();
        return result;
      });
      return req;
    });
    expect((await port.createStoppedAndInspect()).ok).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/version');
  });
  it.each(['nonce', 'running', 'mount'])(
    'rejects changed %s in initial stopped inspection',
    async (change) => {
      const { port } = ownedPort();
      const f = ownedResponses();
      if (change === 'nonce')
        f.raw.Config.Labels['vector.agent.session'] = 'f'.repeat(64);
      else if (change === 'running') f.raw.State.Running = true;
      else f.raw.HostConfig.Mounts[0].TmpfsOptions.SizeBytes = 1;
      responsePlan[14].body = Buffer.from(JSON.stringify(f.raw));
      expect((await port.createStoppedAndInspect()).ok).toBe(false);
    },
  );
  it('rejects duplicate resource CREATE identity before initial inspection', async () => {
    const { port } = ownedPort();
    const f = ownedResponses();
    responsePlan[9].body = Buffer.from(
      JSON.stringify({ Id: f.network.Id, Warnings: [] }),
    );
    expect(await port.createStoppedAndInspect()).toMatchObject({
      ok: false,
      code: 'IDENTITY_MISMATCH',
    });
    expect(calls).toHaveLength(10);
  });
});

describe('fixed short manifest Image Inspect route compatibility', () => {
  it('binds all five lookup sites to the immutable platform manifest without fallback', () => {
    const source = readFileSync(
      join(__dirname, 'docker-engine-adapter.ts'),
      'utf8',
    );
    const routes = source.match(/`[^`\n]*\/images\/[^`\n]*`/g) ?? [];
    expect(routes).toHaveLength(5);
    for (const route of routes) {
      expect(route).toMatch(
        /\/images\/postgres@\$\{(?:PROVISIONAL_POSTGRES_PROFILE|this\.originalIntent\.profile|profile)\.image\.platformManifestDigest\}\/json/,
      );
      expect(route).not.toContain('encodeURIComponent');
      expect(route).not.toContain('pullReference');
      expect(route).not.toContain('configImageId');
      expect(route).not.toContain('ociIndexDigest');
      expect(route).not.toContain('input');
    }
    expect(
      '/v1.48/images/postgres@' +
        profile.image.platformManifestDigest +
        '/json',
    ).toBe(
      '/v1.48/images/postgres@sha256:66aafa11cf15800a3c94763f7e11d1e7b2e37e5e84bc4ce027cb6e1e4bfaf4df/json',
    );
  });
  it.each([
    { image: 'postgres:latest' },
    { image: profile.image.configImageId },
    { path: '/images/other/json' },
    { endpoint: 'http://remote' },
  ])('rejects caller override before any request: %j', (input) => {
    jest.mocked(request).mockClear();
    expect(createDockerObservationAdapter(input)).toMatchObject({
      ok: false,
      code: 'INVALID_REQUEST',
    });
    expect(request).not.toHaveBeenCalled();
  });
});

describe('B5 bounded primary failure diagnostics', () => {
  it.each([
    ['PRE_CREATE', 'CREATE', 'DOCKER_REJECTED', 'NOT_DISPATCHED'],
    ['CREATE', 'CREATE', 'DOCKER_REJECTED', 'UNKNOWN'],
    ['EXTERNAL', 'EXTERNAL_VERIFY', 'IDENTITY_MISMATCH', 'UNKNOWN'],
    ['SQL', 'SQL_VERIFY', 'SQL_REJECTED', 'UNKNOWN'],
    ['CLEANUP', 'CLEANUP', 'OUTCOME_UNKNOWN', 'UNKNOWN'],
  ] as const)(
    'preserves %s failure independently of cleanup exception',
    async (scenario, stage, code, dispatch) => {
      const f = signedFixture({ failureStage: scenario });
      const c = f.module.fixture.challenge();
      const result = await f.module.fixture.perform(
        f.module.fixture.payload(c),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'ORPHANED',
        primaryFailureStage: stage,
        primaryFailureCode: code,
        createDispatchState: dispatch,
        cleanup: {
          status: 'ORPHANED',
          code: 'OUTCOME_UNKNOWN',
          container: 'UNKNOWN',
          network: 'UNKNOWN',
        },
      });
      if (scenario === 'SQL')
        expect(result).toMatchObject({
          sqlFailureSubstage: 'BASELINE',
          sqlFailureKind: 'REJECTED',
        });
      expect(JSON.stringify(result)).not.toContain('synthetic-sensitive');
    },
  );
});
