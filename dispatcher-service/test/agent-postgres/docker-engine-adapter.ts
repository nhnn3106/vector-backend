import { request, type ClientRequest, type IncomingMessage } from 'node:http';
import { TextDecoder } from 'node:util';
import { performance } from 'node:perf_hooks';
import { createHash, randomBytes, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { executeApprovedAgentMigrations } from './agent-migration-executor';
import {
  createOwnedDisposableNetwork,
  createOwnedStoppedContainer,
  startOwnedContainer,
  writeOwnedMarker,
} from './docker-engine-mutations';
import { z } from 'zod';
import { PROVISIONAL_POSTGRES_PROFILE } from './postgres-image-profile';
import {
  TargetCreationRecordSchema,
  TARGET_DATA_SOURCE_FLAGS,
} from './target-contracts';
import { checkTargetConsistency } from './target-guard';
import type {
  OwnedSqlProbeRequest,
  SqlFailureSubstage,
  SqlProbeResult,
} from './postgres-identity-probes';

const ownedSqlRequests = new WeakMap<object, () => boolean>();
const agentDataSourceTargets = new WeakMap<
  object,
  { target: object; valid: () => boolean }
>();
const approvedAgentMigrations = new WeakMap<object, () => boolean>();
/** Predicate only. Neither arbitrary connection options nor a parsed proof can mint it. */
export function isOwnedAgentDataSourceTarget(
  target: unknown,
  permit: unknown,
): boolean {
  if (!target || typeof target !== 'object') return false;
  if (!permit || typeof permit !== 'object') return false;
  const member = agentDataSourceTargets.get(permit);
  return member?.target === target && member.valid();
}
/** A signed, session-bound permit is registered only by the migration runner. */
export function isApprovedAgentMigrationRequest(
  request: unknown,
): request is import('./agent-migration-executor').AgentMigrationRequest {
  return (
    request !== null &&
    typeof request === 'object' &&
    approvedAgentMigrations.get(request)?.() === true
  );
}
type SmokeMutation = 'NETWORK_CREATE' | 'CONTAINER_CREATE' | 'START' | 'MARKER';
const smokeMutations = new WeakMap<
  object,
  {
    operation: SmokeMutation;
    socket: string;
    digest: string;
    valid: () => boolean;
  }
>();
/** Consumes existing membership only; cannot issue authority or read credentials. */
export function consumeOwnedSmokeMutation(
  token: unknown,
  operation: unknown,
  socket: unknown,
  payload: unknown,
): boolean {
  if (!token || typeof token !== 'object') return false;
  const member = smokeMutations.get(token);
  smokeMutations.delete(token);
  try {
    return (
      !!member &&
      member.operation === operation &&
      member.socket === socket &&
      member.digest ===
        createHash('sha256').update(JSON.stringify(payload)).digest('hex') &&
      member.valid()
    );
  } catch {
    return false;
  }
}
/** Membership predicate only. Cannot register, mint, read credentials or authorize CONNECT. */
export function isOwnedSqlProbeRequest(
  input: unknown,
): input is OwnedSqlProbeRequest {
  if (!input || typeof input !== 'object') return false;
  try {
    return ownedSqlRequests.get(input)?.() === true;
  } catch {
    return false;
  }
}
import {
  decodeOwnershipMarkerArchive,
  validateCleanupContainerInspection,
  validateCleanupAttachedNetworkInspection,
  validateCleanupEmptyNetworkInspection,
  validateCleanupMarkerArchive,
  dockerFailure,
  FullDockerIdSchema,
  MARKER_ARCHIVE_MAX_BYTES,
  OWNERSHIP_MARKER_PATH,
  validateContainerExpectation,
  validateEngineInfo,
  validateEngineVersion,
  describeInitialEngineInfo,
  validateLifecycleExpectation,
  validateRawLifecycleContainerInspection,
  validateEmptyNetworkExpectation,
  validateRawEmptyOwnedNetworkInspection,
  validatePendingCreationDescription,
  validateRawCreatedContainerInspection,
  validateRawContainerInspection,
  validateRawImageInspection,
  validateRawNetworkInspection,
  type DockerErrorCode,
  type DockerResult,
} from './docker-inspection';

export const DOCKER_REQUEST_DEADLINE_MS = 5000;
export const DOCKER_JSON_MAX_BYTES = 1048576;
const forbiddenEnvironment = new Set([
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'DOCKER_API_VERSION',
]);

/** Private producer boundary; B3b must wire actual create responses, never caller JSON. */
class PendingCreationStore {
  #records = new WeakMap<
    object,
    {
      owner: object;
      record: Extract<
        ReturnType<typeof validatePendingCreationDescription>,
        { ok: true }
      >['value'];
      captured?: Extract<
        ReturnType<typeof validateRawCreatedContainerInspection>,
        { ok: true }
      >['value'];
      inFlight?: Promise<
        ReturnType<typeof validateRawCreatedContainerInspection>
      >;
      rejected: boolean;
    }
  >();
  retain(
    owner: object,
    rawCreateResponse: unknown,
    privateDraft: unknown,
  ): object | undefined {
    try {
      const response = z
        .strictObject({ Id: FullDockerIdSchema, Warnings: z.tuple([]) })
        .parse(rawCreateResponse);
      const checked = validatePendingCreationDescription(privateDraft);
      if (!checked.ok || checked.value.containerId !== response.Id)
        return undefined;
      const handle = Object.freeze({});
      this.#records.set(handle, {
        owner,
        record: checked.value,
        rejected: false,
      });
      return handle;
    } catch {
      return undefined;
    }
  }
  lookup(owner: object, handle: unknown) {
    if (handle === null || typeof handle !== 'object') return undefined;
    const record = this.#records.get(handle);
    return record?.owner === owner ? record : undefined;
  }
  discard(owner: object, handle: object): void {
    const entry = this.lookup(owner, handle);
    if (entry) {
      entry.rejected = true;
      this.#records.delete(handle);
    }
  }
}
// No production producer exists until the separately approved create lifecycle.
const pendingCreations = new PendingCreationStore();
const observationInternals = new WeakMap<
  object,
  {
    owner: object;
    socketPath: string;
    observed: (path: string) => Promise<DockerResult<unknown>>;
    daemon: () => string | undefined;
    bindAdmission: (check: () => boolean) => void;
  }
>();

// Private fixed-route transport. No CLI, URL fallback, public request or injection.
function collect(
  socketPath: string,
  path: string,
  archive: boolean,
): Promise<DockerResult<Buffer>> {
  return new Promise((resolve) => {
    let settled = false;
    let connection: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    const limit = archive ? MARKER_ARCHIVE_MAX_BYTES : DOCKER_JSON_MAX_BYTES;
    const timer = setTimeout(
      () => finish(dockerFailure('TIMEOUT')),
      DOCKER_REQUEST_DEADLINE_MS,
    );
    function finish(result: DockerResult<Buffer>): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
      if (!result.ok) {
        // Destroy without passing provider errors (which could contain secrets).
        response?.destroy();
        connection?.destroy();
      }
    }
    try {
      connection = request(
        {
          socketPath,
          path,
          method: 'GET',
          agent: false,
          headers: {
            Accept: archive ? 'application/x-tar' : 'application/json',
          },
        },
        (message) => {
          response = message;
          if (settled) {
            message.destroy();
            return;
          }
          message.on('error', () => finish(dockerFailure('TRANSPORT_ERROR')));
          message.on('aborted', () => finish(dockerFailure('BODY_TRUNCATED')));
          message.on('close', () => {
            if (!settled) finish(dockerFailure('BODY_TRUNCATED'));
          });
          if (
            !message.statusCode ||
            message.statusCode < 200 ||
            message.statusCode >= 300
          ) {
            finish(dockerFailure('HTTP_STATUS'));
            return;
          }
          const contentType = message.headers['content-type'];
          const encoding = message.headers['content-encoding'];
          if (
            typeof contentType !== 'string' ||
            !new RegExp(
              archive
                ? '^application/x-tar(?:;|$)'
                : '^application/json(?:;|$)',
            ).test(contentType) ||
            (encoding !== undefined && encoding !== 'identity')
          ) {
            finish(dockerFailure('RESPONSE_INVALID'));
            return;
          }
          const length = message.headers['content-length'];
          if (
            length !== undefined &&
            (typeof length !== 'string' ||
              !/^(0|[1-9][0-9]{0,9})$/.test(length))
          ) {
            finish(dockerFailure('RESPONSE_INVALID'));
            return;
          }
          const expected = length === undefined ? undefined : Number(length);
          if (expected !== undefined && expected > limit) {
            finish(dockerFailure('BODY_TOO_LARGE'));
            return;
          }
          let size = 0;
          const chunks: Buffer[] = [];
          message.on('data', (chunk: unknown) => {
            if (settled) return;
            if (!Buffer.isBuffer(chunk)) {
              finish(dockerFailure('RESPONSE_INVALID'));
              return;
            }
            size += chunk.length;
            if (size > limit) {
              finish(dockerFailure('BODY_TOO_LARGE'));
              return;
            }
            chunks.push(chunk);
          });
          message.on('end', () => {
            if (
              !message.complete ||
              (expected !== undefined && size !== expected)
            ) {
              finish(dockerFailure('BODY_TRUNCATED'));
              return;
            }
            finish(
              Object.freeze({
                ok: true,
                value: Buffer.concat(chunks, size),
                connectionAuthorized: false,
              }),
            );
          });
        },
      );
      connection.on('error', () => finish(dockerFailure('TRANSPORT_ERROR')));
      connection.end();
    } catch {
      finish(dockerFailure('TRANSPORT_ERROR'));
    }
  });
}

async function json(
  socketPath: string,
  path: string,
): Promise<DockerResult<unknown>> {
  const response = await collect(socketPath, path, false);
  if (!response.ok) return response;
  try {
    const value: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(response.value),
    );
    return Object.freeze({ ok: true, value, connectionAuthorized: false });
  } catch {
    return dockerFailure('MALFORMED_JSON');
  }
}

function boundary(): DockerResult<string> {
  if (
    Object.keys(process.env).some((key) =>
      forbiddenEnvironment.has(key.toUpperCase()),
    )
  )
    return dockerFailure('ENVIRONMENT_CONTAMINATION');
  const socketPath =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\docker_engine'
      : process.platform === 'linux'
        ? '/var/run/docker.sock'
        : undefined;
  return socketPath
    ? Object.freeze({
        ok: true,
        value: socketPath,
        connectionAuthorized: false,
      })
    : dockerFailure('UNSUPPORTED_PLATFORM');
}

