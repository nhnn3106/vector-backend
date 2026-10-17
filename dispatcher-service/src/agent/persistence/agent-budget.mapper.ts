import { z } from 'zod';
import { AgentConfigSchema } from '../agent-config';
import {
  AgentModelInputSchema,
  FingerprintSchema,
  LeaseTokenSchema,
  UtcTimestampSchema,
  UuidSchema,
} from '../contracts/agent.schemas';
import {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
} from '../entities/agent-budget.entity';

const dayMs = 86400000;
const DaySchema = z.iso.date();
const PoolSchema = z.enum(['PROACTIVE', 'REACTIVE']);
const nullableTime = UtcTimestampSchema.nullable();
const count = z.int().min(0);
const CodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/);
const ModelSchema = z.enum([
  'nvidia/nemotron-3-super-120b-a12b:free',
  'apodex/apodex-1.1-mini:free',
]);
const ProviderSchema = z.enum(['nvidia', 'novita/bf16']);
const DaySnapshotSchema = z
  .strictObject({
    day: DaySchema,
    globalLimit: count.max(30),
    proactiveLimit: count.max(20),
    reactiveLimit: count.max(10),
    proactiveReserved: count.max(20),
    proactiveConsumed: count.max(20),
    reactiveReserved: count.max(10),
    reactiveConsumed: count.max(10),
    createdAt: UtcTimestampSchema,
    historyExpiresAt: UtcTimestampSchema,
  })
  .superRefine((day, ctx) => {
    const invalid =
      day.proactiveLimit + day.reactiveLimit > day.globalLimit ||
      day.proactiveReserved + day.proactiveConsumed > day.proactiveLimit ||
      day.reactiveReserved + day.reactiveConsumed > day.reactiveLimit ||
      day.proactiveReserved +
        day.proactiveConsumed +
        day.reactiveReserved +
        day.reactiveConsumed >
        day.globalLimit ||
      day.createdAt.slice(0, 10) !== day.day ||
      Date.parse(day.historyExpiresAt) !==
        Date.parse(`${day.day}T00:00:00Z`) + 91 * dayMs;
    if (invalid)
      ctx.addIssue({ code: 'custom', message: 'BUDGET_DAY_INVALID' });
  });
const ReservationSnapshotSchema = z
  .strictObject({
    id: UuidSchema,
    runId: UuidSchema,
    budgetDay: DaySchema,
    pool: PoolSchema,
    reservationRequestId: UuidSchema,
    leaseVersion: LeaseTokenSchema,
    grantedCalls: z.int().min(1).max(2),
    consumedCalls: count.max(2),
    releasedCalls: count.max(2),
    createdAt: UtcTimestampSchema,
    closedAt: nullableTime,
    historyExpiresAt: UtcTimestampSchema,
  })
  .superRefine((row, ctx) => {
    const closed = row.consumedCalls + row.releasedCalls === row.grantedCalls;
    if (
      row.consumedCalls + row.releasedCalls > row.grantedCalls ||
      closed !== (row.closedAt !== null) ||
      (row.closedAt !== null &&
        Date.parse(row.closedAt) < Date.parse(row.createdAt)) ||
      row.createdAt.slice(0, 10) !== row.budgetDay ||
      Date.parse(row.historyExpiresAt) !==
        Date.parse(row.createdAt) + 90 * dayMs
    )
      ctx.addIssue({ code: 'custom', message: 'BUDGET_RESERVATION_INVALID' });
  });
