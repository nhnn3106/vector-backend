import { createHash } from 'node:crypto';
import { AgentConfigSchema } from '../agent-config';
import {
  AgentRunSnapshotSchema,
  FingerprintSchema,
  LeaseTokenSchema,
  UtcTimestampSchema,
  type AgentRunSnapshot,
} from '../contracts/agent.schemas';
import { AgentRun } from '../entities/agent-run.entity';

const timeKeys = [
  'leaseExpiresAt',
  'heartbeatAt',
  'createdAt',
  'executionStartedAt',
  'runDeadlineAt',
  'nextAttemptAt',
  'finishedAt',
] as const;
const historyDurationMs = 90 * 24 * 60 * 60 * 1000;

function date(value: string): Date {
  UtcTimestampSchema.parse(value);
  const fraction = /\.(\d+)Z$/.exec(value)?.[1];
  if (fraction && /[1-9]/.test(fraction.slice(3)))
    throw new Error('PERSISTENCE_TIMESTAMP_PRECISION');
  const result = new Date(value);
  if (!Number.isFinite(result.getTime()))
    throw new Error('PERSISTENCE_TIMESTAMP_INVALID');
  return result;
}
function iso(value: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new Error('PERSISTENCE_TIMESTAMP_INVALID');
  return value.toISOString();
}
function generation(value: string): number {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,15})$/.test(value) ||
    BigInt(value) > BigInt(Number.MAX_SAFE_INTEGER)
  )
    throw new Error('PERSISTENCE_GENERATION_INVALID');
  return Number(value);
}

/** Pure mapping, not authorization or a substitute for transaction/lease fencing. */
export function agentRunToSnapshot(row: AgentRun): AgentRunSnapshot {
  const input: Record<string, unknown> = {
    runId: row.id,
    caseId: row.caseId,
    generation: generation(row.generation),
  };
  for (const key of [
    'schemaVersion',
    'policyVersion',
    'trigger',
    'status',
    'phase',
    'outcome',
    'reasoningMode',
    'infrastructureAttempts',
    'modelHttpAttempts',
    'toolExecutions',
    'leaseVersion',
    'leaseOwner',
    'leaseToken',
    'errorCode',
  ] as const)
    input[key] = row[key];
  for (const key of timeKeys)
    input[key] = row[key] === null ? null : iso(row[key]);
  const snapshot = AgentRunSnapshotSchema.parse(input);
  validatePersistence(row, snapshot);
  return snapshot;
}

function configHash(config: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(AgentConfigSchema.parse(config)), 'utf8')
    .digest('hex');
}

function validatePersistence(row: AgentRun, snapshot: AgentRunSnapshot): void {
  const config = AgentConfigSchema.parse(row.configSnapshot);
  FingerprintSchema.parse(row.configFingerprint);
  if (row.configFingerprint !== configHash(config))
    throw new Error('PERSISTENCE_CONFIG_FINGERPRINT');
  if (row.workerFenceVersion !== null)
    LeaseTokenSchema.parse(row.workerFenceVersion);
  if (
    (snapshot.status === 'RUNNING' && row.workerFenceVersion === null) ||
    (snapshot.status === 'QUEUED' && row.workerFenceVersion !== null)
  )
    throw new Error('PERSISTENCE_WORKER_FENCE');
  const updated = Date.parse(iso(row.updatedAt));
  if (updated < Date.parse(snapshot.createdAt))
    throw new Error('PERSISTENCE_UPDATED_AT');
  if (snapshot.finishedAt === null) {
    if (row.historyExpiresAt !== null)
      throw new Error('PERSISTENCE_HISTORY_EXPIRY');
  } else if (
    row.historyExpiresAt === null ||
    Date.parse(iso(row.historyExpiresAt)) !==
      Date.parse(snapshot.finishedAt) + historyDurationMs
  )
    throw new Error('PERSISTENCE_HISTORY_EXPIRY');
  if (
    snapshot.infrastructureAttempts > config.maxInfrastructureAttempts ||
    snapshot.modelHttpAttempts > config.maxModelAttempts ||
    snapshot.toolExecutions > config.maxToolExecutions
  )
    throw new Error('PERSISTENCE_CONFIG_BOUNDS');
  if (
    snapshot.executionStartedAt !== null &&
    snapshot.runDeadlineAt !== null &&
    Date.parse(snapshot.runDeadlineAt) -
      Date.parse(snapshot.executionStartedAt) >
      config.runTimeoutMs
  )
    throw new Error('PERSISTENCE_CONFIG_BOUNDS');
  if (
    snapshot.heartbeatAt !== null &&
    snapshot.leaseExpiresAt !== null &&
    Date.parse(snapshot.leaseExpiresAt) - Date.parse(snapshot.heartbeatAt) >
      config.leaseMs
  )
    throw new Error('PERSISTENCE_CONFIG_BOUNDS');
}

/** Requires an explicitly loaded validated configuration; never reads environment/secrets. */
export function agentRunFromSnapshot(
  input: unknown,
  persistence: {
    configSnapshot: unknown;
    workerFenceVersion: string | null;
    updatedAt: string;
  },
): AgentRun {
  const snapshot = AgentRunSnapshotSchema.parse(input);
  const row = new AgentRun();
  Object.assign(row, snapshot, {
    id: snapshot.runId,
    generation: String(snapshot.generation),
  });
  // The wire identifier is not an entity column.
  delete (row as AgentRun & { runId?: string }).runId;
  for (const key of timeKeys)
    Object.assign(row, {
      [key]: snapshot[key] === null ? null : date(snapshot[key]),
    });
  row.configSnapshot = AgentConfigSchema.parse(persistence.configSnapshot);
  row.configFingerprint = configHash(row.configSnapshot);
  row.workerFenceVersion = persistence.workerFenceVersion;
  row.updatedAt = date(persistence.updatedAt);
  row.historyExpiresAt =
    snapshot.finishedAt === null
      ? null
      : new Date(Date.parse(snapshot.finishedAt) + historyDurationMs);
  agentRunToSnapshot(row);
  return row;
}
