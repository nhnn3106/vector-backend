import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import type {
  OwnedDockerCreationPort,
  CleanupResult,
} from './docker-engine-adapter';
import {
  createCapabilityBoundary,
  type CapabilityBoundary,
} from './target-capability';

export type SessionPhase =
  | 'NEW'
  | 'RESOURCE_CREATED'
  | 'EXTERNAL_VERIFIED'
  | 'CONNECTABLE'
  | 'DB_VERIFIED'
  | 'CLOSING'
  | 'CLOSED'
  | 'REVOKED';
export type SessionCode =
  | 'INVALID_REQUEST'
  | 'ILLEGAL_TRANSITION'
  | 'UNTRUSTED_PROOF'
  | 'STALE_OBSERVATION'
  | 'IDENTITY_MISMATCH'
  | 'EXPIRED'
  | 'REVOKED'
  | 'CLOCK_INVALID'
  | 'SQL_PROOF_UNAVAILABLE'
  | 'MIGRATION_DISABLED'
  | 'OUTCOME_UNKNOWN'
  | 'INTERNAL_FAILURE';
type CreationSessionCode = 'DISPOSABLE_SETUP_REQUIRED' | 'CLEANUP_REQUIRED';
type SessionResult = Readonly<{
  ok: boolean;
  phase: SessionPhase;
  code?: SessionCode | CreationSessionCode;
  connectionAuthorized: false;
  migrationAuthorized: false;
  cleanup?: CleanupResult;
  sqlVerification?: 'NOT_VERIFIED' | 'SQL_VERIFIED';
}>;
const next: Readonly<Record<SessionPhase, readonly SessionPhase[]>> =
  Object.freeze({
    NEW: ['RESOURCE_CREATED', 'CLOSING', 'REVOKED'],
    RESOURCE_CREATED: ['EXTERNAL_VERIFIED', 'CLOSING', 'REVOKED'],
    EXTERNAL_VERIFIED: ['CONNECTABLE', 'CLOSING', 'REVOKED'],
    CONNECTABLE: ['DB_VERIFIED', 'CLOSING', 'REVOKED'],
    DB_VERIFIED: ['CLOSING', 'REVOKED'],
    CLOSING: ['CLOSED', 'REVOKED'],
    CLOSED: [],
    REVOKED: [],
  });
type Proof = {
  session: object;
  phase: SessionPhase;
  observedAt: number;
  identity: string;
  bootFingerprint: string | null;
};
// B3b producers are behind the closed setup gate; B4 SQL producers remain absent.
const attestations = new WeakMap<object, Proof>();
const sessions = new WeakMap<object, SessionCore>();
const identitySchema = z
  .string()
  .length(64)
  .regex(/^[a-f0-9]{64}$/);

function privateEntropy() {
  const allocated: Buffer[] = [];
  try {
    for (let index = 0; index < 3; index++) allocated.push(randomBytes(32));
    return {
      nonce: allocated[0],
      marker: allocated[1],
      password: allocated[2],
    };
  } catch {
    for (const buffer of allocated) buffer.fill(0);
    throw new Error('ENTROPY_FAILURE');
  }
}