const AttemptSnapshotSchema = z
  .strictObject({
    id: UuidSchema,
    runId: UuidSchema,
    reservationId: UuidSchema,
    pool: PoolSchema,
    budgetDay: DaySchema,
    leaseVersion: LeaseTokenSchema,
    leaseOwner: UuidSchema,
    workerFenceVersion: LeaseTokenSchema,
    attemptNo: z.int().min(1).max(4),
    modelId: ModelSchema,
    providerId: ProviderSchema,
    requestFingerprint: FingerprintSchema,
    status: z.enum([
      'ADMITTED',
      'COMPLETED',
      'TIMED_OUT',
      'PROVIDER_ERROR',
      'OUTCOME_UNKNOWN',
    ]),
    admittedAt: UtcTimestampSchema,
    finishedAt: nullableTime,
    errorCode: CodeSchema.nullable(),
    httpStatus: z.int().min(100).max(599).nullable(),
    latencyMs: count.max(90000).nullable(),
    actualModelId: ModelSchema.nullable(),
    actualProviderId: ProviderSchema.nullable(),
    inputTokens: count.max(1000000).nullable(),
    outputTokens: count.max(1000000).nullable(),
    totalTokens: count.max(2000000).nullable(),
    // PostgreSQL numeric(20,12) remains a decimal string; no binary floating-point money.
    costUsd: z
      .string()
      .regex(/^(0|[1-9]\d{0,7})\.\d{12}$/)
      .nullable(),
    inputProjection: AgentModelInputSchema.nullable(),
    projectionExpiresAt: UtcTimestampSchema,
    projectionPurgedAt: nullableTime,
    historyExpiresAt: UtcTimestampSchema,
  })
  .superRefine((row, ctx) => {
    const issue = () =>
      ctx.addIssue({ code: 'custom', message: 'MODEL_ATTEMPT_INVALID' });
    if (
      row.costUsd !== null &&
      row.costUsd !== '0.000000000000' &&
      (row.status !== 'PROVIDER_ERROR' ||
        row.errorCode !== 'COST_POLICY_VIOLATION')
    )
      issue();
    if (
      (row.modelId === 'nvidia/nemotron-3-super-120b-a12b:free'
        ? 'nvidia'
        : 'novita/bf16') !== row.providerId
    )
      issue();
    if (
      (row.actualModelId === null) !== (row.actualProviderId === null) ||
      (row.actualModelId !== null &&
        (row.actualModelId !== row.modelId ||
          row.actualProviderId !== row.providerId))
    )
      issue();
    const usage = [row.inputTokens, row.outputTokens, row.totalTokens];
    if (
      !(usage.every((v) => v === null) || usage.every((v) => v !== null)) ||
      (row.totalTokens !== null &&
        row.totalTokens !== row.inputTokens! + row.outputTokens!)
    )
      issue();
    if (
      row.admittedAt.slice(0, 10) !== row.budgetDay ||
      (row.finishedAt !== null &&
        Date.parse(row.finishedAt) < Date.parse(row.admittedAt)) ||
      Date.parse(row.projectionExpiresAt) !==
        Date.parse(row.admittedAt) + 30 * dayMs ||
      Date.parse(row.historyExpiresAt) !==
        Date.parse(row.admittedAt) + 90 * dayMs
    )
      issue();
    if (row.inputProjection === null) {
      if (
        row.projectionPurgedAt === null ||
        Date.parse(row.projectionPurgedAt) < Date.parse(row.projectionExpiresAt)
      )
        issue();
    } else if (row.projectionPurgedAt !== null) issue();
    const unknownMetadata =
      row.httpStatus !== null ||
      usage.some((v) => v !== null) ||
      row.costUsd !== null ||
      row.actualModelId !== null ||
      row.actualProviderId !== null;
    if (row.status === 'ADMITTED') {
      if (
        row.finishedAt !== null ||
        row.errorCode !== null ||
        row.latencyMs !== null ||
        unknownMetadata
      )
        issue();
    } else {
      if (row.finishedAt === null) issue();
      if (row.status === 'COMPLETED') {
        if (
          row.errorCode !== null ||
          row.httpStatus === null ||
          row.httpStatus < 200 ||
          row.httpStatus > 299
        )
          issue();
      } else if (row.status === 'PROVIDER_ERROR') {
        if (row.errorCode === null) issue();
      } else if (
        row.errorCode !==
          (row.status === 'TIMED_OUT' ? 'MODEL_TIMEOUT' : 'OUTCOME_UNKNOWN') ||
        unknownMetadata
      )
        issue();
    }
  });

function date(value: string): Date {
  UtcTimestampSchema.parse(value);
  const fraction = /\.(\d+)Z$/.exec(value)?.[1];
  if (fraction && /[1-9]/.test(fraction.slice(3)))
    throw new Error('BUDGET_TIMESTAMP_PRECISION');
  return new Date(value);
}
function iso(value: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new Error('BUDGET_TIMESTAMP_INVALID');
  return UtcTimestampSchema.parse(value.toISOString());
}
const uuid = (value: string) => UuidSchema.parse(value).toLowerCase();