/** Observations only. B3 must establish private ownership and issue capabilities. */
export function createDockerObservationAdapter(input?: unknown) {
  if (input !== undefined) return dockerFailure('INVALID_REQUEST');
  const target = boundary();
  if (!target.ok) return target;
  const socketPath = target.value;
  const observationOwner = Object.freeze({});
  const creationTimes = new Map<string, string>();
  let pinnedDaemonId: string | undefined;
  let identityRejected = false;
  let admitted = () => true;
  let capture:
    Promise<ReturnType<typeof describeInitialEngineInfo>> | undefined;
  async function version() {
    if (!admitted()) return dockerFailure('INVALID_REQUEST');
    if (identityRejected) return dockerFailure('CONTAINER_MISMATCH');
    const current = boundary();
    if (!current.ok) return current;
    if (current.value !== socketPath)
      return dockerFailure('UNSUPPORTED_PLATFORM');
    const raw = await json(socketPath, '/version');
    if (!admitted()) return dockerFailure('INVALID_REQUEST');
    return raw.ok ? validateEngineVersion(raw.value) : raw;
  }
  async function observed(path: string): Promise<DockerResult<unknown>> {
    if (!admitted()) return dockerFailure('INVALID_REQUEST');
    if (identityRejected) return dockerFailure('CONTAINER_MISMATCH');
    const supported = await version();
    if (!supported.ok) return supported;
    if (!admitted()) return dockerFailure('INVALID_REQUEST');
    if (pinnedDaemonId) {
      const info = await json(socketPath, '/v1.48/info');
      if (!admitted()) return dockerFailure('INVALID_REQUEST');
      const identity = info.ok
        ? validateEngineInfo(info.value, pinnedDaemonId)
        : info;
      if (!identity.ok) {
        identityRejected = true;
        return identity;
      }
      if (path === '/info') return info;
    }
    const result = await json(socketPath, `/v1.48${path}`);
    if (!admitted()) return dockerFailure('INVALID_REQUEST');
    // A concurrent mismatch must also prevent a late successful observation.
    return identityRejected ? dockerFailure('CONTAINER_MISMATCH') : result;
  }
  const adapter = Object.freeze({
    async inspectCreatedContainer(handle: unknown) {
      const pending = pendingCreations.lookup(observationOwner, handle);
      if (!pending || pending.rejected || !pinnedDaemonId)
        return dockerFailure('INVALID_REQUEST');
      if (pending.inFlight) return pending.inFlight;
      pending.inFlight = (async () => {
        try {
          const startedAt = performance.now();
          const raw = await observed(
            `/containers/${pending.record.containerId}/json`,
          );
          const completedAt = performance.now();
          // A discarded/revoked handle cannot receive a late timestamp pin.
          if (
            pending.rejected ||
            pendingCreations.lookup(observationOwner, handle) !== pending
          )
            return dockerFailure('INVALID_REQUEST');
          if (
            !Number.isFinite(startedAt) ||
            startedAt < 0 ||
            !Number.isFinite(completedAt) ||
            completedAt < startedAt ||
            completedAt - startedAt > 1000
          ) {
            pending.rejected = true;
            return dockerFailure('TIMEOUT');
          }
          const result = raw.ok
            ? validateRawCreatedContainerInspection(raw.value, pending.record)
            : raw;
          if (!result.ok) {
            pending.rejected = true;
            return result;
          }
          const prior = creationTimes.get(pending.record.containerId);
          if (
            (prior && prior !== result.value.createdAt) ||
            (pending.captured &&
              pending.captured.createdAt !== result.value.createdAt)
          ) {
            pending.rejected = true;
            return dockerFailure('CONTAINER_MISMATCH');
          }
          if (!pending.captured)
            pending.captured = Object.freeze({ ...result.value });
          if (!prior)
            creationTimes.set(
              pending.record.containerId,
              result.value.createdAt,
            );
          return result;
        } catch {
          pending.rejected = true;
          return dockerFailure('RESPONSE_INVALID');
        }
      })();
      try {
        return await pending.inFlight;
      } finally {
        pending.inFlight = undefined;
      }
    },
    async getVersion() {
      if (!pinnedDaemonId) return version();
      const info = await observed('/info');
      return info.ok ? version() : info;
    },
    async captureInitialDaemonIdentity(input?: unknown) {
      if (input !== undefined) return dockerFailure('INVALID_REQUEST');
      if (identityRejected) return dockerFailure('CONTAINER_MISMATCH');
      if (pinnedDaemonId) {
        const raw = await observed('/info');
        return raw.ok ? validateEngineInfo(raw.value, pinnedDaemonId) : raw;
      }
      // Single initial capture; concurrent callers cannot pin different identities.
      capture ??= (async () => {
        const raw = await observed('/info');
        const identity = raw.ok ? describeInitialEngineInfo(raw.value) : raw;
        if (identity.ok) pinnedDaemonId = identity.value.daemonId;
        else identityRejected = true;
        return identity;
      })();
      return capture;
    },
    async inspectLifecycleContainer(expected: unknown) {
      const checked = validateLifecycleExpectation(expected);
      if (!checked.ok) return checked;
      if (!pinnedDaemonId) return dockerFailure('INVALID_REQUEST');
      const captured = creationTimes.get(checked.value.record.containerId);
      if (captured !== undefined && captured !== checked.value.createdAt)
        return dockerFailure('CONTAINER_MISMATCH');
      const raw = await observed(
        `/containers/${checked.value.record.containerId}/json`,
      );
      return raw.ok
        ? validateRawLifecycleContainerInspection(raw.value, checked.value)
        : raw;
    },
    async inspectEmptyOwnedNetwork(expected: unknown) {
      const checked = validateEmptyNetworkExpectation(expected);
      if (!checked.ok) return checked;
      if (!pinnedDaemonId) return dockerFailure('INVALID_REQUEST');
      const raw = await observed(`/networks/${checked.value.networkId}`);
      return raw.ok
        ? validateRawEmptyOwnedNetworkInspection(raw.value, checked.value)
        : raw;
    },
    async getInfo(expectedDaemonId: unknown) {
      if (
        typeof expectedDaemonId !== 'string' ||
        !/^[A-Za-z0-9_.:-]{1,128}$(?![\s\S])/.test(expectedDaemonId)
      )
        return dockerFailure('INVALID_REQUEST');
      const raw = await observed('/info');
      return raw.ok ? validateEngineInfo(raw.value, expectedDaemonId) : raw;
    },
    async inspectProfileImage() {
      const raw = await observed(
        `/images/postgres@${PROVISIONAL_POSTGRES_PROFILE.image.platformManifestDigest}/json`,
      );
      return raw.ok ? validateRawImageInspection(raw.value) : raw;
    },
    async inspectContainer(expected: unknown) {
      const checked = validateContainerExpectation(expected);
      if (!checked.ok) return checked;
      const captured = creationTimes.get(checked.value.record.containerId);
      if (captured !== undefined && captured !== checked.value.createdAt)
        return dockerFailure('CONTAINER_MISMATCH');
      const raw = await observed(
        `/containers/${checked.value.record.containerId}/json`,
      );
      return raw.ok
        ? validateRawContainerInspection(raw.value, checked.value)
        : raw;
    },
    async inspectNetwork(record: unknown) {
      const checked = TargetCreationRecordSchema.safeParse(record);
      if (!checked.success) return dockerFailure('INVALID_REQUEST');
      const raw = await observed(`/networks/${checked.data.networkId}`);
      return raw.ok
        ? validateRawNetworkInspection(raw.value, checked.data)
        : raw;
    },
    async readOwnershipMarker(containerId: unknown) {
      const checked = FullDockerIdSchema.safeParse(containerId);
      if (!checked.success) return dockerFailure('INVALID_REQUEST');
      const supported = pinnedDaemonId
        ? await observed('/info')
        : await version();
      if (!supported.ok) return supported;
      if (!admitted()) return dockerFailure('INVALID_REQUEST');
      const raw = await collect(
        socketPath,
        `/v1.48/containers/${checked.data}/archive?path=${encodeURIComponent(OWNERSHIP_MARKER_PATH)}`,
        true,
      );
      if (!admitted()) return dockerFailure('INVALID_REQUEST');
      return raw.ok ? decodeOwnershipMarkerArchive(raw.value) : raw;
    },
  });
  observationInternals.set(adapter, {
    owner: observationOwner,
    socketPath,
    observed,
    daemon: () => (identityRejected ? undefined : pinnedDaemonId),
    bindAdmission: (check) => {
      admitted = check;
    },
  });
  return Object.freeze({
    ok: true as const,
    value: adapter,
    connectionAuthorized: false as const,
  });
}

export type DockerObservationAdapter = Extract<
  ReturnType<typeof createDockerObservationAdapter>,
  { ok: true }
>['value'];
export type DockerObservationError = DockerErrorCode;

// A real DISPOSABLE-SETUP issuer is deliberately not implemented in this component.
const disposableSetupAuthorized = false;
export type CreationCode =
  | 'INVALID_REQUEST'
  | 'INVALID_STATE'
  | 'IDENTITY_MISMATCH'
  | 'STALE_OBSERVATION'
  | 'EXPIRED'
  | 'REVOKED'
  | 'CLOCK_INVALID'
  | 'OUTCOME_UNKNOWN'
  | 'DOCKER_REJECTED'
  | 'INTERNAL_FAILURE'
  | 'DISPOSABLE_SETUP_REQUIRED';