class SessionCore {
  #phase: SessionPhase = 'NEW';
  #queue: Promise<void> = Promise.resolve();
  #closing = false;
  #lastTime: number;
  #deadline: number;
  #session = Object.freeze({});
  #identity: string | null = null;
  #bootFingerprint: string | null = null;
  // Foundation entropy is never target identity/credentials. The exact private
  // creation port owns Docker material, including after RESOURCE_CREATED.
  #secrets: { nonce: Buffer; marker: Buffer; password: Buffer } | null;
  #capabilities: CapabilityBoundary;
  #creationPort: OwnedDockerCreationPort | null = null;
  #creationFlight: Promise<SessionResult> | undefined;
  #externalFlight: Promise<SessionResult> | undefined;
  #cleanupFlight: Promise<SessionResult> | undefined;
  #resourcesMayExist = false;
  #sqlFlight: Promise<SessionResult> | undefined;
  #sqlVerified = false;
  constructor(private readonly clock: () => number) {
    const now = clock();
    if (!Number.isFinite(now) || now < 0) throw new Error('CLOCK_INVALID');
    this.#lastTime = now;
    this.#deadline = now + 120000;
    this.#secrets = privateEntropy();
    const boundary = createCapabilityBoundary();
    if (!('validate' in boundary)) throw new Error('INTERNAL_FAILURE');
    this.#capabilities = boundary;
  }
  private async locked<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.#queue;
    let unlock = () => {};
    this.#queue = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      unlock();
    }
  }
  private result(code?: SessionCode | CreationSessionCode): SessionResult {
    return Object.freeze({
      ok: code === undefined,
      phase: this.#phase,
      ...(code ? { code } : {}),
      connectionAuthorized: false,
      migrationAuthorized: false,
      ...(this.#sqlVerified
        ? { sqlVerification: 'SQL_VERIFIED' as const }
        : {}),
    });
  }
  private erase(): void {
    this.#sqlVerified = false;
    if (this.#secrets)
      for (const value of Object.values(this.#secrets)) value.fill(0);
    this.#secrets = null;
    this.#identity = null;
    this.#bootFingerprint = null;
  }
  private async invalidate(code: SessionCode): Promise<SessionResult> {
    if (this.#phase !== 'CLOSED') this.#phase = 'REVOKED';
    this.#closing = true;
    this.#creationPort?.revoke();
    this.erase();
    await this.#capabilities.revoke();
    return this.result(code);
  }
  private async check(): Promise<SessionCode | undefined> {
    if (this.#phase === 'REVOKED') return 'REVOKED';
    if (this.#phase === 'CLOSED') return undefined;
    let now: number;
    try {
      now = this.clock();
    } catch {
      await this.invalidate('CLOCK_INVALID');
      return 'CLOCK_INVALID';
    }
    if (!Number.isFinite(now) || now < this.#lastTime) {
      await this.invalidate('CLOCK_INVALID');
      return 'CLOCK_INVALID';
    }
    this.#lastTime = now;
    if (now >= this.#deadline) {
      await this.invalidate('EXPIRED');
      return 'EXPIRED';
    }
    return undefined;
  }
  async snapshot(): Promise<SessionResult> {
    return this.locked(async () => this.result(await this.check()));
  }
  async advance(phase: SessionPhase, proof?: unknown): Promise<SessionResult> {
    return this.locked(() => this.advanceLocked(phase, proof));
  }
  private async advanceLocked(
    phase: SessionPhase,
    proof?: unknown,
  ): Promise<SessionResult> {
    const invalid = await this.check();
    if (invalid) return this.result(invalid);
    if (this.#closing || !next[this.#phase].includes(phase))
      return this.invalidate('ILLEGAL_TRANSITION');
    if (phase === 'CLOSING' || phase === 'CLOSED' || phase === 'REVOKED')
      return this.invalidate('ILLEGAL_TRANSITION');
    const receipt =
      proof !== null && typeof proof === 'object'
        ? attestations.get(proof)
        : undefined;
    if (
      !receipt ||
      receipt.session !== this.#session ||
      receipt.phase !== phase
    )
      return this.invalidate('UNTRUSTED_PROOF');
    attestations.delete(proof as object);
    if (
      !Number.isFinite(receipt.observedAt) ||
      receipt.observedAt > this.#lastTime ||
      this.#lastTime - receipt.observedAt > 1000
    )
      return this.invalidate('STALE_OBSERVATION');
    if (
      !identitySchema.safeParse(receipt.identity).success ||
      (this.#identity !== null && this.#identity !== receipt.identity)
    )
      return this.invalidate('IDENTITY_MISMATCH');
    if (phase === 'RESOURCE_CREATED') {
      if (receipt.bootFingerprint !== null)
        return this.invalidate('IDENTITY_MISMATCH');
    } else {
      if (
        !identitySchema.safeParse(receipt.bootFingerprint).success ||
        (this.#bootFingerprint !== null &&
          this.#bootFingerprint !== receipt.bootFingerprint)
      )
        return this.invalidate('IDENTITY_MISMATCH');
      this.#bootFingerprint = receipt.bootFingerprint;
    }
    this.#identity = receipt.identity;
    this.#phase = phase;
    return this.result();
  }
  acquireCreatedPhase(input?: unknown): Promise<SessionResult> {
    if (input !== undefined)
      return Promise.resolve(this.result('INVALID_REQUEST'));
    if (this.#closing) return Promise.resolve(this.result('REVOKED'));
    this.#creationFlight ??= this.locked(async () => {
      try {
        const invalid = await this.check();
        if (invalid) return this.result(invalid);
        if (this.#closing || this.#phase !== 'NEW')
          return this.result('ILLEGAL_TRANSITION');
        // Loaded only on explicit setup. No infrastructure imports at construction.
        // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-unsafe-assignment -- Fixed lazy local module, not a caller target/proof.
        const module: typeof import('./docker-engine-adapter') = require('./docker-engine-adapter');
        const afterImport = await this.check();
        if (afterImport || this.#closing)
          return this.result(afterImport ?? 'REVOKED');
        const created = module.createOwnedDockerCreationPort();
        if (!created.ok) return this.invalidate('INTERNAL_FAILURE');
        this.#creationPort = created.value;
        // Only this Core holds this port. Do not substitute #secrets for the
        // target material or expose the port/receipt through the public handle.
        const port = created.value;
        const tightened = port.tightenDeadline(this.#deadline);
        if (!tightened.ok) return this.invalidate('EXPIRED');
        this.#resourcesMayExist = true;
        const result = await port.createStoppedAndInspect();
        const after = await this.check();
        if (!result.ok && result.code === 'DISPOSABLE_SETUP_REQUIRED')
          this.#resourcesMayExist = false;
        if (after || this.#closing) return this.result(after ?? 'REVOKED');
        if (!result.ok) {
          if (result.code === 'DISPOSABLE_SETUP_REQUIRED')
            return this.result(result.code);
          return this.invalidate(
            result.code === 'OUTCOME_UNKNOWN'
              ? 'OUTCOME_UNKNOWN'
              : 'INTERNAL_FAILURE',
          );
        }
        const consumed = port.consumeCreatedReceipt(result.receipt);
        if (!consumed.ok) return this.invalidate('UNTRUSTED_PROOF');
        const proof = Object.freeze({});
        attestations.set(proof, {
          session: this.#session,
          phase: 'RESOURCE_CREATED',
          observedAt: consumed.value.observedAtMonotonicMs,
          identity: consumed.value.identityFingerprint,
          bootFingerprint: null,
        });
        return this.advanceLocked('RESOURCE_CREATED', proof);
      } catch {
        return this.invalidate('INTERNAL_FAILURE');
      }
    });
    return this.#creationFlight;
  }
  acquireExternalPhase(input?: unknown): Promise<SessionResult> {
    if (input !== undefined)
      return Promise.resolve(this.result('INVALID_REQUEST'));
    if (this.#closing) return Promise.resolve(this.result('REVOKED'));
    this.#externalFlight ??= this.locked(async () => {
      const invalid = await this.check();
      if (invalid) return this.result(invalid);
      if (
        this.#closing ||
        this.#phase !== 'RESOURCE_CREATED' ||
        !this.#creationPort
      )
        return this.result('ILLEGAL_TRANSITION');
      try {
        const port = this.#creationPort;
        const result = await port.startAndVerifyExternal();
        const after = await this.check();
        if (after || this.#closing) return this.result(after ?? 'REVOKED');
        if (!result.ok)
          return this.invalidate(
            result.code === 'OUTCOME_UNKNOWN'
              ? 'OUTCOME_UNKNOWN'
              : 'IDENTITY_MISMATCH',
          );
        const consumed = port.consumeExternalReceipt(result.receipt);
        if (!consumed.ok) return this.invalidate('UNTRUSTED_PROOF');
        const proof = Object.freeze({});
        attestations.set(proof, {
          session: this.#session,
          phase: 'EXTERNAL_VERIFIED',
          observedAt: consumed.value.observedAtMonotonicMs,
          identity: consumed.value.identityFingerprint,
          bootFingerprint: consumed.value.bootFingerprint,
        });
        return this.advanceLocked('EXTERNAL_VERIFIED', proof);
      } catch {
        return this.invalidate('INTERNAL_FAILURE');
      }
    });
    return this.#externalFlight;
  }
  verifyDatabase(input?: unknown): Promise<SessionResult> {
    if (input !== undefined)
      return Promise.resolve(this.result('INVALID_REQUEST'));
    if (this.#closing) return Promise.resolve(this.result('REVOKED'));
    this.#sqlFlight ??= this.locked(async () => {
      const invalid = await this.check();
      if (invalid) return this.result(invalid);
      if (
        this.#phase !== 'EXTERNAL_VERIFIED' ||
        !this.#creationPort ||
        this.#closing
      )
        return this.result('ILLEGAL_TRANSITION');
      try {
        const result = await this.#creationPort.verifySqlIdentity();
        const after = await this.check();
        if (after || this.#closing) return this.result(after ?? 'REVOKED');
        if (!result.ok)
          return this.invalidate(
            result.code === 'SQL_OUTCOME_UNKNOWN'
              ? 'OUTCOME_UNKNOWN'
              : 'IDENTITY_MISMATCH',
          );
        if (
          !('receipt' in result) ||
          !this.#creationPort.consumeSqlReceipt(result.receipt).ok ||
          this.#creationPort.sqlStatus() !== 'SQL_VERIFIED'
        )
          return this.invalidate('UNTRUSTED_PROOF');
        this.#sqlVerified = true;
        return this.result();
      } catch {
        return this.invalidate('INTERNAL_FAILURE');
      }
    });
    // Separate close composition runs after the FIFO operation releases its lock.
    return this.#sqlFlight.then(async (result) => {
      if (result.ok)
        return this.locked(async () => {
          const invalid = await this.check();
          if (invalid || this.#closing)
            return this.result(invalid ?? 'REVOKED');
          if (this.#creationPort?.sqlStatus() !== 'SQL_VERIFIED')
            return this.invalidate('UNTRUSTED_PROOF');
          return this.result();
        });
      const closed = await this.close();
      return Object.freeze({
        ...result,
        ...(closed.cleanup ? { cleanup: closed.cleanup } : {}),
      });
    });
  }
  async request(
    permission: unknown,
    payload?: unknown,
  ): Promise<SessionResult> {
    return this.locked(async () => {
      const invalid = await this.check();
      if (invalid) return this.result(invalid);
      if (this.#closing || this.#phase === 'CLOSED')
        return this.result('REVOKED');
      if (payload !== undefined) return this.result('INVALID_REQUEST');
      if (permission === 'MIGRATE') return this.result('MIGRATION_DISABLED');
      if (permission !== 'CONNECT') return this.result('INVALID_REQUEST');
      // Even internal simulated DB_VERIFIED is not a B4 acquisition proof.
      return this.result('SQL_PROOF_UNAVAILABLE');
    });
  }
  async validate(handle: unknown, permission?: unknown) {
    return this.locked(async () => {
      await this.check();
      return this.#capabilities.validate(handle, permission);
    });
  }
  async revoke(reason: unknown = 'REVOKED'): Promise<SessionResult> {
    this.#closing = true;
    if (this.#phase !== 'CLOSED') this.#phase = 'REVOKED';
    this.#creationPort?.revoke();
    return this.locked(() =>
      this.invalidate(
        reason === 'OUTCOME_UNKNOWN' ? 'OUTCOME_UNKNOWN' : 'REVOKED',
      ),
    );
  }
  close(): Promise<SessionResult> {
    this.#closing = true;
    this.#creationPort?.revoke();
    this.erase();
    if (this.#resourcesMayExist && this.#phase !== 'CLOSED')
      this.#phase = 'REVOKED';
    this.#cleanupFlight ??= (async () => {
      await this.#capabilities.revoke();
      // Settle port work outside Core FIFO: acquireCreated/acquireExternal hold
      // it while awaiting the port. Cleanup must never wait for itself to unlock.
      const cleanup = this.#creationPort
        ? await this.#creationPort.cleanupOwned()
        : undefined;
      return this.locked(async () => {
        await this.check();
        if (this.#resourcesMayExist) {
          await this.invalidate('OUTCOME_UNKNOWN');
          return Object.freeze({
            ...this.result(
              cleanup?.status === 'COMPLETE' ? undefined : 'CLEANUP_REQUIRED',
            ),
            ...(cleanup ? { cleanup } : {}),
          });
        }
        if (this.#phase === 'REVOKED' || this.#phase === 'CLOSED')
          return this.result();
        this.#phase = 'CLOSING';
        this.erase();
        // B3a has no external resources. Future teardown must complete before CLOSED.
        this.#phase = 'CLOSED';
        return this.result();
      });
    })();
    return this.#cleanupFlight;
  }
}

/** No setup/inspection/SQL API. Caller claims cannot advance private state. */
export function createOwnedPostgresHarness(input?: unknown) {
  if (input !== undefined)
    return Object.freeze({
      ok: false as const,
      code: 'INVALID_REQUEST' as const,
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  try {
    const core = new SessionCore(() => performance.now());
    const handle = Object.freeze({
      snapshot: () => core.snapshot(),
      createStopped: (input?: unknown) => core.acquireCreatedPhase(input),
      verifyExternal: (input?: unknown) => core.acquireExternalPhase(input),
      verifyDatabase: (input?: unknown) => core.verifyDatabase(input),
      requestConnect: (payload?: unknown) => core.request('CONNECT', payload),
      requestMigration: (payload?: unknown) => core.request('MIGRATE', payload),
      validateCapability: (capability: unknown, permission?: unknown) =>
        core.validate(capability, permission),
      revoke: (reason?: unknown) => core.revoke(reason),
      close: () => core.close(),
    });
    sessions.set(handle, core);
    return Object.freeze({
      ok: true as const,
      value: handle,
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  } catch {
    return Object.freeze({
      ok: false as const,
      code: 'INTERNAL_FAILURE' as const,
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  }
}

/** Fixed smoke only. No caller-created target, permission or session handle. */
export async function runOwnedPostgresSmoke(input?: unknown) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-unsafe-assignment -- Fixed local module, no business configuration.
  const adapter: typeof import('./docker-engine-adapter') = require('./docker-engine-adapter');
  return adapter.runSignedPostgresSmoke(input);
}
