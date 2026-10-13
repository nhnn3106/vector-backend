import { performance } from 'node:perf_hooks';

export type CapabilityCode =
  | 'INVALID_REQUEST'
  | 'UNRECOGNIZED_HANDLE'
  | 'REVOKED'
  | 'EXPIRED'
  | 'IDENTITY_MISMATCH'
  | 'MISSING_SQL_PROOF'
  | 'MIGRATION_DISABLED'
  | 'CLOCK_INVALID';
export type CapabilityResult = Readonly<{
  status: 'REJECTED' | 'MATCHED_INTERNAL_ONLY';
  code?: CapabilityCode;
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;
const rejected = (code: CapabilityCode): CapabilityResult =>
  Object.freeze({
    status: 'REJECTED',
    code,
    connectionAuthorized: false,
    migrationAuthorized: false,
  });

type Binding = Readonly<{
  session: object;
  containerId: string;
  daemonId: string;
  bootFingerprint: string;
  database: string;
  role: string;
  roleOid: string;
  sessionDeadline: number;
  sqlProof: object;
}>;
type Entry = {
  binding: Binding;
  expiresAt: number;
  epoch: number;
  permission: 'CONNECT';
};

// Module-private implementation. No production issuer, constructor or proof setter
// is exported. Offline tests instrument a separate module instance, never this map.
class CapabilityStore {
  #members = new WeakMap<object, Entry>();
  #epoch = 0;
  #revoked = false;
  #lastTime = -Infinity;
  #queue: Promise<void> = Promise.resolve();
  constructor(
    private readonly clock: () => number,
    private readonly current: () => Binding | null,
  ) {}
  private async locked<T>(operation: () => T): Promise<T> {
    const previous = this.#queue;
    let unlock = () => {};
    this.#queue = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    await previous;
    try {
      return operation();
    } finally {
      unlock();
    }
  }
  private time(): number | null {
    let now: number;
    try {
      now = this.clock();
    } catch {
      this.#revoked = true;
      this.#epoch++;
      return null;
    }
    if (!Number.isFinite(now) || now < 0 || now < this.#lastTime) {
      this.#revoked = true;
      this.#epoch++;
      return null;
    }
    this.#lastTime = now;
    return now;
  }
  async mintConnect(): Promise<object | CapabilityResult> {
    return this.locked(() => {
      if (this.#revoked) return rejected('REVOKED');
      const now = this.time();
      if (now === null) return rejected('CLOCK_INVALID');
      let binding: Binding | null;
      try {
        binding = this.current();
      } catch {
        this.#revoked = true;
        return rejected('MISSING_SQL_PROOF');
      }
      if (!binding?.sqlProof) return rejected('MISSING_SQL_PROOF');
      if (now >= binding.sessionDeadline) {
        this.#revoked = true;
        return rejected('EXPIRED');
      }
      const handle: object = Object.create(null) as object;
      Object.defineProperty(handle, 'toJSON', {
        value: () => {
          throw new Error('CAPABILITY_NOT_SERIALIZABLE');
        },
        enumerable: false,
      });
      Object.freeze(handle);
      this.#members.set(handle, {
        binding: Object.freeze({ ...binding }),
        expiresAt: Math.min(now + 30000, binding.sessionDeadline),
        epoch: this.#epoch,
        permission: 'CONNECT',
      });
      return handle;
    });
  }
  async validate(
    handle: unknown,
    permission: unknown = 'CONNECT',
  ): Promise<CapabilityResult> {
    return this.locked(() => {
      if (permission === 'MIGRATE') return rejected('MIGRATION_DISABLED');
      if (permission !== 'CONNECT') return rejected('INVALID_REQUEST');
      if (this.#revoked) return rejected('REVOKED');
      const now = this.time();
      if (now === null) return rejected('CLOCK_INVALID');
      if (handle === null || typeof handle !== 'object')
        return rejected('UNRECOGNIZED_HANDLE');
      const entry = this.#members.get(handle);
      if (!entry) return rejected('UNRECOGNIZED_HANDLE');
      if (entry.epoch !== this.#epoch) return rejected('REVOKED');
      if (now >= entry.expiresAt || now >= entry.binding.sessionDeadline) {
        this.#revoked = true;
        this.#epoch++;
        return rejected('EXPIRED');
      }
      let current: Binding | null;
      try {
        current = this.current();
      } catch {
        this.#revoked = true;
        return rejected('MISSING_SQL_PROOF');
      }
      if (!current?.sqlProof) {
        this.#revoked = true;
        return rejected('MISSING_SQL_PROOF');
      }
      const keys: (keyof Binding)[] = [
        'session',
        'containerId',
        'daemonId',
        'bootFingerprint',
        'database',
        'role',
        'roleOid',
        'sessionDeadline',
        'sqlProof',
      ];
      if (keys.some((key) => entry.binding[key] !== current[key])) {
        this.#revoked = true;
        this.#epoch++;
        return rejected('IDENTITY_MISMATCH');
      }
      return Object.freeze({
        status: 'MATCHED_INTERNAL_ONLY',
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
    });
  }
  async revoke(): Promise<void> {
    // Immediate barrier prevents already-queued issuance/validation from winning.
    this.#revoked = true;
    await this.locked(() => {
      this.#epoch++;
    });
  }
}

/** A denial/revocation boundary, NOT a capability constructor or issuer. */
export function createCapabilityBoundary(input?: unknown) {
  if (input !== undefined) return rejected('INVALID_REQUEST');
  const store = new CapabilityStore(
    () => performance.now(),
    () => null,
  );
  return Object.freeze({
    validate: (handle: unknown, permission?: unknown) =>
      store.validate(handle, permission),
    revoke: () => store.revoke(),
  });
}
export type CapabilityBoundary = Extract<
  ReturnType<typeof createCapabilityBoundary>,
  { validate: unknown }
>;