type CreationFailure = Readonly<{
  ok: false;
  code: CreationCode;
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;
type CreatedIdentity = Readonly<{
  phase: 'RESOURCE_CREATED';
  containerId: string;
  networkId: string;
  daemonId: string;
  createdAt: string;
  identityFingerprint: string;
  observedAtMonotonicMs: number;
  bootFingerprint: null;
}>;
type CreatedResult =
  | CreationFailure
  | Readonly<{
      ok: true;
      receipt: object;
      connectionAuthorized: false;
      migrationAuthorized: false;
    }>;
type ConsumedCreatedResult =
  | CreationFailure
  | Readonly<{
      ok: true;
      value: CreatedIdentity;
      connectionAuthorized: false;
      migrationAuthorized: false;
    }>;
export interface OwnedDockerCreationPort {
  verifySqlIdentity(input?: unknown): Promise<OwnedSqlIdentityResult>;
  consumeSqlReceipt(receipt: unknown): SqlProbeResult;
  sqlStatus(): 'NOT_VERIFIED' | 'SQL_VERIFIED';
  agentDataSourceTarget?():
    | Readonly<{ ok: false }>
    | Readonly<{ ok: true; target: object; permit: object }>;
  agentMigrationRequest?(
    target: unknown,
    permit: unknown,
  ):
    | Readonly<{ ok: false }>
    | Readonly<{
        ok: true;
        request: import('./agent-migration-executor').AgentMigrationRequest;
      }>;
  cleanupOwned(input?: unknown): Promise<CleanupResult>;
  tightenDeadline(absoluteMonotonicMs: unknown):
    | CreationFailure
    | Readonly<{
        ok: true;
        connectionAuthorized: false;
        migrationAuthorized: false;
      }>;
  createStoppedAndInspect(input?: unknown): Promise<CreatedResult>;
  consumeCreatedReceipt(receipt: unknown): ConsumedCreatedResult;
  startAndVerifyExternal(input?: unknown): Promise<CreatedResult>;
  consumeExternalReceipt(receipt: unknown):
    | CreationFailure
    | Readonly<{
        ok: true;
        value: Readonly<{
          identityFingerprint: string;
          bootFingerprint: string;
          observedAtMonotonicMs: number;
        }>;
        connectionAuthorized: false;
        migrationAuthorized: false;
      }>;
  revoke(): void;
}
type OwnedSqlIdentityResult =
  SqlProbeResult | Readonly<{ ok: true; receipt: object }>;
const creationFailure = (code: CreationCode): CreationFailure =>
  Object.freeze({
    ok: false,
    code,
    connectionAuthorized: false,
    migrationAuthorized: false,
  });
const fingerprint = (values: unknown[]): string =>
  createHash('sha256')
    .update('vector.agent.owned-create.v1\0', 'utf8')
    .update(JSON.stringify(values), 'utf8')
    .digest('hex');

class CreationAborted extends Error {
  constructor(readonly code: CreationCode) {
    super(code);
  }
}

export type CleanupResult = Readonly<{
  status:
    | 'NOT_REQUIRED'
    | 'PENDING'
    | 'QUIESCING'
    | 'VERIFYING'
    | 'COMPLETE'
    | 'REFUSED'
    | 'ORPHANED'
    | 'OUTCOME_UNKNOWN';
  code?:
    | 'INVALID_REQUEST'
    | 'MISSING_CREATION_PROVENANCE'
    | 'INCOMPLETE_EVIDENCE'
    | 'OWNERSHIP_MISMATCH'
    | 'DAEMON_MISMATCH'
    | 'BOOT_MISMATCH'
    | 'MARKER_MISMATCH'
    | 'NETWORK_ATTACHED'
    | 'STALE_OBSERVATION'
    | 'CLEANUP_EXPIRED'
    | 'CLOCK_INVALID'
    | 'IN_FLIGHT_UNSETTLED'
    | 'UNSUPPORTED_RESPONSE'
    | 'OBSERVATION_BUDGET_EXHAUSTED'
    | 'OUTCOME_UNKNOWN';
  container: 'NOT_CREATED' | 'ABSENT_VERIFIED' | 'RETAINED' | 'UNKNOWN';
  network: 'NOT_CREATED' | 'ABSENT_VERIFIED' | 'RETAINED' | 'UNKNOWN';
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;
type MarkerStage =
  | 'NOT_SENT'
  | 'WRITE_IN_FLIGHT'
  | 'OUTCOME_UNKNOWN'
  | 'ACKNOWLEDGED'
  | 'READ_BACK_VERIFIED';
type CleanupIntent = Readonly<{
  operationalDeadline: number;
  cleanupDeadline: number;
  daemonId: string;
  profile: typeof PROVISIONAL_POSTGRES_PROFILE;
  profileIdentity: string;
  sessionNonce: string;
  labels: Readonly<Record<string, string>>;
  database: string;
  user: string;
  dataDirectory: '/var/lib/postgresql/data';
  environment: readonly Readonly<{ name: string; valueDigest: string }>[];
  markerDigest: string;
  digestRepresentation: 'TOKEN_HEX_UTF8_SHA256_V1';
}>;
type CleanupEvidence = Readonly<{
  version: number;
  intent: CleanupIntent;
  network: Readonly<{
    stage: 'CANDIDATE_ONLY' | 'CREATE_ACKNOWLEDGED';
    id?: string;
  }> | null;
  container: Readonly<{
    stage:
      | 'CANDIDATE_ONLY'
      | 'CREATE_ACKNOWLEDGED'
      | 'CONTAINER_IDENTITY_VERIFIED'
      | 'RUNNING_IDENTITY_VERIFIED';
    id?: string;
    createdAt?: string;
    actualHostPort?: number;
    boot?: Readonly<{ startedAt: string; pid: number; restartCount: 0 }>;
  }> | null;
  startDispatched: boolean;
  marker: MarkerStage;
}>;
// Separate runtime membership from the descriptive nonsecret ledger. No public
// mint/record/token/permit API exists. Core owns the exact unexposed port reference.
const cleanupOwners = new WeakMap<CleanupOwner, object>();
type CleanupMutation = 'STOP' | 'CONTAINER_REMOVE' | 'NETWORK_REMOVE';
// Private accounting only. T2 still needs fresh security proof before fixed I/O.
class CleanupAdmissionBook {
  #observations = 0;
  #slots = new Set<CleanupMutation>();
  #tokens = new WeakMap<
    object,
    Readonly<{ owner: object; action: CleanupMutation; epoch: number }>
  >();
  constructor(private readonly owner: object) {}
  observe(): boolean {
    if (this.#observations >= 32) return false;
    this.#observations++;
    return true;
  }
  reserve(action: CleanupMutation, epoch: number): object | undefined {
    if (
      !['STOP', 'CONTAINER_REMOVE', 'NETWORK_REMOVE'].includes(action) ||
      !Number.isSafeInteger(epoch) ||
      epoch < 0 ||
      this.#slots.has(action)
    )
      return undefined;
    this.#slots.add(action);
    const token = Object.freeze(Object.create(null) as object);
    this.#tokens.set(
      token,
      Object.freeze({ owner: this.owner, action, epoch }),
    );
    return token;
  }
  consume(token: object, action: CleanupMutation, epoch: number): boolean {
    const entry = this.#tokens.get(token);
    this.#tokens.delete(token);
    return (
      !!entry &&
      entry.owner === this.owner &&
      entry.action === action &&
      entry.epoch === epoch
    );
  }
  unused(): boolean {
    return this.#observations === 0 && this.#slots.size === 0;
  }
}
class CleanupOwner {
  #status: CleanupResult['status'] = 'PENDING';
  #epoch = 0;
  #flight: Promise<CleanupResult> | undefined;
  #lastTime: number;
  #invalidClock = false;
  #containerAbsent = false;
  #networkAbsent = false;
  #containerDeleteAdmitted = false;
  #networkDeleteAdmitted = false;
  // Reserved future T2 capacity, not usable observation/mutation permissions.
  #admission: CleanupAdmissionBook;
  constructor(
    private readonly binding: object,
    private readonly originalIntent: CleanupIntent,
    private readonly evidence: () => CleanupEvidence,
    private readonly member: () => boolean,
    private readonly outstanding: () => readonly Promise<unknown>[],
    initialTime: number,
    private readonly socketPath: string,
    private readonly smokeCleanupAllowed: () => boolean = () => false,
  ) {
    this.#lastTime = initialTime;
    this.#admission = new CleanupAdmissionBook(binding);
    cleanupOwners.set(this, binding);
  }
  invalidateClock(): void {
    this.#invalidClock = true;
    this.#epoch++;
  }
  private check(): CleanupResult['code'] | undefined {
    if (cleanupOwners.get(this) !== this.binding || !this.member())
      return 'OWNERSHIP_MISMATCH';
    let now: number;
    try {
      now = performance.now();
    } catch {
      this.#invalidClock = true;
      return 'CLOCK_INVALID';
    }
    if (this.#invalidClock || !Number.isFinite(now) || now < this.#lastTime) {
      this.#invalidClock = true;
      this.#epoch++;
      return 'CLOCK_INVALID';
    }
    this.#lastTime = now;
    if (now >= this.originalIntent.cleanupDeadline) return 'CLEANUP_EXPIRED';
    return undefined;
  }
  private result(
    status: CleanupResult['status'],
    code?: CleanupResult['code'],
  ): CleanupResult {
    const proof = this.evidence();
    this.#status = status;
    return Object.freeze({
      status: this.#status,
      ...(code ? { code } : {}),
      container: this.#containerAbsent
        ? 'ABSENT_VERIFIED'
        : proof.container
          ? proof.container.id
            ? 'RETAINED'
            : 'UNKNOWN'
          : 'NOT_CREATED',
      network: this.#networkAbsent
        ? 'ABSENT_VERIFIED'
        : proof.network
          ? proof.network.id
            ? 'RETAINED'
            : 'UNKNOWN'
          : 'NOT_CREATED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  }
  request(): Promise<CleanupResult> {
    // Repeated calls join the same admission; no sliding grace or retry permit.
    if (this.#flight) return this.#flight;
    const invalid = this.check();
    if (invalid) return Promise.resolve(this.result('REFUSED', invalid));
    const admittedEpoch = this.#epoch;
    this.#status = 'QUIESCING';
    this.#flight = (async () => {
      const pending = this.outstanding();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (pending.length) {
          const remaining = Math.min(
            5000,
            this.originalIntent.cleanupDeadline - this.#lastTime,
          );
          const settled = await Promise.race([
            Promise.allSettled(pending).then(() => true),
            new Promise<false>((resolve) => {
              timer = setTimeout(() => resolve(false), remaining);
            }),
          ]);
          if (!settled) {
            const invalid = this.check();
            return invalid
              ? this.result('REFUSED', invalid)
              : this.result('ORPHANED', 'IN_FLIGHT_UNSETTLED');
          }
        }
        const after = this.check();
        if (after || this.#epoch !== admittedEpoch)
          return this.result('REFUSED', after ?? 'OWNERSHIP_MISMATCH');
        const proof = this.evidence();
        this.#status = 'VERIFYING';
        if (proof.intent !== this.originalIntent)
          return this.result('REFUSED', 'OWNERSHIP_MISMATCH');
        if (!proof.network || proof.network.stage !== 'CREATE_ACKNOWLEDGED')
          return this.result('ORPHANED', 'MISSING_CREATION_PROVENANCE');
        if (proof.container && !proof.container.createdAt)
          return this.result('ORPHANED', 'INCOMPLETE_EVIDENCE');
        if (proof.startDispatched && !proof.container?.boot)
          return this.result('ORPHANED', 'BOOT_MISMATCH');
        if (proof.marker === 'WRITE_IN_FLIGHT')
          return this.result('OUTCOME_UNKNOWN', 'IN_FLIGHT_UNSETTLED');
        if (!this.#admission.unused())
          return this.result('REFUSED', 'UNSUPPORTED_RESPONSE');
        if (
          (disposableSetupAuthorized && cleanupExecutionAuthorized) ||
          this.smokeCleanupAllowed()
        )
          return await this.teardown();
        // Closed production gate and legacy T1 composition remain descriptive.
        return this.result('PENDING');
      } catch (error) {
        return this.result(
          'ORPHANED',
          error instanceof CleanupAborted ? error.code : 'OUTCOME_UNKNOWN',
        );
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    })();
    return this.#flight;
  }

  private assert(): void {
    const invalid = this.check();
    if (invalid) throw new CleanupAborted(invalid);
    const local = boundary();
    if (
      (!(disposableSetupAuthorized && cleanupExecutionAuthorized) &&
        !this.smokeCleanupAllowed()) ||
      !local.ok ||
      local.value !== this.socketPath
    )
      throw new CleanupAborted('OWNERSHIP_MISMATCH');
  }

  // Fixed-purpose route inventory; no caller path/ID/method/body enters this port.
  private dispatch(
    kind: CleanupRequest,
    proofAt?: number,
  ): Promise<CleanupHttpResult> {
    this.assert();
    const proof = this.evidence();
    const containerId = proof.container?.id;
    const networkId = proof.network?.id;
    const get = !['STOP', 'CONTAINER_REMOVE', 'NETWORK_REMOVE'].includes(kind);
    const route =
      kind === 'VERSION'
        ? '/version'
        : kind === 'INFO'
          ? '/v1.48/info'
          : kind === 'IMAGE'
            ? `/v1.48/images/postgres@${this.originalIntent.profile.image.platformManifestDigest}/json`
            : kind === 'CONTAINER'
              ? `/v1.48/containers/${containerId}/json`
              : kind === 'NETWORK'
                ? `/v1.48/networks/${networkId}`
                : kind === 'MARKER'
                  ? `/v1.48/containers/${containerId}/archive?path=${encodeURIComponent(OWNERSHIP_MARKER_PATH)}`
                  : kind === 'STOP'
                    ? `/v1.48/containers/${containerId}/stop?t=10`
                    : kind === 'CONTAINER_REMOVE'
                      ? `/v1.48/containers/${containerId}?force=false&v=false`
                      : `/v1.48/networks/${networkId}`;
    if (
      ['CONTAINER', 'MARKER', 'STOP', 'CONTAINER_REMOVE'].includes(kind) &&
      !FullDockerIdSchema.safeParse(containerId).success
    )
      throw new CleanupAborted('INCOMPLETE_EVIDENCE');
    if (
      ['NETWORK', 'NETWORK_REMOVE'].includes(kind) &&
      !FullDockerIdSchema.safeParse(networkId).success
    )
      throw new CleanupAborted('INCOMPLETE_EVIDENCE');
    if (get) {
      if (!this.#admission.observe())
        throw new CleanupAborted('OBSERVATION_BUDGET_EXHAUSTED');
    } else {
      if (
        proofAt === undefined ||
        this.#lastTime < proofAt ||
        this.#lastTime - proofAt > 1000
      )
        throw new CleanupAborted('STALE_OBSERVATION');
      const action = kind as CleanupMutation; // Closed enum branch, never raw input.
      const token = this.#admission.reserve(action, this.#epoch);
      if (!token || !this.#admission.consume(token, action, this.#epoch))
        throw new CleanupAborted('OWNERSHIP_MISMATCH');
      if (kind === 'CONTAINER_REMOVE') this.#containerDeleteAdmitted = true;
      if (kind === 'NETWORK_REMOVE') this.#networkDeleteAdmitted = true;
    }
    const admittedEpoch = this.#epoch;
    const timeout = Math.min(
      kind === 'STOP' ? 12000 : 5000,
      this.originalIntent.cleanupDeadline - this.#lastTime,
    );
    return new Promise((resolve) => {
      let settled = false;
      let connection: ClientRequest | undefined;
      let response: IncomingMessage | undefined;
      const limit =
        kind === 'MARKER'
          ? MARKER_ARCHIVE_MAX_BYTES
          : get
            ? DOCKER_JSON_MAX_BYTES
            : 4096;
      const timer = setTimeout(
        () => finish({ ok: false, code: 'TIMEOUT' }),
        timeout,
      );
      const finish = (result: CleanupHttpResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const invalid = this.check();
        resolve(
          invalid || admittedEpoch !== this.#epoch
            ? { ok: false, code: invalid ?? 'OWNERSHIP_MISMATCH' }
            : result,
        );
        if (!result.ok || invalid) {
          response?.destroy();
          connection?.destroy();
        }
      };
      try {
        connection = request(
          {
            socketPath: this.socketPath,
            path: route,
            method: get ? 'GET' : kind === 'STOP' ? 'POST' : 'DELETE',
            agent: false,
            headers: {
              Accept:
                kind === 'MARKER' ? 'application/x-tar' : 'application/json',
            },
          },
          (message) => {
            response = message;
            if (settled) {
              message.destroy();
              return;
            }
            message.on('error', () =>
              finish({ ok: false, code: 'TRANSPORT_ERROR' }),
            );
            message.on('aborted', () =>
              finish({ ok: false, code: 'BODY_TRUNCATED' }),
            );
            message.on('close', () => {
              if (!settled) finish({ ok: false, code: 'BODY_TRUNCATED' });
            });
            const length = message.headers['content-length'];
            const encoding = message.headers['content-encoding'];
            if (
              (encoding !== undefined && encoding !== 'identity') ||
              (length !== undefined &&
                (typeof length !== 'string' ||
                  !/^(0|[1-9][0-9]{0,9})$/.test(length)))
            ) {
              finish({ ok: false, code: 'RESPONSE_INVALID' });
              return;
            }
            const expected = length === undefined ? undefined : Number(length);
            if (expected !== undefined && expected > limit) {
              finish({ ok: false, code: 'BODY_TOO_LARGE' });
              return;
            }
            let size = 0;
            const chunks: Buffer[] = [];
            message.on('data', (chunk: unknown) => {
              if (settled) return;
              if (!Buffer.isBuffer(chunk)) {
                finish({ ok: false, code: 'RESPONSE_INVALID' });
                return;
              }
              size += chunk.length;
              if (size > limit) {
                finish({ ok: false, code: 'BODY_TOO_LARGE' });
                return;
              }
              chunks.push(chunk);
            });
            message.on('end', () => {
              if (
                !message.complete ||
                (expected !== undefined && size !== expected)
              ) {
                finish({ ok: false, code: 'BODY_TRUNCATED' });
                return;
              }
              const status = message.statusCode;
              if (!status) {
                finish({ ok: false, code: 'RESPONSE_INVALID' });
                return;
              }
              const bytes = Buffer.concat(chunks, size);
              if (!get) {
                const ack =
                  status === 204 || (kind === 'STOP' && status === 304);
                if (ack && size !== 0)
                  finish({ ok: false, code: 'RESPONSE_INVALID', status });
                else
                  finish(
                    ack
                      ? { ok: true, status, value: null }
                      : { ok: false, code: 'HTTP_STATUS', status },
                  );
                return;
              }
              const type = message.headers['content-type'];
              if (
                typeof type !== 'string' ||
                !new RegExp(
                  kind === 'MARKER' && status === 200
                    ? '^application/x-tar(?:;|$)'
                    : '^application/json(?:;|$)',
                ).test(type)
              ) {
                finish({ ok: false, code: 'RESPONSE_INVALID', status });
                return;
              }
              if (
                status === 404 &&
                ((kind === 'CONTAINER' && this.#containerDeleteAdmitted) ||
                  (kind === 'NETWORK' && this.#networkDeleteAdmitted))
              ) {
                try {
                  z.strictObject({
                    message: z.string().min(1).max(4096),
                  }).parse(
                    JSON.parse(
                      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
                    ),
                  );
                } catch {
                  finish({ ok: false, code: 'RESPONSE_INVALID', status });
                  return;
                }
                finish({ ok: true, status, value: null });
                return;
              }
              if (status !== 200) {
                finish({ ok: false, code: 'HTTP_STATUS', status });
                return;
              }
              try {
                finish({
                  ok: true,
                  status,
                  value:
                    kind === 'MARKER'
                      ? bytes
                      : (JSON.parse(
                          new TextDecoder('utf-8', { fatal: true }).decode(
                            bytes,
                          ),
                        ) as unknown),
                });
              } catch {
                finish({ ok: false, code: 'MALFORMED_JSON', status });
              }
            });
          },
        );
        connection.on('error', () =>
          finish({ ok: false, code: 'TRANSPORT_ERROR' }),
        );
        connection.end();
      } catch {
        finish({ ok: false, code: 'TRANSPORT_ERROR' });
      }
    });
  }
  private async read(kind: CleanupRequest): Promise<unknown> {
    const response = await this.dispatch(kind);
    if (!response.ok || response.status !== 200)
      throw new CleanupAborted(
        !response.ok &&
          ['CLEANUP_EXPIRED', 'CLOCK_INVALID', 'OWNERSHIP_MISMATCH'].includes(
            response.code,
          )
          ? (response.code as NonNullable<CleanupResult['code']>)
          : 'UNSUPPORTED_RESPONSE',
      );
    return response.value;
  }
  private async pinnedDaemon(): Promise<number> {
    this.assert();
    const started = this.#lastTime;
    if (!validateEngineVersion(await this.read('VERSION')).ok)
      throw new CleanupAborted('DAEMON_MISMATCH');
    if (
      !validateEngineInfo(await this.read('INFO'), this.originalIntent.daemonId)
        .ok
    )
      throw new CleanupAborted('DAEMON_MISMATCH');
    return started;
  }
  private networkExpectation() {
    return {
      networkId: this.evidence().network!.id,
      sessionNonce: this.originalIntent.sessionNonce,
    };
  }
  private async containerProof(stopAcknowledged = false) {
    const proofAt = await this.pinnedDaemon();
    if (!validateRawImageInspection(await this.read('IMAGE')).ok)
      throw new CleanupAborted('OWNERSHIP_MISMATCH');
    const proof = this.evidence();
    const container = proof.container!;
    const identity = {
      sessionNonce: proof.intent.sessionNonce,
      containerId: container.id,
      networkId: proof.network!.id,
      imageId: proof.intent.profile.image.platformManifestDigest,
      profileId: proof.intent.profile.profileId,
      daemonId: proof.intent.daemonId,
      database: proof.intent.database,
      user: proof.intent.user,
      host: '127.0.0.1',
      dataDirectory: proof.intent.dataDirectory,
      createdAt: container.createdAt,
      environment: proof.intent.environment,
    };
    const raw = await this.read('CONTAINER');
    let phase: 'CREATED_NEVER_STARTED' | 'RUNNING_PINNED' | 'STOPPED_PINNED' =
      proof.startDispatched ? 'RUNNING_PINNED' : 'CREATED_NEVER_STARTED';
    if (
      proof.startDispatched &&
      (stopAcknowledged ||
        z
          .looseObject({ State: z.looseObject({ Status: z.string() }) })
          .safeParse(raw).data?.State.Status === 'exited')
    )
      phase = 'STOPPED_PINNED';
    const validated = validateCleanupContainerInspection(raw, {
      phase,
      identity,
      actualPort: proof.startDispatched ? container.actualHostPort : null,
      boot: proof.startDispatched ? container.boot : null,
      ...(phase === 'STOPPED_PINNED' ? { stopAcknowledged } : {}),
    });
    if (!validated.ok) throw new CleanupAborted('OWNERSHIP_MISMATCH');
    const rawNetwork = await this.read('NETWORK');
    if (
      !validateCleanupAttachedNetworkInspection(rawNetwork, {
        ...this.networkExpectation(),
        containerId: container.id,
      }).ok &&
      (phase === 'RUNNING_PINNED' ||
        !validateCleanupEmptyNetworkInspection(
          rawNetwork,
          this.networkExpectation(),
        ).ok)
    )
      throw new CleanupAborted('NETWORK_ATTACHED');
    if (proof.marker !== 'NOT_SENT') {
      if (
        !validateCleanupMarkerArchive(await this.read('MARKER'), {
          sessionNonce: proof.intent.sessionNonce,
          containerId: container.id,
          database: proof.intent.database,
          user: proof.intent.user,
          tokenDigest: proof.intent.markerDigest,
          representation: proof.intent.digestRepresentation,
        }).ok
      )
        throw new CleanupAborted('MARKER_MISMATCH');
    }
    this.assert();
    if (this.#lastTime - proofAt > 1000)
      throw new CleanupAborted('STALE_OBSERVATION');
    return { phase, proofAt };
  }
  private async absence(kind: 'CONTAINER' | 'NETWORK'): Promise<void> {
    const proofAt = await this.pinnedDaemon();
    const result = await this.dispatch(kind);
    if (!result.ok || result.status !== 404)
      throw new CleanupAborted('OUTCOME_UNKNOWN');
    this.assert();
    if (this.#lastTime - proofAt > 1000)
      throw new CleanupAborted('STALE_OBSERVATION');
    if (kind === 'CONTAINER') this.#containerAbsent = true;
    else this.#networkAbsent = true;
  }
  private requireReconcilable(result: CleanupHttpResult): void {
    if (
      !result.ok &&
      result.code === 'HTTP_STATUS' &&
      result.status !== 404 &&
      result.status !== 500
    )
      throw new CleanupAborted('UNSUPPORTED_RESPONSE');
    this.assert();
  }
  private async teardown(): Promise<CleanupResult> {
    if (this.evidence().container) {
      const initial = await this.containerProof();
      if (initial.phase === 'RUNNING_PINNED') {
        const stop = await this.dispatch('STOP', initial.proofAt);
        this.requireReconcilable(stop);
        // Exactly one strict read-only reconciliation; never retry STOP.
        const stopped = await this.containerProof(
          stop.ok && stop.status === 204,
        );
        if (stopped.phase !== 'STOPPED_PINNED')
          throw new CleanupAborted('BOOT_MISMATCH');
        this.requireReconcilable(
          await this.dispatch('CONTAINER_REMOVE', stopped.proofAt),
        );
      } else
        this.requireReconcilable(
          await this.dispatch('CONTAINER_REMOVE', initial.proofAt),
        );
      await this.absence('CONTAINER');
    }
    const proofAt = await this.pinnedDaemon();
    if (!validateRawImageInspection(await this.read('IMAGE')).ok)
      throw new CleanupAborted('OWNERSHIP_MISMATCH');
    if (
      !validateCleanupEmptyNetworkInspection(
        await this.read('NETWORK'),
        this.networkExpectation(),
      ).ok
    )
      throw new CleanupAborted('NETWORK_ATTACHED');
    this.requireReconcilable(await this.dispatch('NETWORK_REMOVE', proofAt));
    await this.absence('NETWORK');
    return this.result('COMPLETE');
  }
}

type CleanupRequest =
  | 'VERSION'
  | 'INFO'
  | 'IMAGE'
  | 'CONTAINER'
  | 'NETWORK'
  | 'MARKER'
  | CleanupMutation;
type CleanupHttpResult =
  | Readonly<{ ok: true; status: number; value: unknown }>
  | Readonly<{
      ok: false;
      code: DockerErrorCode | NonNullable<CleanupResult['code']>;
      status?: number;
    }>;
class CleanupAborted extends Error {
  constructor(readonly code: NonNullable<CleanupResult['code']>) {
    super(code);
  }
}
// Independent closed gate. Only isolated VM tests may instrument both gates.
const cleanupExecutionAuthorized = false;

// Provision both constants only after separate review of the public SPKI fingerprint.
// Never load a key from caller input, environment, approval artifact or test fixtures.
const APPROVED_SMOKE_PUBLIC_KEY_DER_HEX: string =
  '302a300506032b6570032100c2ae8d135c3f80e967ca0de5c955fb60cb82784fd8e0f0b8b4687fae0ba51c40';
const APPROVED_SMOKE_PUBLIC_KEY_SHA256: string =
  '7e76f4d25f2dd3d8ea7c66c0ec95c3c0423b97d58de47c7c542bf49d04d67ed9';
const SMOKE_OPERATIONS = Object.freeze([
  'LOCAL_ENGINE_FIXED_INSPECTIONS',
  'POST /v1.48/networks/create',
  'POST /v1.48/containers/create',
  'POST /v1.48/containers/<owned-id>/start',
  'PUT /v1.48/containers/<owned-id>/archive?path=%2Ftmp&noOverwriteDirNonDir=1',
  'B4_FIXED_SQL_IDENTITY_ROLE_ACL_MARKER_BOOTSTRAP_AND_PROBES',
  'OWNED_STOP_REMOVE_AND_VERIFIED_ABSENCE',
] as const);
const SMOKE_FILES = Object.freeze([
  'test/agent-postgres/docker-engine-adapter.ts',
  'test/agent-postgres/docker-engine-adapter.spec.ts',
  'test/agent-postgres/docker-engine-mutations.ts',
  'test/agent-postgres/docker-engine-mutations.spec.ts',
  'test/agent-postgres/docker-inspection.ts',
  'test/agent-postgres/owned-postgres-harness.ts',
  'test/agent-postgres/owned-postgres-harness.spec.ts',
  'test/agent-postgres/owned-postgres-harness.environment-spec.ts',
  'test/agent-postgres/postgres-identity-probes.ts',
  'test/agent-postgres/postgres-image-profile.ts',
  'test/agent-postgres/target-capability.ts',
  'test/agent-postgres/target-contracts.ts',
  'test/agent-postgres/target-guard.ts',
  'test/agent-postgres/jest-agent-harness.json',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
]);
const smokeHash = z.string().regex(/^[a-f0-9]{64}$(?![\s\S])/);
const SmokePayloadSchema = z.strictObject({
  version: z.literal(1),
  purpose: z.literal('B5_DISPOSABLE_POSTGRES_SMOKE'),
  challenge: smokeHash,
  publicKeyFingerprint: smokeHash,
  issuedAtMs: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  expiresAtMs: z.int().positive().max(Number.MAX_SAFE_INTEGER),
  scope: z.literal('ONE_SESSION_ONE_TARGET'),
  smokeCase: z.enum(['HAPPY_PATH', 'SQL_ADMISSION_FAILURE']),
  profileSha256: smokeHash,
  operations: z.tuple([
    z.literal(SMOKE_OPERATIONS[0]),
    z.literal(SMOKE_OPERATIONS[1]),
    z.literal(SMOKE_OPERATIONS[2]),
    z.literal(SMOKE_OPERATIONS[3]),
    z.literal(SMOKE_OPERATIONS[4]),
    z.literal(SMOKE_OPERATIONS[5]),
    z.literal(SMOKE_OPERATIONS[6]),
  ]),
  sources: z
    .array(z.strictObject({ path: z.string(), sha256: smokeHash }))
    .length(SMOKE_FILES.length),
});
type SmokePayload = z.infer<typeof SmokePayloadSchema>;
type SmokeCase = SmokePayload['smokeCase'];
function smokeDigest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
function smokeInventory(): SmokePayload['sources'] {
  return SMOKE_FILES.map((path) => ({
    path,
    sha256: smokeDigest(readFileSync(join(__dirname, '../..', path))),
  }));
}
function smokePinnedKey() {
  if (
    !/^[a-f0-9]{88}$(?![\s\S])/.test(APPROVED_SMOKE_PUBLIC_KEY_DER_HEX) ||
    !smokeHash.safeParse(APPROVED_SMOKE_PUBLIC_KEY_SHA256).success
  )
    throw new Error('KEY_NOT_PROVISIONED');
  const der = Buffer.from(APPROVED_SMOKE_PUBLIC_KEY_DER_HEX, 'hex');
  if (
    !der
      .subarray(0, 12)
      .equals(Buffer.from('302a300506032b6570032100', 'hex')) ||
    smokeDigest(der) !== APPROVED_SMOKE_PUBLIC_KEY_SHA256
  )
    throw new Error('KEY_INVALID');
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('KEY_INVALID');
  return key;
}
class SmokeChallenge {
  readonly challenge = randomBytes(32).toString('hex');
  readonly createdAt = Date.now();
  #used = false;
  constructor(readonly smokeCase: SmokeCase) {}
  consume(raw: unknown): SmokePayload | undefined {
    if (this.#used) return undefined;
    this.#used = true; // Burn even rejected admissions; no retry of this challenge.
    try {
      const key = smokePinnedKey();
      const envelope = z
        .strictObject({
          payloadBase64: z.string().min(1).max(32768),
          signatureHex: z.string().regex(/^[a-f0-9]{128}$(?![\s\S])/),
        })
        .parse(raw);
      const bytes = Buffer.from(envelope.payloadBase64, 'base64');
      if (
        bytes.length > 16384 ||
        bytes.toString('base64') !== envelope.payloadBase64 ||
        !verify(null, bytes, key, Buffer.from(envelope.signatureHex, 'hex'))
      )
        return undefined;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const parsed: unknown = JSON.parse(text);
      // Exact signed bytes verified above. Canonical JSON additionally rejects
      // duplicate keys, extra whitespace and alternate scalar representations.
      if (JSON.stringify(parsed) !== text) return undefined;
      const payload = SmokePayloadSchema.parse(parsed);
      const now = Date.now();
      if (
        !Number.isSafeInteger(now) ||
        now < this.createdAt ||
        now - this.createdAt >= 60000 ||
        payload.challenge !== this.challenge ||
        payload.smokeCase !== this.smokeCase ||
        payload.publicKeyFingerprint !== APPROVED_SMOKE_PUBLIC_KEY_SHA256 ||
        payload.issuedAtMs < this.createdAt ||
        payload.issuedAtMs > now ||
        payload.expiresAtMs <= now ||
        payload.expiresAtMs <= payload.issuedAtMs ||
        payload.expiresAtMs - payload.issuedAtMs > 120000 ||
        payload.profileSha256 !==
          smokeDigest(JSON.stringify(PROVISIONAL_POSTGRES_PROFILE)) ||
        JSON.stringify(payload.sources) !== JSON.stringify(smokeInventory())
      )
        return undefined;
      return payload;
    } catch {
      return undefined;
    }
  }
}
class SmokeAdmission {
  readonly deadline = performance.now() + 120000;
  readonly cleanupDeadline = this.deadline + 60000;
  #session: object | undefined;
  #revoked = false;
  constructor(private readonly approval: SmokePayload) {}
  claim(session: object): boolean {
    if (
      this.#session ||
      Date.now() >= this.approval.expiresAtMs ||
      JSON.stringify(this.approval.sources) !== JSON.stringify(smokeInventory())
    )
      return false;
    this.#session = session;
    return this.operational(session) && this.cleanup(session);
  }
  operational(session: object): boolean {
    const now = performance.now(),
      wall = Date.now();
    return (
      this.#session === session &&
      !this.#revoked &&
      Number.isFinite(now) &&
      now >= this.deadline - 120000 &&
      now < this.deadline &&
      wall >= this.approval.issuedAtMs &&
      wall < this.approval.expiresAtMs
    );
  }
  cleanup(session: object): boolean {
    const now = performance.now();
    return (
      this.#session === session &&
      Number.isFinite(now) &&
      now >= this.deadline - 120000 &&
      now < this.cleanupDeadline
    );
  }
  revoke(session: object): void {
    if (this.#session === session) this.#revoked = true;
  }
}
function readSmokeArtifact(): Promise<unknown> {
  return new Promise((resolve) => {
    let pending = Buffer.alloc(0);
    const finish = (value: unknown) => {
      clearTimeout(timer);
      process.stdin.off('data', data);
      process.stdin.off('end', end);
      process.stdin.off('error', end);
      process.stdin.pause();
      resolve(value);
    };
    const end = () => finish(undefined);
    const data = (chunk: Buffer | string) => {
      const bytes = Buffer.from(chunk);
      if (pending.length + bytes.length > 32768) return finish(undefined);
      pending = Buffer.concat([pending, bytes]);
      if (!pending.includes(10)) return;
      try {
        finish(
          JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(pending),
          ) as unknown,
        );
      } catch {
        finish(undefined);
      }
    };
    const timer = setTimeout(end, 60000);
    process.stdin.on('data', data);
    process.stdin.once('end', end);
    process.stdin.once('error', end);
    process.stdin.resume();
  });
}
let smokeInFlight = false;
let smokeHappyAbsent = false;
let smokeFailureCompleted = false;
let smokeProcessBlocked = false;
type SmokeFailureStage =
  | 'PORT_INIT'
  | 'CREATE'
  | 'CREATE_RECEIPT'
  | 'EXTERNAL_VERIFY'
  | 'EXTERNAL_RECEIPT'
  | 'SQL_VERIFY'
  | 'SQL_RECEIPT'
  | 'CLEANUP';
type SmokeFailureCode =
  | CreationCode
  | 'SQL_REJECTED'
  | 'SQL_OUTCOME_UNKNOWN'
  | 'SQL_CLOSE_FAILED'
  | NonNullable<CleanupResult['code']>
  | 'UNKNOWN';
// Private descriptive evidence only: false proves no CREATE mutation call was reached.
const smokeCreateCalls = new WeakMap<object, { reached: boolean }>();
export type SmokeReport = Readonly<{
  primaryFailureStage?: SmokeFailureStage;
  primaryFailureCode?: SmokeFailureCode;
  sqlFailureSubstage?: SqlFailureSubstage;
  sqlFailureKind?: Extract<SqlProbeResult, { ok: false }>['failureKind'];
  createDispatchState?: 'NOT_DISPATCHED' | 'UNKNOWN';
  ok: boolean;
  code:
    | 'PASS'
    | 'APPROVAL_DENIED'
    | 'KEY_NOT_PROVISIONED'
    | 'SMOKE_FAILED'
    | 'ORPHANED';
  smokeCase?: SmokeCase;
  sqlVerification?: 'SQL_VERIFIED' | 'SQL_ADMISSION_REJECTED';
  sqlIdentity?: Readonly<{
    databaseOid: string;
    bootstrapRoleOid: string;
    probeRoleOid: string;
    serverVersionNum: 170011;
    marker: 'VERIFIED';
    probeRole: 'VERIFIED';
    baseline: 'NO_USER_RELATIONS_BEFORE_BOOTSTRAP';
  }>;
  cleanup?: CleanupResult;
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;
async function performSignedSmoke(
  approval: SmokePayload,
): Promise<SmokeReport> {
  const created = buildOwnedDockerCreationPort(new SmokeAdmission(approval));
  if (!created.ok)
    return Object.freeze({
      ok: false,
      code: 'SMOKE_FAILED',
      smokeCase: approval.smokeCase,
      primaryFailureStage: 'PORT_INIT',
      primaryFailureCode: created.code,
      createDispatchState: 'NOT_DISPATCHED',
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  const port = created.value;
  let sqlVerification: SmokeReport['sqlVerification'];
  let sqlIdentity: SmokeReport['sqlIdentity'];
  let sqlFailure:
    Pick<SmokeReport, 'sqlFailureSubstage' | 'sqlFailureKind'> | undefined;
  let passed = false;
  let stage: SmokeFailureStage = 'CREATE';
  let primaryFailure:
    { stage: SmokeFailureStage; code: SmokeFailureCode } | undefined;
  function fail(code: SmokeFailureCode): never {
    primaryFailure ??= { stage, code };
    throw new Error('SMOKE_FAILED');
  }
  let cleanup: CleanupResult;
  try {
    const result = await port.createStoppedAndInspect();
    if (!result.ok) fail(result.code);
    stage = 'CREATE_RECEIPT';
    const createdReceipt = port.consumeCreatedReceipt(result.receipt);
    if (!createdReceipt.ok) fail(createdReceipt.code);
    stage = 'EXTERNAL_VERIFY';
    const external = await port.startAndVerifyExternal();
    if (!external.ok) fail(external.code);
    stage = 'EXTERNAL_RECEIPT';
    const externalReceipt = port.consumeExternalReceipt(external.receipt);
    if (!externalReceipt.ok) fail(externalReceipt.code);
    stage = 'SQL_VERIFY';
    // Fixed negative probe of existing B4 SQL admission. No arbitrary SQL or
    // wrong-target connection is introduced and B4 security predicates stay intact.
    const sql = await port.verifySqlIdentity(
      approval.smokeCase === 'SQL_ADMISSION_FAILURE'
        ? Object.freeze({})
        : undefined,
    );
    if (approval.smokeCase === 'HAPPY_PATH') {
      if (!sql.ok) {
        sqlFailure = {
          sqlFailureSubstage: sql.substage,
          sqlFailureKind: sql.failureKind,
        };
        fail(sql.code);
      }
      if (!sql.ok || !('receipt' in sql)) fail('SQL_REJECTED');
      stage = 'SQL_RECEIPT';
      const identity = port.consumeSqlReceipt(sql.receipt);
      if (!identity.ok) fail(identity.code);
      if (port.sqlStatus() !== 'SQL_VERIFIED') fail('SQL_REJECTED');
      sqlIdentity = Object.freeze({
        databaseOid: identity.databaseOid,
        bootstrapRoleOid: identity.bootstrapRoleOid,
        probeRoleOid: identity.probeRoleOid,
        serverVersionNum: 170011,
        marker: 'VERIFIED',
        probeRole: 'VERIFIED',
        baseline: 'NO_USER_RELATIONS_BEFORE_BOOTSTRAP',
      });
      sqlVerification = 'SQL_VERIFIED';
    } else {
      if (sql.ok || sql.code !== 'SQL_REJECTED')
        fail(sql.ok ? 'SQL_REJECTED' : sql.code);
      sqlVerification = 'SQL_ADMISSION_REJECTED';
    }
    passed = true;
  } catch {
    primaryFailure ??= { stage, code: 'INTERNAL_FAILURE' };
    passed = false;
  } finally {
    port.revoke();
    try {
      cleanup = await port.cleanupOwned();
    } catch {
      cleanup = Object.freeze({
        status: 'ORPHANED',
        code: 'OUTCOME_UNKNOWN',
        container: 'UNKNOWN',
        network: 'UNKNOWN',
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
    }
  }
  const absent =
    cleanup.status === 'COMPLETE' &&
    cleanup.container === 'ABSENT_VERIFIED' &&
    cleanup.network === 'ABSENT_VERIFIED';
  return Object.freeze({
    ok: passed && absent,
    code: !absent ? 'ORPHANED' : passed ? 'PASS' : 'SMOKE_FAILED',
    smokeCase: approval.smokeCase,
    ...(!passed || !absent
      ? {
          primaryFailureStage: primaryFailure?.stage ?? 'CLEANUP',
          primaryFailureCode: primaryFailure?.code ?? cleanup.code ?? 'UNKNOWN',
          createDispatchState:
            smokeCreateCalls.get(port)?.reached === false
              ? ('NOT_DISPATCHED' as const)
              : ('UNKNOWN' as const),
        }
      : {}),
    ...(sqlVerification ? { sqlVerification } : {}),
    ...(sqlFailure ?? {}),
    ...(sqlIdentity ? { sqlIdentity } : {}),
    cleanup,
    connectionAuthorized: false,
    migrationAuthorized: false,
  });
}
/** Fixed-purpose challenge/stdin protocol, no caller key/target/transport/grant. */
export async function runSignedPostgresSmoke(
  input?: unknown,
): Promise<SmokeReport> {
  const denied = (code: SmokeReport['code']): SmokeReport =>
    Object.freeze({
      ok: false,
      code,
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  if (
    input !== undefined ||
    smokeInFlight ||
    smokeFailureCompleted ||
    smokeProcessBlocked
  )
    return denied('APPROVAL_DENIED');
  smokeInFlight = true;
  try {
    const challenge = new SmokeChallenge(
      smokeHappyAbsent ? 'SQL_ADMISSION_FAILURE' : 'HAPPY_PATH',
    );
    try {
      smokePinnedKey();
    } catch {
      return denied('KEY_NOT_PROVISIONED');
    }
    const issuedAtMs = Date.now();
    // Public challenge/inventory only. Signer must independently review all fields.
    process.stdout.write(
      JSON.stringify({
        version: 1,
        purpose: 'B5_DISPOSABLE_POSTGRES_SMOKE',
        challenge: challenge.challenge,
        publicKeyFingerprint: APPROVED_SMOKE_PUBLIC_KEY_SHA256,
        issuedAtMs,
        expiresAtMs: issuedAtMs + 120000,
        scope: 'ONE_SESSION_ONE_TARGET',
        smokeCase: challenge.smokeCase,
        profileSha256: smokeDigest(
          JSON.stringify(PROVISIONAL_POSTGRES_PROFILE),
        ),
        operations: SMOKE_OPERATIONS,
        sources: smokeInventory(),
      }) + '\n',
    );
    const approval = challenge.consume(await readSmokeArtifact());
    if (!approval) return denied('APPROVAL_DENIED');
    // A failed admitted run/orphan cannot admit another target in this process.
    smokeProcessBlocked = true;
    const report = await performSignedSmoke(approval);
    if (report.ok && report.smokeCase === 'HAPPY_PATH') {
      smokeHappyAbsent = true;
      smokeProcessBlocked = false; // Only the separately approved negative case remains.
    }
    if (report.smokeCase === 'SQL_ADMISSION_FAILURE')
      smokeFailureCompleted = true;
    return report;
  } catch {
    return denied('SMOKE_FAILED');
  } finally {
    smokeInFlight = false;
  }
}

const AGENT_MIGRATION_FILES = Object.freeze([
  ...SMOKE_FILES,
  'src/agent/persistence/agent-data-source.ts',
  'src/agent/migrations/1791763200000-AgentFoundationSchema.ts',
  'src/agent/migrations/1791763200001-AgentFoundationIntegrity.ts',
  'test/agent-postgres/agent-migration-executor.ts',
  'test/agent-postgres/agent-migration.environment-spec.ts',
] as const);
function agentMigrationInventory() {
  return AGENT_MIGRATION_FILES.map((path) => ({
    path,
    sha256: smokeDigest(readFileSync(join(__dirname, '../..', path))),
  }));
}
const pgApprovalSchema = z.strictObject({
  version: z.literal(1),
  purpose: z.literal('AGENT_C3_PG_EXECUTION'),
  challenge: smokeHash,
  publicKeyFingerprint: smokeHash,
  issuedAtMs: z.int().nonnegative(),
  expiresAtMs: z.int().positive(),
  scope: z.literal('ONE_VERIFIED_SESSION_ONE_OPERATION'),
  operation: z.literal('FOUNDATION_UP_VERIFY_DOWN'),
  targetFingerprint: smokeHash,
  profileSha256: smokeHash,
  sources: z.array(z.strictObject({ path: z.string(), sha256: smokeHash })),
});
class PgExecutionChallenge {
  readonly createdAt = Date.now();
  readonly challenge = randomBytes(32).toString('hex');
  readonly payload: z.infer<typeof pgApprovalSchema>;
  #used = false;
  constructor(targetFingerprint: string) {
    this.payload = Object.freeze({
      version: 1,
      purpose: 'AGENT_C3_PG_EXECUTION',
      challenge: this.challenge,
      publicKeyFingerprint: APPROVED_SMOKE_PUBLIC_KEY_SHA256,
      issuedAtMs: this.createdAt,
      expiresAtMs: this.createdAt + 60000,
      scope: 'ONE_VERIFIED_SESSION_ONE_OPERATION',
      operation: 'FOUNDATION_UP_VERIFY_DOWN',
      targetFingerprint,
      profileSha256: smokeDigest(JSON.stringify(PROVISIONAL_POSTGRES_PROFILE)),
      sources: agentMigrationInventory(),
    });
  }
  consume(raw: unknown): boolean {
    if (this.#used) return false;
    this.#used = true;
    try {
      const envelope = z
        .strictObject({
          payloadBase64: z.string().min(1).max(32768),
          signatureHex: z.string().regex(/^[a-f0-9]{128}$/),
        })
        .parse(raw);
      const bytes = Buffer.from(envelope.payloadBase64, 'base64');
      if (
        bytes.length > 16384 ||
        bytes.toString('base64') !== envelope.payloadBase64 ||
        !verify(
          null,
          bytes,
          smokePinnedKey(),
          Buffer.from(envelope.signatureHex, 'hex'),
        )
      )
        return false;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const parsed: unknown = JSON.parse(text);
      if (JSON.stringify(parsed) !== text) return false;
      const signed = pgApprovalSchema.parse(parsed);
      const now = Date.now();
      return (
        now >= this.createdAt &&
        now - this.createdAt < 60000 &&
        now < signed.expiresAtMs &&
        JSON.stringify(signed) === JSON.stringify(this.payload) &&
        JSON.stringify(signed.sources) ===
          JSON.stringify(agentMigrationInventory())
      );
    } catch {
      return false;
    }
  }
}

export type AgentMigrationSessionReport = Readonly<{
  ok: boolean;
  code:
    | 'B5_SETUP_REQUIRED'
    | 'APPROVAL_DENIED'
    | 'SETUP_FAILED'
    | 'SQL_UNVERIFIED'
    | 'PG_APPROVAL_DENIED'
    | 'MIGRATION_FAILED'
    | 'ORPHANED'
    | 'PASS';
  sqlVerified: boolean;
  migrationVerified: boolean;
  cleanup?: CleanupResult;
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;

/** Separate session: B5 setup signature cannot authorize Agent DDL. */
export async function runSignedAgentMigrationSession(
  input?: unknown,
): Promise<AgentMigrationSessionReport> {
  const report = (
    code: AgentMigrationSessionReport['code'],
    sqlVerified = false,
    migrationVerified = false,
    cleanup?: CleanupResult,
  ): AgentMigrationSessionReport =>
    Object.freeze({
      ok: code === 'PASS',
      code,
      sqlVerified,
      migrationVerified,
      ...(cleanup ? { cleanup } : {}),
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
  if (!smokeHappyAbsent) return report('B5_SETUP_REQUIRED');
  if (
    input !== undefined ||
    smokeInFlight ||
    smokeProcessBlocked ||
    smokeFailureCompleted
  )
    return report('APPROVAL_DENIED');
  smokeInFlight = true;
  let port: OwnedDockerCreationPort | undefined;
  let sqlVerified = false;
  let migrationVerified = false;
  let code: AgentMigrationSessionReport['code'] = 'SETUP_FAILED';
  let cleanup: CleanupResult | undefined;
  try {
    const challenge = new SmokeChallenge('HAPPY_PATH');
    smokePinnedKey();
    const issuedAtMs = Date.now();
    process.stdout.write(
      JSON.stringify({
        version: 1,
        purpose: 'B5_DISPOSABLE_POSTGRES_SMOKE',
        challenge: challenge.challenge,
        publicKeyFingerprint: APPROVED_SMOKE_PUBLIC_KEY_SHA256,
        issuedAtMs,
        expiresAtMs: issuedAtMs + 120000,
        scope: 'ONE_SESSION_ONE_TARGET',
        smokeCase: challenge.smokeCase,
        profileSha256: smokeDigest(
          JSON.stringify(PROVISIONAL_POSTGRES_PROFILE),
        ),
        operations: SMOKE_OPERATIONS,
        sources: smokeInventory(),
      }) + '\n',
    );
    const setup = challenge.consume(await readSmokeArtifact());
    if (!setup) return report('APPROVAL_DENIED');
    smokeProcessBlocked = true;
    const created = buildOwnedDockerCreationPort(new SmokeAdmission(setup));
    if (!created.ok) throw new Error('SETUP_FAILED');
    port = created.value;
    const first = await port.createStoppedAndInspect();
    if (!first.ok) throw new Error('SETUP_FAILED');
    const createdIdentity = port.consumeCreatedReceipt(first.receipt);
    if (!createdIdentity.ok) throw new Error('SETUP_FAILED');
    const external = await port.startAndVerifyExternal();
    if (!external.ok) throw new Error('SETUP_FAILED');
    const boot = port.consumeExternalReceipt(external.receipt);
    if (!boot.ok) throw new Error('SETUP_FAILED');
    const sql = await port.verifySqlIdentity();
    if (!sql.ok || !('receipt' in sql)) {
      code = 'SQL_UNVERIFIED';
      throw new Error('SQL_UNVERIFIED');
    }
    const identity = port.consumeSqlReceipt(sql.receipt);
    if (!identity.ok || port.sqlStatus() !== 'SQL_VERIFIED') {
      code = 'SQL_UNVERIFIED';
      throw new Error('SQL_UNVERIFIED');
    }
    sqlVerified = true;
    const targetFingerprint = smokeDigest(
      JSON.stringify({
        containerId: createdIdentity.value.containerId,
        networkId: createdIdentity.value.networkId,
        daemonId: createdIdentity.value.daemonId,
        createdAt: createdIdentity.value.createdAt,
        identityFingerprint: createdIdentity.value.identityFingerprint,
        bootFingerprint: boot.value.bootFingerprint,
        databaseOid: identity.databaseOid,
        bootstrapRoleOid: identity.bootstrapRoleOid,
        probeRoleOid: identity.probeRoleOid,
      }),
    );
    const pgChallenge = new PgExecutionChallenge(targetFingerprint);
    process.stdout.write(JSON.stringify(pgChallenge.payload) + '\n');
    if (!pgChallenge.consume(await readSmokeArtifact())) {
      code = 'PG_APPROVAL_DENIED';
      throw new Error('PG_APPROVAL_DENIED');
    }
    const issued = port.agentDataSourceTarget?.();
    if (!issued?.ok) {
      code = 'MIGRATION_FAILED';
      throw new Error('MIGRATION_FAILED');
    }
    const prepared = port.agentMigrationRequest?.(issued.target, issued.permit);
    if (!prepared?.ok) {
      code = 'MIGRATION_FAILED';
      throw new Error('MIGRATION_FAILED');
    }
    const request = prepared.request;
    approvedAgentMigrations.set(
      request,
      () =>
        port?.sqlStatus() === 'SQL_VERIFIED' &&
        isOwnedAgentDataSourceTarget(request.target, request.connectPermit),
    );
    try {
      code = 'MIGRATION_FAILED';
      // Fixed executor; no arbitrary SQL, target or migration class input.
      const verified = await executeApprovedAgentMigrations(request);
      migrationVerified = verified.status === 'VERIFIED';
      code = migrationVerified ? 'PASS' : 'MIGRATION_FAILED';
    } finally {
      approvedAgentMigrations.delete(request);
    }
  } catch {
    // The closed code set at the failing stage survives cleanup.
  } finally {
    port?.revoke();
    if (port) {
      try {
        cleanup = await port.cleanupOwned();
      } catch {
        cleanup = Object.freeze({
          status: 'ORPHANED',
          code: 'OUTCOME_UNKNOWN',
          container: 'UNKNOWN',
          network: 'UNKNOWN',
          connectionAuthorized: false,
          migrationAuthorized: false,
        });
      }
    }
    smokeInFlight = false;
  }
  if (
    !cleanup ||
    cleanup.status !== 'COMPLETE' ||
    cleanup.container !== 'ABSENT_VERIFIED' ||
    cleanup.network !== 'ABSENT_VERIFIED'
  )
    return report('ORPHANED', sqlVerified, migrationVerified, cleanup);
  return report(code, sqlVerified, migrationVerified, cleanup);
}

/** Closed, unverified lifecycle composition. No I/O or entropy at construction. */
export function createOwnedDockerCreationPort(input?: unknown) {
  if (input !== undefined) return creationFailure('INVALID_REQUEST');
  return buildOwnedDockerCreationPort();
}

function buildOwnedDockerCreationPort(smoke?: SmokeAdmission) {
  let lastTime: number;
  try {
    lastTime = performance.now();
  } catch {
    return creationFailure('CLOCK_INVALID');
  }
  if (!Number.isFinite(lastTime) || lastTime < 0)
    return creationFailure('CLOCK_INVALID');
  let deadline = smoke?.deadline ?? lastTime + 120000;
  let revoked = false;
  let epoch = 0;
  let operation: object | undefined;
  let inFlight: Promise<CreatedResult> | undefined;
  let activeHandle: object | undefined;
  let observer: DockerObservationAdapter | undefined;
  let internal: typeof observationInternals extends WeakMap<object, infer T>
    ? T
    : never;
  let secrets: Buffer[] = [];
  const session = Object.freeze({});
  if (smoke && !smoke.claim(session)) return creationFailure('INVALID_REQUEST');
  const setupAllowed = () =>
    disposableSetupAuthorized || smoke?.operational(session) === true;
  const cleanupAllowed = () =>
    (disposableSetupAuthorized && cleanupExecutionAuthorized) ||
    smoke?.cleanup(session) === true;
  function mutationToken(
    operation: SmokeMutation,
    socket: string,
    payload: unknown,
  ): object | undefined {
    if (!smoke) return undefined; // Existing offline characterization keeps its gate.
    if (check() || !setupAllowed() || !cleanupAllowed())
      throw new CreationAborted('REVOKED');
    const token = Object.freeze({});
    smokeMutations.set(token, {
      operation,
      socket,
      digest: createHash('sha256')
        .update(JSON.stringify(payload))
        .digest('hex'),
      valid: () => !check() && setupAllowed() && cleanupAllowed(),
    });
    return token;
  }
  // This closure is the sole target-material owner. Core's private port reference
  // binds it to that Core; foundation entropy is deliberately unrelated.
  let material:
    | Readonly<{
        session: object;
        operation: object;
        epoch: number;
        adapter: DockerObservationAdapter;
        owner: object;
        port: OwnedDockerCreationPort;
        profile: string;
        identity: CreatedIdentity;
        database: string;
        user: string;
        passwordDigest: string;
        markerDigest: string;
        nonce: Buffer;
        marker: Buffer;
        password: Buffer;
      }>
    | undefined;
  const receipts = new WeakMap<
    object,
    {
      session: object;
      operation: object;
      epoch: number;
      owner: object;
      profile: string;
      identity: CreatedIdentity;
    }
  >();
  let issuedReceipt: object | undefined;
  let creationConsumed = false;
  let externalStarted = false;
  let sqlFlight: Promise<OwnedSqlIdentityResult> | undefined;
  const sqlReceipts = new WeakMap<
    object,
    { epoch: number; binding: object; at: number; result: SqlProbeResult }
  >();
  let sqlReceipt: object | undefined;
  let sqlVerified = false;
  let consumedSqlResult: Extract<SqlProbeResult, { ok: true }> | undefined;
  let agentTargetIssued = false;
  let externalConsumed = false;
  let sqlBinding:
    | {
        record: z.infer<typeof TargetCreationRecordSchema>;
        boot: { startedAt: string; pid: number; restartCount: number };
        fingerprint: string;
      }
    | undefined;
  const sqlClosers = new Set<() => Promise<void>>();
  let sqlCloseFailed = false;
  let externalFlight: Promise<CreatedResult> | undefined;
  const externalReceipts = new WeakMap<
    object,
    Readonly<{
      session: object;
      operation: object;
      epoch: number;
      material: NonNullable<typeof material>;
      bootFingerprint: string;
      observedAtMonotonicMs: number;
    }>
  >();
  let issuedExternal: object | undefined;
  let creationRecord: unknown;
  let cleanupEvidence: CleanupEvidence | undefined;
  const cleanupLedger: CleanupEvidence[] = [];
  let cleanupOwner: CleanupOwner | undefined;
  let cleanupBinding:
    | Readonly<{
        session: object;
        operation: object;
        adapter: DockerObservationAdapter;
        owner: object;
        port: OwnedDockerCreationPort;
      }>
    | undefined;
  function appendCleanup(
    change: Partial<Omit<CleanupEvidence, 'intent' | 'version'>>,
  ) {
    if (!cleanupEvidence) throw new CreationAborted('INTERNAL_FAILURE');
    cleanupEvidence = Object.freeze({
      ...cleanupEvidence,
      ...change,
      version: cleanupEvidence.version + 1,
    });
    cleanupLedger.push(cleanupEvidence);
  }
  // Retain minimal nonsecret identity after revoke for a future verified cleanup.
  const cleanupCandidate: {
    networkId?: string;
    containerId?: string;
    sessionNonce?: string;
    daemonId?: string;
    createdAt?: string;
    profile?: string;
    markerDigest?: string;
    actualHostPort?: number;
    bootFingerprint?: string;
    startedAt?: string;
    pid?: number;
    restartCount?: number;
  } = {};
  const usedIds = new Set<string>();
  const profile = PROVISIONAL_POSTGRES_PROFILE;
  const profileIdentity = fingerprint([
    profile.profileId,
    profile.image.ociIndexDigest,
    profile.image.platformManifestDigest,
    profile.image.configImageId,
  ]);
  function revoke() {
    smoke?.revoke(session);
    if (!revoked) epoch++;
    revoked = true;
    sqlVerified = false;
    consumedSqlResult = undefined;
    sqlBinding = undefined;
    if (sqlReceipt) sqlReceipts.delete(sqlReceipt);
    sqlReceipt = undefined;
    for (const close of sqlClosers)
      void close().catch(() => {
        sqlCloseFailed = true;
      });
    for (const secret of secrets) secret.fill(0);
    secrets = [];
    material = undefined;
    creationRecord = undefined;
    if (issuedExternal) externalReceipts.delete(issuedExternal);
    issuedExternal = undefined;
    if (activeHandle && internal)
      pendingCreations.discard(internal.owner, activeHandle);
    activeHandle = undefined;
    if (issuedReceipt) receipts.delete(issuedReceipt);
    issuedReceipt = undefined;
    // cleanupCandidate is intentionally not cleared and grants no deletion authority.
  }
  function check(): CreationCode | undefined {
    if (revoked) return 'REVOKED';
    let now: number;
    try {
      now = performance.now();
    } catch {
      cleanupOwner?.invalidateClock();
      revoke();
      return 'CLOCK_INVALID';
    }
    if (!Number.isFinite(now) || now < lastTime) {
      cleanupOwner?.invalidateClock();
      revoke();
      return 'CLOCK_INVALID';
    }
    lastTime = now;
    if (now >= deadline) {
      revoke();
      return 'EXPIRED';
    }
    if (smoke && !smoke.operational(session)) {
      revoke();
      return 'REVOKED';
    }
    return undefined;
  }
  function failed(code: CreationCode): CreationFailure {
    revoke();
    return creationFailure(code);
  }
  async function guarded<T>(work: () => Promise<T>): Promise<T> {
    const before = check();
    if (before) throw new CreationAborted(before);
    const admittedEpoch = epoch;
    const result = await work();
    const after = check();
    if (after || epoch !== admittedEpoch)
      throw new CreationAborted(after ?? 'REVOKED');
    return result;
  }
  function imagePreflightDiagnostic(code: DockerErrorCode) {
    try {
      process.stderr.write(`B5_IMAGE_PREFLIGHT_DIAGNOSTIC ${code}\n`);
    } catch {
      // Diagnostics must never change the fail-closed result.
    }
  }
  async function create(): Promise<CreatedResult> {
    try {
      const created = createDockerObservationAdapter();
      if (!created.ok) {
        imagePreflightDiagnostic(created.code);
        return failed('DOCKER_REJECTED');
      }
      observer = created.value;
      const binding = observationInternals.get(observer);
      if (!binding) return failed('INTERNAL_FAILURE');
      internal = binding;
      const ownerEpoch = epoch;
      internal.bindAdmission(
        () => check() === undefined && epoch === ownerEpoch,
      );
      const daemon = await guarded(() =>
        observer!.captureInitialDaemonIdentity(),
      );
      if (!daemon.ok) return failed('IDENTITY_MISMATCH');
      const daemonId = daemon.value.daemonId;
      const rawImage = await guarded(() =>
        internal.observed(
          `/images/postgres@${profile.image.platformManifestDigest}/json`,
        ),
      );
      if (!rawImage.ok) {
        imagePreflightDiagnostic(rawImage.code);
        return failed('DOCKER_REJECTED');
      }
      const image = validateRawImageInspection(rawImage.value);
      if (!image.ok) {
        imagePreflightDiagnostic(image.code);
        return failed('DOCKER_REJECTED');
      }
      const imageEnv = z
        .looseObject({
          Config: z.looseObject({
            Env: z.array(z.string()),
          }),
        })
        .parse(rawImage.value).Config.Env;
      for (let index = 0; index < 3; index++) secrets.push(randomBytes(32));
      const nonce = secrets[0].toString('hex');
      const marker = secrets[1].toString('hex');
      const password = secrets[2].toString('hex');
      const database = `agent_${nonce.slice(0, 24)}`;
      const user = `agent_${nonce.slice(24, 48)}`;
      const environment = Object.freeze(
        [
          ...imageEnv,
          `POSTGRES_DB=${database}`,
          `POSTGRES_USER=${user}`,
          `POSTGRES_PASSWORD=${password}`,
        ].map((entry) => {
          const separator = entry.indexOf('=');
          return Object.freeze({
            name: entry.slice(0, separator),
            valueDigest: createHash('sha256')
              .update(entry.slice(separator + 1), 'utf8')
              .digest('hex'),
          });
        }),
      );
      const intent: CleanupIntent = Object.freeze({
        operationalDeadline: deadline,
        cleanupDeadline: deadline + 60000,
        daemonId,
        profile,
        profileIdentity,
        sessionNonce: nonce,
        labels: Object.freeze({
          'vector.agent.owner': 'agent-postgres-test-session-v1',
          'vector.agent.session': nonce,
          'vector.agent.disposable': 'true',
        }),
        database,
        user,
        dataDirectory: profile.image.pgdata,
        environment,
        markerDigest: createHash('sha256').update(marker, 'utf8').digest('hex'),
        digestRepresentation: 'TOKEN_HEX_UTF8_SHA256_V1',
      });
      cleanupBinding = Object.freeze({
        session,
        operation: operation!,
        adapter: observer,
        owner: internal.owner,
        port,
      });
      const cleanupBound = cleanupBinding;
      cleanupEvidence = Object.freeze({
        version: 0,
        intent,
        network: null,
        container: null,
        startDispatched: false,
        marker: 'NOT_SENT',
      });
      cleanupLedger.push(cleanupEvidence);
      cleanupOwner = new CleanupOwner(
        binding,
        intent,
        () => cleanupEvidence!,
        () =>
          cleanupBinding === cleanupBound &&
          cleanupBound.session === session &&
          cleanupBound.operation === operation &&
          cleanupBound.adapter === observer &&
          cleanupBound.owner === internal.owner &&
          cleanupBound.port === port &&
          observationInternals.get(cleanupBound.adapter) === internal &&
          internal.daemon() === intent.daemonId,
        () =>
          [inFlight, externalFlight].filter(
            (flight): flight is Promise<CreatedResult> => flight !== undefined,
          ),
        lastTime,
        internal.socketPath,
        cleanupAllowed,
      );
      cleanupCandidate.sessionNonce = nonce;
      cleanupCandidate.daemonId = daemonId;
      cleanupCandidate.profile = profileIdentity;
      const network = await guarded(async () => {
        appendCleanup({ network: Object.freeze({ stage: 'CANDIDATE_ONLY' }) });
        const payload = {
          name: `agent_${nonce.slice(0, 32)}`,
          sessionNonce: nonce,
        };
        smokeCreateCalls.get(port)!.reached = true;
        const response = await createOwnedDisposableNetwork(
          internal.socketPath,
          payload,
          mutationToken('NETWORK_CREATE', internal.socketPath, payload),
        );
        if (response.ok) {
          const id = z
            .looseObject({ Id: FullDockerIdSchema })
            .safeParse(response.value);
          if (id.success) {
            cleanupCandidate.networkId = id.data.Id;
            const accepted = z
              .strictObject({ Id: FullDockerIdSchema, Warning: z.literal('') })
              .safeParse(response.value);
            appendCleanup({
              network: Object.freeze({
                id: id.data.Id,
                stage: accepted.success
                  ? 'CREATE_ACKNOWLEDGED'
                  : 'CANDIDATE_ONLY',
              }),
            });
          }
        }
        return response;
      });
      if (!network.ok)
        return failed(
          network.code === 'DISPOSABLE_SETUP_REQUIRED'
            ? network.code
            : 'OUTCOME_UNKNOWN',
        );
      const networkResponse = z
        .strictObject({ Id: FullDockerIdSchema, Warning: z.literal('') })
        .safeParse(network.value);
      if (!networkResponse.success) {
        try {
          process.stderr.write(
            'B5_NETWORK_CREATE_DIAGNOSTIC RESPONSE_SCHEMA\n',
          );
        } catch {
          // Diagnostics must never change the fail-closed result.
        }
        return failed('OUTCOME_UNKNOWN');
      }
      const networkId = networkResponse.data.Id;
      if (usedIds.has(networkId)) return failed('IDENTITY_MISMATCH');
      usedIds.add(networkId);
      const empty = await guarded(() =>
        observer!.inspectEmptyOwnedNetwork({
          networkId,
          sessionNonce: nonce,
        }),
      );
      if (!empty.ok || internal.daemon() !== daemonId)
        return failed('IDENTITY_MISMATCH');
      const container = await guarded(async () => {
        appendCleanup({
          container: Object.freeze({ stage: 'CANDIDATE_ONLY' }),
        });
        const payload = {
          networkId,
          sessionNonce: nonce,
          database,
          user,
          password,
        };
        const response = await createOwnedStoppedContainer(
          internal.socketPath,
          payload,
          mutationToken('CONTAINER_CREATE', internal.socketPath, payload),
        );
        if (response.ok) {
          const id = z
            .looseObject({ Id: FullDockerIdSchema })
            .safeParse(response.value);
          if (id.success) {
            cleanupCandidate.containerId = id.data.Id;
            const accepted = z
              .strictObject({ Id: FullDockerIdSchema, Warnings: z.tuple([]) })
              .safeParse(response.value);
            appendCleanup({
              container: Object.freeze({
                id: id.data.Id,
                stage: accepted.success
                  ? 'CREATE_ACKNOWLEDGED'
                  : 'CANDIDATE_ONLY',
              }),
            });
          }
        }
        return response;
      });
      if (!container.ok) return failed('OUTCOME_UNKNOWN');
      const containerResponse = z
        .strictObject({ Id: FullDockerIdSchema, Warnings: z.tuple([]) })
        .safeParse(container.value);
      if (!containerResponse.success) return failed('OUTCOME_UNKNOWN');
      const containerId = containerResponse.data.Id;
      if (usedIds.has(containerId)) return failed('IDENTITY_MISMATCH');
      usedIds.add(containerId);
      // Re-read daemon after CREATE before allowing private retention.
      const sameDaemon = await guarded(() =>
        observer!.captureInitialDaemonIdentity(),
      );
      if (!sameDaemon.ok || sameDaemon.value.daemonId !== daemonId)
        return failed('IDENTITY_MISMATCH');
      creationRecord = Object.freeze({
        sessionNonce: nonce,
        markerToken: marker,
        containerId,
        networkId,
        imageId: profile.image.platformManifestDigest,
        database,
        user,
        host: '127.0.0.1',
        port: null,
        dataDirectory: profile.image.pgdata,
        environment: [...environment],
      });
      activeHandle = pendingCreations.retain(
        internal.owner,
        container.value,
        creationRecord,
      );
      if (!activeHandle) return failed('INTERNAL_FAILURE');
      const inspected = await guarded(() =>
        observer!.inspectCreatedContainer(activeHandle),
      );
      if (!inspected.ok || internal.daemon() !== daemonId)
        return failed('IDENTITY_MISMATCH');
      const observedAtMonotonicMs = lastTime;
      const createdAt = inspected.value.createdAt;
      appendCleanup({
        container: Object.freeze({
          id: containerId,
          stage: 'CONTAINER_IDENTITY_VERIFIED',
          createdAt,
        }),
      });
      cleanupCandidate.createdAt = createdAt;
      cleanupCandidate.markerDigest = createHash('sha256')
        .update(marker, 'utf8')
        .digest('hex');
      pendingCreations.discard(internal.owner, activeHandle);
      activeHandle = undefined;
      const receipt = Object.freeze(Object.create(null) as object);
      const identity: CreatedIdentity = Object.freeze({
        phase: 'RESOURCE_CREATED',
        containerId,
        networkId,
        daemonId,
        createdAt,
        identityFingerprint: fingerprint([
          profile.profileId,
          profile.image.ociIndexDigest,
          profile.image.platformManifestDigest,
          profile.image.configImageId,
          nonce,
          daemonId,
          networkId,
          containerId,
          createdAt,
          database,
          user,
          createHash('sha256').update(marker, 'utf8').digest('hex'),
          environment
            .map((entry) => [entry.name, entry.valueDigest])
            .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
        ]),
        observedAtMonotonicMs,
        bootFingerprint: null,
      });
      receipts.set(receipt, {
        session,
        operation: operation!,
        epoch,
        owner: internal.owner,
        profile: profileIdentity,
        identity,
      });
      issuedReceipt = receipt;
      // Successful CREATE is not the end of the secret lifetime. Fixed-purpose
      // future operations must use this same owner; no getter/SQL bridge exists.
      material = Object.freeze({
        session,
        operation: operation!,
        epoch,
        adapter: observer,
        owner: internal.owner,
        port,
        profile: profileIdentity,
        identity,
        database,
        user,
        passwordDigest: createHash('sha256')
          .update(password, 'utf8')
          .digest('hex'),
        markerDigest: cleanupCandidate.markerDigest,
        nonce: secrets[0],
        marker: secrets[1],
        password: secrets[2],
      });
      return Object.freeze({
        ok: true,
        receipt,
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
    } catch (error) {
      if (error instanceof CreationAborted) return failed(error.code);
      const invalid = check();
      return failed(invalid ?? 'INTERNAL_FAILURE');
    }
  }
  const port: OwnedDockerCreationPort = Object.freeze({
    agentDataSourceTarget() {
      if (
        check() ||
        !smoke ||
        !sqlVerified ||
        !consumedSqlResult ||
        agentTargetIssued ||
        !material ||
        !sqlBinding ||
        !externalConsumed ||
        internal.daemon() !== material.identity.daemonId
      )
        return Object.freeze({ ok: false as const });
      const retained = material;
      const binding = sqlBinding;
      const admittedEpoch = epoch;
      const admittedAt = lastTime;
      const target = Object.freeze({
        host: '127.0.0.1' as const,
        port: binding.record.port,
        database: retained.database,
        username: retained.user,
        password: retained.password.toString('hex'),
      });
      const permit = Object.freeze(Object.create(null) as object);
      agentDataSourceTargets.set(permit, {
        target,
        valid: () =>
          !check() &&
          sqlVerified &&
          material === retained &&
          sqlBinding === binding &&
          epoch === admittedEpoch &&
          lastTime < admittedAt + 30000 &&
          internal.daemon() === retained.identity.daemonId,
      });
      agentTargetIssued = true;
      return Object.freeze({ ok: true as const, target, permit });
    },
    agentMigrationRequest(target: unknown, permit: unknown) {
      if (
        target === null ||
        typeof target !== 'object' ||
        permit === null ||
        typeof permit !== 'object' ||
        !isOwnedAgentDataSourceTarget(target, permit) ||
        !material ||
        !sqlBinding ||
        !consumedSqlResult
      )
        return Object.freeze({ ok: false as const });
      const retained = material;
      const binding = sqlBinding;
      const proof = consumedSqlResult;
      const admittedEpoch = epoch;
      const valid = () =>
        !check() &&
        sqlVerified &&
        material === retained &&
        sqlBinding === binding &&
        consumedSqlResult === proof &&
        epoch === admittedEpoch &&
        internal.daemon() === retained.identity.daemonId;
      const revalidateDocker = async () => {
        if (!valid()) throw new Error('AGENT_MIGRATION_TARGET_UNVERIFIED');
        const at = lastTime;
        const version = await guarded(() => observer!.getVersion());
        const daemon = await guarded(() =>
          observer!.captureInitialDaemonIdentity(),
        );
        const image = await guarded(() =>
          internal.observed(
            `/images/postgres@${profile.image.platformManifestDigest}/json`,
          ),
        );
        const running = await guarded(() =>
          observer!.inspectLifecycleContainer({
            phase: 'RUNNING',
            record: binding.record,
            createdAt: retained.identity.createdAt,
            boot: binding.boot,
          }),
        );
        const network = await guarded(() =>
          observer!.inspectNetwork(binding.record),
        );
        const marker = await guarded(() =>
          observer!.readOwnershipMarker(binding.record.containerId),
        );
        if (
          !version.ok ||
          !daemon.ok ||
          !image.ok ||
          !validateRawImageInspection(image.value).ok ||
          !running.ok ||
          running.value.phase !== 'RUNNING' ||
          !('snapshot' in running.value) ||
          !running.value.snapshot ||
          !network.ok ||
          !marker.ok ||
          !valid() ||
          lastTime - at > 1000
        )
          throw new Error('AGENT_MIGRATION_TARGET_UNVERIFIED');
        const consistency = checkTargetConsistency({
          creationRecord: binding.record,
          inspection: {
            ...running.value.snapshot,
            network: network.value,
            marker: marker.value,
          },
          request: {
            host: binding.record.host,
            port: binding.record.port,
            database: binding.record.database,
            user: binding.record.user,
            options: TARGET_DATA_SOURCE_FLAGS,
            environmentOverrides: {},
          },
        });
        if (consistency.status !== 'CONSISTENT_NOT_VERIFIED')
          throw new Error('AGENT_MIGRATION_TARGET_UNVERIFIED');
      };
      const request: import('./agent-migration-executor').AgentMigrationRequest =
        Object.freeze({
          target,
          connectPermit: permit,
          expected: Object.freeze({
            database: retained.database,
            user: retained.user,
            databaseOid: proof.databaseOid,
            roleOid: proof.bootstrapRoleOid,
            probeRoleOid: proof.probeRoleOid,
            nonce: retained.nonce.toString('hex'),
            markerDigest: retained.markerDigest,
            containerId: retained.identity.containerId,
            networkId: retained.identity.networkId,
            daemonId: retained.identity.daemonId,
            profileHash: retained.profile,
            bootFingerprint: binding.fingerprint,
          }),
          revalidateDocker,
          track: (close: () => Promise<void>) => {
            if (!valid()) throw new Error('AGENT_MIGRATION_TARGET_UNVERIFIED');
            sqlClosers.add(close);
          },
          untrack: (close: () => Promise<void>) => {
            sqlClosers.delete(close);
          },
        });
      return Object.freeze({ ok: true as const, request });
    },
    sqlStatus() {
      return sqlVerified && !check() ? 'SQL_VERIFIED' : 'NOT_VERIFIED';
    },
    consumeSqlReceipt(receipt: unknown): SqlProbeResult {
      const entry =
        receipt && typeof receipt === 'object'
          ? sqlReceipts.get(receipt)
          : undefined;
      if (!entry) return { ok: false, code: 'SQL_REJECTED' };
      sqlReceipts.delete(receipt as object);
      sqlReceipt = undefined;
      if (
        check() ||
        entry.epoch !== epoch ||
        entry.binding !== sqlBinding ||
        lastTime - entry.at > 1000 ||
        !sqlVerified
      ) {
        revoke();
        return { ok: false, code: 'SQL_REJECTED' };
      }
      if (entry.result.ok) consumedSqlResult = entry.result;
      return entry.result;
    },
    verifySqlIdentity(value?: unknown): Promise<OwnedSqlIdentityResult> {
      const rejected: SqlProbeResult = {
        ok: false,
        code: 'SQL_REJECTED',
        substage: 'ADMISSION',
        failureKind: 'REJECTED',
      };
      if (
        value !== undefined ||
        !setupAllowed() ||
        check() ||
        !externalConsumed ||
        !material ||
        !sqlBinding
      )
        return Promise.resolve(rejected);
      sqlFlight ??= (async () => {
        const retained = material,
          binding = sqlBinding,
          admittedEpoch = epoch;
        const valid = () =>
          !check() &&
          material === retained &&
          epoch === admittedEpoch &&
          retained.session === session &&
          retained.port === port &&
          retained.adapter === observer &&
          retained.owner === internal.owner &&
          retained.operation === operation &&
          internal.daemon() === retained.identity.daemonId &&
          sqlBinding === binding &&
          externalConsumed;
        const revalidateDocker = async () => {
          if (!valid()) throw new Error('SQL_REJECTED');
          const at = lastTime;
          const version = await guarded(() => observer!.getVersion());
          const daemon = await guarded(() =>
            observer!.captureInitialDaemonIdentity(),
          );
          const image = await guarded(() =>
            internal.observed(
              `/images/postgres@${profile.image.platformManifestDigest}/json`,
            ),
          );
          if (
            !version.ok ||
            !daemon.ok ||
            !image.ok ||
            !validateRawImageInspection(image.value).ok
          )
            throw new Error('SQL_REJECTED');
          const running = await guarded(() =>
            observer!.inspectLifecycleContainer({
              phase: 'RUNNING',
              record: binding.record,
              createdAt: retained.identity.createdAt,
              boot: binding.boot,
            }),
          );
          const network = await guarded(() =>
            observer!.inspectNetwork(binding.record),
          );
          const marker = await guarded(() =>
            observer!.readOwnershipMarker(binding.record.containerId),
          );
          if (
            !running.ok ||
            running.value.phase !== 'RUNNING' ||
            !('snapshot' in running.value) ||
            !running.value.snapshot ||
            !network.ok ||
            !marker.ok ||
            !valid() ||
            lastTime - at > 1000
          )
            throw new Error('SQL_REJECTED');
          const consistency = checkTargetConsistency({
            creationRecord: binding.record,
            inspection: {
              ...running.value.snapshot,
              network: network.value,
              marker: marker.value,
            },
            request: {
              host: binding.record.host,
              port: binding.record.port,
              database: binding.record.database,
              user: binding.record.user,
              options: TARGET_DATA_SOURCE_FLAGS,
              environmentOverrides: {},
            },
          });
          if (consistency.status !== 'CONSISTENT_NOT_VERIFIED')
            throw new Error('SQL_REJECTED');
        };
        const request: OwnedSqlProbeRequest = Object.freeze({
          port: binding.record.port,
          database: retained.database,
          user: retained.user,
          password: retained.password,
          nonce: retained.nonce.toString('hex'),
          markerDigest: retained.markerDigest,
          containerId: retained.identity.containerId,
          networkId: retained.identity.networkId,
          daemonId: retained.identity.daemonId,
          profileHash: retained.profile,
          bootFingerprint: binding.fingerprint,
          deadline,
          revalidateDocker,
          track: (close: () => Promise<void>) => {
            if (!valid()) throw new Error('SQL_REJECTED');
            sqlClosers.add(close);
          },
          untrack: (close: () => Promise<void>) => {
            sqlClosers.delete(close);
          },
        });
        ownedSqlRequests.set(request, valid);
        try {
          // Fixed lazy SQL consumer; no caller config, module path or query.
          /* eslint-disable @typescript-eslint/no-require-imports -- Fixed lazy SQL module, no caller path. */
          const sql =
            require('./postgres-identity-probes') as typeof import('./postgres-identity-probes');
          /* eslint-enable @typescript-eslint/no-require-imports */
          const result = await sql.verifyOwnedPostgresIdentity(request);
          if (
            !result.ok ||
            !valid() ||
            !Number.isFinite(result.observedAtMonotonicMs) ||
            result.observedAtMonotonicMs > lastTime ||
            lastTime - result.observedAtMonotonicMs > 1000
          ) {
            revoke();
            return result.ok ? rejected : result;
          }
          sqlVerified = true;
          const receipt = Object.freeze(Object.create(null) as object);
          sqlReceipts.set(receipt, {
            epoch,
            binding,
            at: result.observedAtMonotonicMs,
            result,
          });
          sqlReceipt = receipt;
          return Object.freeze({ ok: true as const, receipt });
        } catch {
          revoke();
          return rejected;
        } finally {
          ownedSqlRequests.delete(request);
        }
      })();
      return sqlFlight;
    },
    cleanupOwned(value?: unknown): Promise<CleanupResult> {
      const rejected = (
        status: CleanupResult['status'],
        code?: CleanupResult['code'],
      ): CleanupResult =>
        Object.freeze({
          status,
          ...(code ? { code } : {}),
          container: !operation
            ? 'NOT_CREATED'
            : cleanupCandidate.containerId
              ? 'RETAINED'
              : 'UNKNOWN',
          network: !operation
            ? 'NOT_CREATED'
            : cleanupCandidate.networkId
              ? 'RETAINED'
              : 'UNKNOWN',
          connectionAuthorized: false,
          migrationAuthorized: false,
        });
      if (value !== undefined)
        return Promise.resolve(rejected('REFUSED', 'INVALID_REQUEST'));
      revoke(); // Immediate barrier; cleanup never uses operational check/epoch.
      if (sqlFlight || sqlClosers.size) {
        return (async () => {
          await Promise.allSettled([...sqlClosers].map((close) => close()));
          if (sqlFlight) await sqlFlight;
          if (sqlCloseFailed || sqlClosers.size)
            return rejected('ORPHANED', 'OUTCOME_UNKNOWN');
          return cleanupOwner
            ? cleanupOwner.request()
            : rejected('ORPHANED', 'INCOMPLETE_EVIDENCE');
        })();
      }
      if (!cleanupOwner)
        return Promise.resolve(
          rejected(
            operation ? 'ORPHANED' : 'NOT_REQUIRED',
            operation ? 'MISSING_CREATION_PROVENANCE' : undefined,
          ),
        );
      return cleanupOwner.request();
    },
    tightenDeadline(value: unknown) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
        return creationFailure('INVALID_REQUEST');
      const invalid = check();
      if (invalid) return creationFailure(invalid);
      // Once intent is pinned its absolute grace cannot diverge from the original
      // operational bound. Core tightens before CREATE; later changes fail closed.
      if (cleanupEvidence) return creationFailure('INVALID_STATE');
      deadline = Math.min(deadline, value);
      const expired = check();
      return expired
        ? creationFailure(expired)
        : Object.freeze({
            ok: true,
            connectionAuthorized: false,
            migrationAuthorized: false,
          });
    },
    createStoppedAndInspect(value?: unknown): Promise<CreatedResult> {
      if (value !== undefined)
        return Promise.resolve(creationFailure('INVALID_REQUEST'));
      const invalid = check();
      if (invalid) return Promise.resolve(creationFailure(invalid));
      if (!setupAllowed() || (smoke && !cleanupAllowed()))
        return Promise.resolve(creationFailure('DISPOSABLE_SETUP_REQUIRED'));
      if (inFlight) return inFlight;
      if (operation) return Promise.resolve(creationFailure('INVALID_STATE'));
      operation = Object.freeze({});
      inFlight = create().finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
    consumeCreatedReceipt(receipt: unknown): ConsumedCreatedResult {
      const invalid = check();
      if (invalid) return creationFailure(invalid);
      const member =
        receipt !== null && typeof receipt === 'object'
          ? receipts.get(receipt)
          : undefined;
      if (!member) return creationFailure('INVALID_REQUEST');
      if (
        member.session !== session ||
        member.operation !== operation ||
        member.epoch !== epoch ||
        member.owner !== internal?.owner ||
        member.profile !== profileIdentity ||
        member.identity.daemonId !== internal.daemon() ||
        !material ||
        material.session !== session ||
        material.operation !== operation ||
        material.epoch !== epoch ||
        material.adapter !== observer ||
        material.owner !== internal.owner ||
        material.port !== port ||
        material.profile !== profileIdentity ||
        material.identity !== member.identity ||
        material.nonce !== secrets[0] ||
        material.marker !== secrets[1] ||
        material.password !== secrets[2] ||
        material.database !==
          `agent_${material.nonce.toString('hex').slice(0, 24)}` ||
        material.user !==
          `agent_${material.nonce.toString('hex').slice(24, 48)}` ||
        material.markerDigest !==
          createHash('sha256')
            .update(material.marker.toString('hex'), 'utf8')
            .digest('hex') ||
        material.passwordDigest !==
          createHash('sha256')
            .update(material.password.toString('hex'), 'utf8')
            .digest('hex')
      )
        return failed('IDENTITY_MISMATCH');
      receipts.delete(receipt as object);
      issuedReceipt = undefined;
      if (lastTime - member.identity.observedAtMonotonicMs > 1000)
        return failed('STALE_OBSERVATION');
      creationConsumed = true;
      return Object.freeze({
        ok: true,
        value: member.identity,
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
    },
    startAndVerifyExternal(value?: unknown): Promise<CreatedResult> {
      if (value !== undefined)
        return Promise.resolve(creationFailure('INVALID_REQUEST'));
      const invalid = check();
      if (invalid) return Promise.resolve(creationFailure(invalid));
      if (!setupAllowed())
        return Promise.resolve(creationFailure('DISPOSABLE_SETUP_REQUIRED'));
      if (externalFlight) return externalFlight;
      if (!creationConsumed || !material || externalStarted)
        return Promise.resolve(creationFailure('INVALID_STATE'));
      externalStarted = true;
      externalFlight = (async (): Promise<CreatedResult> => {
        try {
          const retained = material;
          if (
            !retained ||
            retained.port !== port ||
            retained.adapter !== observer ||
            retained.epoch !== epoch
          )
            return failed('IDENTITY_MISMATCH');
          const pending = validatePendingCreationDescription(creationRecord);
          if (!pending.ok) return failed('IDENTITY_MISMATCH');
          const stopped = await guarded(() =>
            observer!.inspectLifecycleContainer({
              phase: 'STOPPED_BEFORE_START',
              record: pending.value,
              createdAt: retained.identity.createdAt,
            }),
          );
          if (!stopped.ok) return failed('IDENTITY_MISMATCH');
          const started = await guarded(() => {
            appendCleanup({ startDispatched: true });
            return startOwnedContainer(
              internal.socketPath,
              retained.identity.containerId,
              mutationToken(
                'START',
                internal.socketPath,
                retained.identity.containerId,
              ),
            );
          });
          if (!started.ok) return failed('OUTCOME_UNKNOWN');
          const running = await guarded(() =>
            observer!.inspectLifecycleContainer({
              phase: 'RUNNING',
              record: pending.value,
              createdAt: retained.identity.createdAt,
            }),
          );
          if (
            !running.ok ||
            running.value.phase !== 'RUNNING' ||
            !running.value.boot ||
            !running.value.actualBinding ||
            !('snapshot' in running.value) ||
            !running.value.snapshot
          )
            return failed('IDENTITY_MISMATCH');
          const record = TargetCreationRecordSchema.parse({
            ...pending.value,
            port: running.value.actualBinding.hostPort,
          });
          const boot = running.value.boot;
          appendCleanup({
            container: Object.freeze({
              id: record.containerId,
              stage: 'RUNNING_IDENTITY_VERIFIED',
              createdAt: retained.identity.createdAt,
              actualHostPort: record.port,
              boot: Object.freeze({ ...boot }),
            }),
          });
          const runningAt = lastTime;
          const bootFingerprint = fingerprint([
            retained.identity.identityFingerprint,
            boot.startedAt,
            boot.pid,
            boot.restartCount,
            record.port,
          ]);
          cleanupCandidate.actualHostPort = record.port;
          cleanupCandidate.bootFingerprint = bootFingerprint;
          cleanupCandidate.startedAt = boot.startedAt;
          cleanupCandidate.pid = boot.pid;
          cleanupCandidate.restartCount = boot.restartCount;
          const network = await guarded(() => observer!.inspectNetwork(record));
          if (!network.ok || internal.daemon() !== retained.identity.daemonId)
            return failed('IDENTITY_MISMATCH');
          if (lastTime - runningAt > 1000) return failed('STALE_OBSERVATION');
          const marker = Object.freeze({
            kind: 'agent-disposable-target-v1',
            sessionNonce: retained.nonce.toString('hex'),
            token: retained.marker.toString('hex'),
            containerId: record.containerId,
            database: record.database,
            user: record.user,
          });
          const written = await guarded(async () => {
            appendCleanup({ marker: 'WRITE_IN_FLIGHT' });
            try {
              const response = await writeOwnedMarker(
                internal.socketPath,
                marker,
                mutationToken('MARKER', internal.socketPath, marker),
              );
              appendCleanup({
                marker: response.ok ? 'ACKNOWLEDGED' : 'OUTCOME_UNKNOWN',
              });
              return response;
            } catch (error) {
              appendCleanup({ marker: 'OUTCOME_UNKNOWN' });
              throw error;
            }
          });
          if (!written.ok) return failed('OUTCOME_UNKNOWN');
          const read = await guarded(() =>
            observer!.readOwnershipMarker(record.containerId),
          );
          if (!read.ok) return failed('IDENTITY_MISMATCH');
          const markerAt = lastTime;
          // Re-inspect after marker I/O: never combine an old boot with fresh marker.
          const finalRunning = await guarded(() =>
            observer!.inspectLifecycleContainer({
              phase: 'RUNNING',
              record,
              createdAt: retained.identity.createdAt,
              boot,
            }),
          );
          if (
            !finalRunning.ok ||
            finalRunning.value.phase !== 'RUNNING' ||
            !('snapshot' in finalRunning.value) ||
            !finalRunning.value.snapshot
          )
            return failed('IDENTITY_MISMATCH');
          const finalRunningAt = lastTime;
          const finalNetwork = await guarded(() =>
            observer!.inspectNetwork(record),
          );
          if (
            !finalNetwork.ok ||
            internal.daemon() !== retained.identity.daemonId ||
            material !== retained
          )
            return failed('IDENTITY_MISMATCH');
          if (lastTime - finalRunningAt > 1000)
            return failed('STALE_OBSERVATION');
          if (lastTime - markerAt > 1000) return failed('STALE_OBSERVATION');
          const consistency = checkTargetConsistency({
            creationRecord: record,
            inspection: {
              ...finalRunning.value.snapshot,
              network: finalNetwork.value,
              marker: read.value,
            },
            request: {
              host: record.host,
              port: record.port,
              database: record.database,
              user: record.user,
              options: TARGET_DATA_SOURCE_FLAGS,
              environmentOverrides: {},
            },
          });
          if (consistency.status !== 'CONSISTENT_NOT_VERIFIED')
            return failed('IDENTITY_MISMATCH');
          appendCleanup({ marker: 'READ_BACK_VERIFIED' });
          const receipt = Object.freeze(Object.create(null) as object);
          externalReceipts.set(receipt, {
            session,
            operation: operation!,
            epoch,
            material: retained,
            bootFingerprint,
            observedAtMonotonicMs: lastTime,
          });
          issuedExternal = receipt;
          sqlBinding = {
            record,
            boot: Object.freeze({ ...boot }),
            fingerprint: bootFingerprint,
          };
          return Object.freeze({
            ok: true,
            receipt,
            connectionAuthorized: false,
            migrationAuthorized: false,
          });
        } catch (error) {
          return failed(
            error instanceof CreationAborted ? error.code : 'IDENTITY_MISMATCH',
          );
        }
      })();
      return externalFlight;
    },
    consumeExternalReceipt(receipt: unknown) {
      const invalid = check();
      if (invalid) return creationFailure(invalid);
      const entry =
        receipt !== null && typeof receipt === 'object'
          ? externalReceipts.get(receipt)
          : undefined;
      if (!entry) return creationFailure('INVALID_REQUEST');
      externalReceipts.delete(receipt as object);
      issuedExternal = undefined;
      if (
        entry.session !== session ||
        entry.operation !== operation ||
        entry.epoch !== epoch ||
        entry.material !== material ||
        entry.material.port !== port ||
        entry.material.adapter !== observer ||
        internal.daemon() !== entry.material.identity.daemonId
      )
        return failed('IDENTITY_MISMATCH');
      if (lastTime - entry.observedAtMonotonicMs > 1000)
        return failed('STALE_OBSERVATION');
      externalConsumed = true;
      return Object.freeze({
        ok: true,
        value: Object.freeze({
          identityFingerprint: entry.material.identity.identityFingerprint,
          bootFingerprint: entry.bootFingerprint,
          observedAtMonotonicMs: entry.observedAtMonotonicMs,
        }),
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
    },
    revoke,
  });
  smokeCreateCalls.set(port, { reached: false });
  return Object.freeze({
    ok: true as const,
    value: port,
    connectionAuthorized: false as const,
    migrationAuthorized: false as const,
  });
}
