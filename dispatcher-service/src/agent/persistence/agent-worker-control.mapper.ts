import { z } from 'zod';
import {
  LeaseTokenSchema,
  UtcTimestampSchema,
  UuidSchema,
} from '../contracts/agent.schemas';
import {
  AGENT_WORKER_SLOT,
  AgentWorkerControl,
} from '../entities/agent-worker-control.entity';

const timestamp = UtcTimestampSchema.refine((value) => {
  const fraction = /\.(\d+)Z$/.exec(value)?.[1];
  return !fraction || !/[1-9]/.test(fraction.slice(3));
}, 'Persistence requires millisecond precision');

/** Internal persistence view, not an execution context or authorization token. */
export const AgentWorkerControlSnapshotSchema = z
  .strictObject({
    slotId: z.literal(AGENT_WORKER_SLOT),
    fenceVersion: z.union([z.literal('0'), LeaseTokenSchema]),
    leaseOwner: UuidSchema.nullable(),
    activeRunId: UuidSchema.nullable(),
    leaseExpiresAt: timestamp.nullable(),
    heartbeatAt: timestamp.nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
    attemptsPerMinute: z.number().int().min(1).max(10),
    lastModelAdmittedAt: timestamp.nullable(),
    nextModelAdmissionAt: timestamp.nullable(),
  })
  .superRefine((value, context) => {
    const reject = (message: string) =>
      context.addIssue({ code: 'custom', message });
    const created = Date.parse(value.createdAt);
    const updated = Date.parse(value.updatedAt);
    if (updated < created) reject('Worker clock moved backwards');
    const ownership = [
      value.leaseOwner,
      value.activeRunId,
      value.leaseExpiresAt,
      value.heartbeatAt,
    ];
    const count = ownership.filter((field) => field !== null).length;
    if (count !== 0 && count !== 4) reject('Incomplete ownership');
    if (count === 4) {
      if (value.fenceVersion === '0')
        reject('Owned worker requires a positive fence');
      const heartbeat = Date.parse(value.heartbeatAt!);
      const expiry = Date.parse(value.leaseExpiresAt!);
      if (
        heartbeat < created ||
        heartbeat > updated ||
        expiry <= heartbeat ||
        expiry - heartbeat > 120000
      )
        reject('Invalid worker lease clock');
    }
    const last = value.lastModelAdmittedAt;
    const next = value.nextModelAdmissionAt;
    if ((last === null) !== (next === null))
      reject('Incomplete admission clock');
    if (last !== null && next !== null) {
      const admitted = Date.parse(last);
      if (
        admitted < created ||
        admitted > updated ||
        Date.parse(next) - admitted < Math.ceil(60000 / value.attemptsPerMinute)
      )
        reject('Invalid admission pacing');
    }
  });
export type AgentWorkerControlSnapshot = z.infer<
  typeof AgentWorkerControlSnapshotSchema
>;
const dates = [
  'createdAt',
  'updatedAt',
  'leaseExpiresAt',
  'heartbeatAt',
  'lastModelAdmittedAt',
  'nextModelAdmissionAt',
] as const;

export function agentWorkerControlFromSnapshot(
  input: unknown,
): AgentWorkerControl {
  const snapshot = AgentWorkerControlSnapshotSchema.parse(input);
  const row = Object.assign(new AgentWorkerControl(), snapshot);
  for (const key of dates)
    Object.assign(row, {
      [key]: snapshot[key] === null ? null : new Date(snapshot[key]),
    });
  return row;
}

export function agentWorkerControlToSnapshot(
  row: AgentWorkerControl,
): AgentWorkerControlSnapshot {
  const input: Record<string, unknown> = {};
  for (const key of [
    'slotId',
    'fenceVersion',
    'leaseOwner',
    'activeRunId',
    'attemptsPerMinute',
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
  return AgentWorkerControlSnapshotSchema.parse(input);
}