/** Pure snapshot mapping; never reads live runtime configuration for an existing day. */
export function agentBudgetDayToSnapshot(row: AgentBudgetDay) {
  return DaySnapshotSchema.parse({
    day: row.day,
    globalLimit: row.globalLimit,
    proactiveLimit: row.proactiveLimit,
    reactiveLimit: row.reactiveLimit,
    proactiveReserved: row.proactiveReserved,
    proactiveConsumed: row.proactiveConsumed,
    reactiveReserved: row.reactiveReserved,
    reactiveConsumed: row.reactiveConsumed,
    createdAt: iso(row.createdAt),
    historyExpiresAt: iso(row.historyExpiresAt),
  });
}
export function agentBudgetDayFromConfig(
  day: string,
  createdAt: string,
  configInput: unknown,
): AgentBudgetDay {
  const config = AgentConfigSchema.parse(configInput);
  const row = Object.assign(new AgentBudgetDay(), {
    day: DaySchema.parse(day),
    globalLimit: config.dailyQuota,
    proactiveLimit: config.proactiveQuota,
    reactiveLimit: config.reactiveQuota,
    proactiveReserved: 0,
    proactiveConsumed: 0,
    reactiveReserved: 0,
    reactiveConsumed: 0,
    createdAt: date(createdAt),
    historyExpiresAt: new Date(Date.parse(`${day}T00:00:00Z`) + 91 * dayMs),
  });
  agentBudgetDayToSnapshot(row);
  return row;
}
export function agentBudgetReservationToSnapshot(row: AgentBudgetReservation) {
  return ReservationSnapshotSchema.parse({
    id: row.id,
    runId: row.runId,
    budgetDay: row.budgetDay,
    pool: row.pool,
    reservationRequestId: row.reservationRequestId,
    leaseVersion: row.leaseVersion,
    grantedCalls: row.grantedCalls,
    consumedCalls: row.consumedCalls,
    releasedCalls: row.releasedCalls,
    createdAt: iso(row.createdAt),
    closedAt: row.closedAt === null ? null : iso(row.closedAt),
    historyExpiresAt: iso(row.historyExpiresAt),
  });
}
export function agentBudgetReservationFromSnapshot(
  input: unknown,
): AgentBudgetReservation {
  const snapshot = ReservationSnapshotSchema.parse(input);
  const row = new AgentBudgetReservation();
  Object.assign(row, snapshot, {
    id: uuid(snapshot.id),
    runId: uuid(snapshot.runId),
    reservationRequestId: uuid(snapshot.reservationRequestId),
    createdAt: date(snapshot.createdAt),
    closedAt: snapshot.closedAt === null ? null : date(snapshot.closedAt),
    historyExpiresAt: date(snapshot.historyExpiresAt),
  });
  agentBudgetReservationToSnapshot(row);
  return row;
}

/** Snapshot comparison only; actual counter updates must lock the PostgreSQL rows. */
export function validateAgentBudgetDayTransition(
  previous: AgentBudgetDay,
  next: AgentBudgetDay,
): void {
  const before = agentBudgetDayToSnapshot(previous);
  const after = agentBudgetDayToSnapshot(next);
  for (const key of [
    'day',
    'globalLimit',
    'proactiveLimit',
    'reactiveLimit',
    'createdAt',
    'historyExpiresAt',
  ] as const)
    if (before[key] !== after[key])
      throw new Error('BUDGET_DAY_IDENTITY_CHANGED');
  if (
    after.proactiveConsumed < before.proactiveConsumed ||
    after.reactiveConsumed < before.reactiveConsumed
  )
    throw new Error('BUDGET_DAY_CONSUMPTION_RESET');
}
export function validateAgentBudgetReservationTransition(
  previous: AgentBudgetReservation,
  next: AgentBudgetReservation,
): void {
  const before = agentBudgetReservationToSnapshot(previous);
  const after = agentBudgetReservationToSnapshot(next);
  for (const key of [
    'id',
    'runId',
    'budgetDay',
    'pool',
    'reservationRequestId',
    'leaseVersion',
    'grantedCalls',
    'createdAt',
    'historyExpiresAt',
  ] as const)
    if (before[key] !== after[key])
      throw new Error('BUDGET_RESERVATION_IDENTITY_CHANGED');
  if (
    after.consumedCalls < before.consumedCalls ||
    after.releasedCalls < before.releasedCalls
  )
    throw new Error('BUDGET_RESERVATION_COUNTER_RESET');
  if (before.closedAt !== null && before.closedAt !== after.closedAt)
    throw new Error('BUDGET_RESERVATION_CLOSED_CHANGED');
}

