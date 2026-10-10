import { z } from 'zod';
import { UtcTimestampSchema, UuidSchema } from '../contracts/agent.schemas';
import {
  AGENT_RETENTION_HOLDER_TYPES,
  AgentRetentionHold,
} from '../entities/agent-retention-hold.entity';

export const RETENTION_HOLD_HISTORY_MS = 90 * 24 * 60 * 60 * 1000;
const timestamp = UtcTimestampSchema.refine((value) => {
  const fraction = /\.(\d+)Z$/.exec(value)?.[1];
  return !fraction || !/[1-9]/.test(fraction.slice(3));
}, 'Persistence requires millisecond precision');
const base = z.strictObject({
  id: UuidSchema,
  schemaVersion: z.literal(1),
  runId: UuidSchema,
  holderType: z.enum(AGENT_RETENTION_HOLDER_TYPES),
  holderId: UuidSchema,
  createdAt: timestamp,
  reviewDeadline: timestamp.nullable(),
});
/** Internal lifecycle view only. Holder existence/authorization is server repository work. */
export const AgentRetentionHoldSnapshotSchema = z
  .discriminatedUnion('state', [
    base.extend({
      state: z.literal('ACTIVE'),
      releasedAt: z.null(),
      historyExpiresAt: z.null(),
    }),
    base.extend({
      state: z.literal('RELEASED'),
      releasedAt: timestamp,
      historyExpiresAt: timestamp,
    }),
  ])
  .superRefine((value, context) => {
    const created = Date.parse(value.createdAt);
    if (
      value.reviewDeadline !== null &&
      Date.parse(value.reviewDeadline) < created
    )
      context.addIssue({
        code: 'custom',
        message: 'Review deadline precedes creation',
      });
    if (
      value.state === 'RELEASED' &&
      (Date.parse(value.releasedAt) < created ||
        Date.parse(value.historyExpiresAt) - Date.parse(value.releasedAt) !==
          RETENTION_HOLD_HISTORY_MS)
    )
      context.addIssue({
        code: 'custom',
        message: 'Invalid release/history clock',
      });
  });
export type AgentRetentionHoldSnapshot = z.infer<
  typeof AgentRetentionHoldSnapshotSchema
>;
const dates = [
  'createdAt',
  'releasedAt',
  'reviewDeadline',
  'historyExpiresAt',
] as const;

export function agentRetentionHoldFromSnapshot(
  input: unknown,
): AgentRetentionHold {
  const snapshot = AgentRetentionHoldSnapshotSchema.parse(input);
  const row = Object.assign(new AgentRetentionHold(), snapshot);
  for (const key of dates)
    Object.assign(row, {
      [key]: snapshot[key] === null ? null : new Date(snapshot[key]),
    });
  return row;
}
export function agentRetentionHoldToSnapshot(
  row: AgentRetentionHold,
): AgentRetentionHoldSnapshot {
  const input: Record<string, unknown> = {};
  for (const key of [
    'id',
    'schemaVersion',
    'runId',
    'holderType',
    'holderId',
    'state',
  ] as const)
    input[key] = row[key];
  for (const key of dates) {
    const value = row[key];
    if (
      value !== null &&
      (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    )
      throw new Error('PERSISTENCE_TIMESTAMP_INVALID');
    input[key] = value === null ? null : value.toISOString();
  }
  return AgentRetentionHoldSnapshotSchema.parse(input);
}

/** Pure transition check, not atomic acquisition/release or cleanup authorization. */
export function validateAgentRetentionHoldTransition(
  previous: AgentRetentionHold,
  next: AgentRetentionHold,
): void {
  const before = agentRetentionHoldToSnapshot(previous);
  const after = agentRetentionHoldToSnapshot(next);
  for (const key of [
    'id',
    'schemaVersion',
    'runId',
    'holderType',
    'holderId',
    'createdAt',
    'reviewDeadline',
  ] as const)
    if (before[key] !== after[key])
      throw new Error('RETENTION_HOLD_IDENTITY_IMMUTABLE');
  if (before.state === 'RELEASED' && after.state === 'ACTIVE')
    throw new Error('RETENTION_HOLDER_REUSE_FORBIDDEN');
  if (
    before.state === 'RELEASED' &&
    (before.releasedAt !== after.releasedAt ||
      before.historyExpiresAt !== after.historyExpiresAt)
  )
    throw new Error('RETENTION_HOLD_RELEASE_IMMUTABLE');
}

/** Computes a candidate row only; caller must authorize and commit release atomically. */
export function releasedAgentRetentionHoldCandidate(
  row: AgentRetentionHold,
  releasedAt: string,
): AgentRetentionHold {
  const before = agentRetentionHoldToSnapshot(row);
  const release = timestamp.parse(releasedAt);
  const next = agentRetentionHoldFromSnapshot({
    ...before,
    state: 'RELEASED',
    releasedAt: release,
    historyExpiresAt: new Date(
      Date.parse(release) + RETENTION_HOLD_HISTORY_MS,
    ).toISOString(),
  });
  validateAgentRetentionHoldTransition(row, next);
  return next;
}
