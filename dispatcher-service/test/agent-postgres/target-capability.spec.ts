import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import {
  createCapabilityBoundary,
  type CapabilityResult,
} from './target-capability';

type Binding = {
  session: object;
  containerId: string;
  daemonId: string;
  bootFingerprint: string;
  database: string;
  role: string;
  roleOid: string;
  sessionDeadline: number;
  sqlProof: object;
};
type Store = {
  mintConnect(): Promise<object | CapabilityResult>;
  validate(handle: unknown, permission?: unknown): Promise<CapabilityResult>;
  revoke(): Promise<void>;
};
// Test-only source instrumentation exposes a private class in a new VM/module.
// Production exports are unchanged; synthetic handles never enter the real map.
function simulation(): {
  Store: new (clock: () => number, current: () => Binding | null) => Store;
} {
  const filename = join(__dirname, 'target-capability.ts');
  const source =
    readFileSync(filename, 'utf8') + '\nexports.Store = CapabilityStore;';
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
      require: createRequire(filename),
      Object,
      WeakMap,
      Promise,
      Number,
      Error,
    },
    { timeout: 1000 },
  );
  return exports as {
    Store: new (clock: () => number, current: () => Binding | null) => Store;
  };
}
const binding = (): Binding => ({
  session: {},
  containerId: 'b'.repeat(64),
  daemonId: 'daemon',
  bootFingerprint: 'c'.repeat(64),
  database: 'agent_test',
  role: 'agent_probe',
  roleOid: '9007199254740993',
  sessionDeadline: 120000,
  sqlProof: {},
});
function boundary() {
  const result = createCapabilityBoundary();
  if (!('validate' in result)) throw new Error('Missing boundary');
  return result;
}
describe('capability foundation — no production CONNECT issuer', () => {
  it('exposes denial and revocation only, never mint/SQL/constructor', () => {
    expect(Object.keys(boundary()).sort()).toEqual(['revoke', 'validate']);
    const exports = jest.requireActual<typeof import('./target-capability')>(
      './target-capability',
    );
    expect(Object.keys(exports)).toEqual(['createCapabilityBoundary']);
  });
  it.each([
    null,
    false,
    {},
    { verified: true },
    { sqlProof: true },
    { permission: 'CONNECT' },
    'token',
    1,
    [],
    Object.freeze({}),
  ])('rejects forged handle %s', async (handle) => {
    expect(await boundary().validate(handle)).toMatchObject({
      status: 'REJECTED',
      code: 'UNRECOGNIZED_HANDLE',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  });
  it.each([{}, null, { clock: () => 0 }, { sqlProof: {} }, { mint: true }])(
    'rejects caller boundary options %s',
    (input) =>
      expect(createCapabilityBoundary(input)).toMatchObject({
        code: 'INVALID_REQUEST',
      }),
  );
  it.each(['MIGRATE', 'SQL', 'CONNECT_AND_MIGRATE', true, null])(
    'denies permission %s',
    async (permission) => {
      expect(await boundary().validate({}, permission)).toMatchObject({
        status: 'REJECTED',
        migrationAuthorized: false,
      });
    },
  );
  it('repeated revocation is terminal and cannot be reversed', async () => {
    const b = boundary();
    await Promise.all([b.revoke(), b.revoke()]);
    expect(await b.validate({})).toMatchObject({ code: 'REVOKED' });
  });
  it('matches synthetic membership only, never grants connection authority', async () => {
    const { Store } = simulation();
    const state = binding();
    const store = new Store(
      () => 0,
      () => state,
    );
    const handle = await store.mintConnect();
    expect(Object.keys(handle)).toEqual([]);
    expect(Object.isFrozen(handle)).toBe(true);
    expect(await store.validate(handle)).toEqual({
      status: 'MATCHED_INTERNAL_ONLY',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(await boundary().validate(handle)).toMatchObject({
      code: 'UNRECOGNIZED_HANDLE',
    });
    expect(() => JSON.stringify(handle)).toThrow('CAPABILITY_NOT_SERIALIZABLE');
    expect(await store.validate({ ...handle })).toMatchObject({
      code: 'UNRECOGNIZED_HANDLE',
    });
    expect(await store.validate(structuredClone(handle))).toMatchObject({
      code: 'UNRECOGNIZED_HANDLE',
    });
  });
  it('rejects cross-session and separate module/process maps', async () => {
    const one = simulation(),
      two = simulation();
    const state = binding();
    const owner = new one.Store(
      () => 0,
      () => state,
    );
    const handle = await owner.mintConnect();
    expect(
      await new one.Store(
        () => 0,
        () => binding(),
      ).validate(handle),
    ).toMatchObject({ code: 'UNRECOGNIZED_HANDLE' });
    expect(
      await new two.Store(
        () => 0,
        () => state,
      ).validate(handle),
    ).toMatchObject({ code: 'UNRECOGNIZED_HANDLE' });
  });
  it.each([
    'session',
    'containerId',
    'daemonId',
    'bootFingerprint',
    'database',
    'role',
    'roleOid',
    'sessionDeadline',
    'sqlProof',
  ] as const)('revokes on %s binding mismatch', async (key) => {
    const { Store } = simulation();
    let state = binding();
    const store = new Store(
      () => 0,
      () => state,
    );
    const handle = await store.mintConnect();
    state = {
      ...state,
      [key]:
        key === 'sessionDeadline'
          ? 119999
          : key === 'session' || key === 'sqlProof'
            ? {}
            : 'changed',
    };
    expect(await store.validate(handle)).toMatchObject({
      code: 'IDENTITY_MISMATCH',
    });
    expect(await store.validate(handle)).toMatchObject({ code: 'REVOKED' });
  });
  it.each([30000, 30001, 120000])(
    'rejects expired handle at %i without extending expiry',
    async (expiry) => {
      const { Store } = simulation();
      let now = 0;
      const state = binding();
      const store = new Store(
        () => now,
        () => state,
      );
      const handle = await store.mintConnect();
      now = 29999;
      expect((await store.validate(handle)).status).toBe(
        'MATCHED_INTERNAL_ONLY',
      );
      now = expiry;
      expect(await store.validate(handle)).toMatchObject({ code: 'EXPIRED' });
    },
  );
  it('caps handle expiry by session deadline and denies absent SQL proof', async () => {
    const { Store } = simulation();
    let now = 0;
    const state = { ...binding(), sessionDeadline: 100 };
    const store = new Store(
      () => now,
      () => state,
    );
    const handle = await store.mintConnect();
    now = 100;
    expect(await store.validate(handle)).toMatchObject({ code: 'EXPIRED' });
    expect(
      await new Store(
        () => 0,
        () => null,
      ).mintConnect(),
    ).toMatchObject({ code: 'MISSING_SQL_PROOF' });
  });
  it('revokes when SQL proof disappears', async () => {
    const { Store } = simulation();
    let state: Binding | null = binding();
    const store = new Store(
      () => 0,
      () => state,
    );
    const handle = await store.mintConnect();
    state = null;
    expect(await store.validate(handle)).toMatchObject({
      code: 'MISSING_SQL_PROOF',
    });
  });
  it('closing barrier wins concurrent queued issuance and validation', async () => {
    const { Store } = simulation();
    const state = binding();
    const store = new Store(
      () => 0,
      () => state,
    );
    const pending = store.mintConnect();
    const close = store.revoke();
    expect(await pending).toMatchObject({ code: 'REVOKED' });
    await close;
    expect(await store.mintConnect()).toMatchObject({ code: 'REVOKED' });
  });
  it.each([NaN, Infinity, -1])(
    'fails closed for monotonic clock %s',
    async (time) => {
      const { Store } = simulation();
      let now = 1;
      const state = binding();
      const store = new Store(
        () => now,
        () => state,
      );
      const handle = await store.mintConnect();
      now = time;
      expect(await store.validate(handle)).toMatchObject({
        code: 'CLOCK_INVALID',
      });
    },
  );
  it('denies MIGRATE even with a matching simulated CONNECT', async () => {
    const { Store } = simulation();
    const state = binding();
    const store = new Store(
      () => 0,
      () => state,
    );
    const handle = await store.mintConnect();
    expect(await store.validate(handle, 'MIGRATE')).toMatchObject({
      code: 'MIGRATION_DISABLED',
    });
  });
  it('revokes an already-issued simulated handle permanently', async () => {
    const { Store } = simulation();
    const state = binding();
    const store = new Store(
      () => 0,
      () => state,
    );
    const handle = await store.mintConnect();
    await store.revoke();
    await store.revoke();
    expect(await store.validate(handle)).toMatchObject({ code: 'REVOKED' });
    expect(await store.mintConnect()).toMatchObject({ code: 'REVOKED' });
  });
  it('redacts thrown clock objects and fails closed', async () => {
    const { Store } = simulation();
    const state = binding();
    const store = new Store(
      () => {
        throw new Error('secret-clock');
      },
      () => state,
    );
    expect(await store.mintConnect()).toMatchObject({ code: 'CLOCK_INVALID' });
    expect(await store.validate({})).toMatchObject({ code: 'REVOKED' });
  });
  it('redacts thrown context failures and revokes membership', async () => {
    const { Store } = simulation();
    let failed = false;
    const state = binding();
    const store = new Store(
      () => 0,
      () => {
        if (failed) throw new Error('secret-context');
        return state;
      },
    );
    const handle = await store.mintConnect();
    failed = true;
    expect(await store.validate(handle)).toMatchObject({
      code: 'MISSING_SQL_PROOF',
    });
    expect(await store.validate(handle)).toMatchObject({ code: 'REVOKED' });
  });
});