/** Requires explicitly selected sanitized input projection; does not load prompt/response. */
export function agentModelAttemptToSnapshot(row: AgentModelAttempt) {
  if (row.inputProjectionText === undefined)
    throw new Error('MODEL_PROJECTION_NOT_LOADED');
  let inputProjection: unknown = null;
  if (row.inputProjectionText !== null) {
    if (
      typeof row.inputProjectionText !== 'string' ||
      Buffer.byteLength(row.inputProjectionText, 'utf8') > 49152
    )
      throw new Error('MODEL_PROJECTION_TOO_LARGE');
    inputProjection = JSON.parse(row.inputProjectionText);
  }
  const input: Record<string, unknown> = { inputProjection };
  for (const key of [
    'id',
    'runId',
    'reservationId',
    'pool',
    'budgetDay',
    'leaseVersion',
    'leaseOwner',
    'workerFenceVersion',
    'attemptNo',
    'modelId',
    'providerId',
    'requestFingerprint',
    'status',
    'errorCode',
    'httpStatus',
    'latencyMs',
    'actualModelId',
    'actualProviderId',
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'costUsd',
  ] as const)
    input[key] = row[key];
  for (const key of [
    'admittedAt',
    'finishedAt',
    'projectionExpiresAt',
    'projectionPurgedAt',
    'historyExpiresAt',
  ] as const)
    input[key] = row[key] === null ? null : iso(row[key]);
  const snapshot = AttemptSnapshotSchema.parse(input);
  if (
    snapshot.inputProjection !== null &&
    JSON.stringify(snapshot.inputProjection) !== row.inputProjectionText
  )
    throw new Error('MODEL_PROJECTION_NOT_CANONICAL');
  return snapshot;
}
export function agentModelAttemptFromSnapshot(
  input: unknown,
): AgentModelAttempt {
  const snapshot = AttemptSnapshotSchema.parse(input);
  const row = new AgentModelAttempt();
  // Only explicit schema fields enter the entity; inputProjection is not an entity property.
  const { inputProjection, ...metadata } = snapshot;
  Object.assign(row, metadata, {
    id: uuid(snapshot.id),
    runId: uuid(snapshot.runId),
    reservationId: uuid(snapshot.reservationId),
    leaseOwner: uuid(snapshot.leaseOwner),
  });
  for (const key of [
    'admittedAt',
    'finishedAt',
    'projectionExpiresAt',
    'projectionPurgedAt',
    'historyExpiresAt',
  ] as const)
    Object.assign(row, {
      [key]: snapshot[key] === null ? null : date(snapshot[key]),
    });
  row.inputProjectionText =
    inputProjection === null ? null : JSON.stringify(inputProjection);
  agentModelAttemptToSnapshot(row);
  return row;
}

/** Static membership check only, not atomic consumption, quota accounting or live fencing. */
export function validateAgentAttemptReservationBinding(
  attempt: AgentModelAttempt,
  reservation: AgentBudgetReservation,
): void {
  const call = agentModelAttemptToSnapshot(attempt);
  const grant = agentBudgetReservationToSnapshot(reservation);
  if (
    call.reservationId !== grant.id ||
    call.runId !== grant.runId ||
    call.pool !== grant.pool ||
    call.budgetDay !== grant.budgetDay ||
    call.leaseVersion !== grant.leaseVersion ||
    Date.parse(call.admittedAt) < Date.parse(grant.createdAt)
  )
    throw new Error('MODEL_RESERVATION_BINDING_INVALID');
}

/** Pure lifecycle validation. The future repository must enforce CAS and recheck
 * protection under locks. Network or projection cleanup is never performed here. */
export function validateAgentModelAttemptTransition(
  previous: AgentModelAttempt,
  next: AgentModelAttempt,
): void {
  const before = agentModelAttemptToSnapshot(previous);
  const after = agentModelAttemptToSnapshot(next);
  for (const key of [
    'id',
    'runId',
    'reservationId',
    'pool',
    'budgetDay',
    'leaseVersion',
    'leaseOwner',
    'workerFenceVersion',
    'attemptNo',
    'modelId',
    'providerId',
    'requestFingerprint',
    'admittedAt',
    'projectionExpiresAt',
    'historyExpiresAt',
  ] as const)
    if (before[key] !== after[key])
      throw new Error('MODEL_ATTEMPT_IDENTITY_CHANGED');
  if (before.status !== 'ADMITTED') {
    for (const key of [
      'status',
      'finishedAt',
      'errorCode',
      'httpStatus',
      'latencyMs',
      'actualModelId',
      'actualProviderId',
      'inputTokens',
      'outputTokens',
      'totalTokens',
      'costUsd',
    ] as const)
      if (before[key] !== after[key])
        throw new Error('MODEL_ATTEMPT_TERMINAL_CHANGED');
  }
  if (before.inputProjection === null) {
    if (
      after.inputProjection !== null ||
      before.projectionPurgedAt !== after.projectionPurgedAt
    )
      throw new Error('MODEL_PROJECTION_PURGE_CHANGED');
  } else if (
    after.inputProjection !== null &&
    previous.inputProjectionText !== next.inputProjectionText
  )
    throw new Error('MODEL_PROJECTION_IMMUTABLE');
}
