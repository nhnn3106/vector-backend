import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AgentConfigSchema } from '../agent-config';
import {
  AgentRunStatusSchema,
  UtcTimestampSchema,
  UuidSchema,
} from '../contracts/agent.schemas';
import { AGENT_RETENTION_HOLDER_TYPES } from '../entities/agent-retention-hold.entity';
import { AgentAuditLog } from '../entities/agent-audit-log.entity';

export const AUDIT_HISTORY_MS = 90 * 24 * 60 * 60 * 1000;
export const AUDIT_ENVELOPE_MAX_BYTES = 8192;
const timestamp = UtcTimestampSchema.refine((value) => {
  const fraction = /\.(\d+)Z$/.exec(value)?.[1];
  return !fraction || !/[1-9]/.test(fraction.slice(3));
}, 'Persistence requires millisecond precision');
const generation = z
  .string()
  .regex(/^(0|[1-9]\d{0,15})$/)
  .refine(
    (value) =>
      /^(0|[1-9]\d{0,15})$/.test(value) &&
      BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER),
  );
const count = z.int().min(0).max(1000000).nullable();
const base = z.strictObject({
  id: UuidSchema,
  schemaVersion: z.literal(1),
  caseId: UuidSchema,
  actorRef: z.string().regex(/^actor_[a-f0-9]{64}$/),
  occurredAt: timestamp,
  createdAt: timestamp,
  historyExpiresAt: timestamp,
});
const run = { runId: UuidSchema };
export const AgentAuditLogSnapshotSchema = z
  .discriminatedUnion('eventCode', [
    base.extend({
      eventCode: z.literal('RETENTION_ACTION'),
      runId: z.null(),
      details: z.discriminatedUnion('target', [
        z.strictObject({
          operationId: UuidSchema,
          action: z.literal('CONTENT_PURGE'),
          target: z.literal('EVIDENCE'),
          evidenceCount: z.int().min(1).max(1000),
          attemptCount: z.literal(0),
          deletedRowCount: z.literal(0),
        }),
        z.strictObject({
          operationId: UuidSchema,
          action: z.literal('CONTENT_PURGE'),
          target: z.literal('MODEL_INPUT'),
          evidenceCount: z.literal(0),
          attemptCount: z.int().min(1).max(1000),
          deletedRowCount: z.literal(0),
        }),
        z.strictObject({
          operationId: UuidSchema,
          action: z.literal('HISTORY_DELETE'),
          target: z.literal('RUN_HISTORY'),
          evidenceCount: z.literal(0),
          attemptCount: z.literal(0),
          deletedRowCount: z.int().min(1).max(1000),
        }),
      ]),
    }),
    base.extend({
      eventCode: z.literal('CASE_REGISTERED'),
      runId: z.null(),
      details: z.strictObject({
        caseKind: z.enum([
          'REDISPATCH_EXHAUSTED',
          'SYNTHETIC',
          'CASCADING_REJECTION',
          'MULTI_VEHICLE_SPLIT',
        ]),
      }),
    }),
    base.extend({
      ...run,
      eventCode: z.literal('RUN_ADMITTED'),
      details: z.strictObject({
        generation,
        trigger: z.enum(['PROACTIVE', 'REACTIVE', 'SMOKE']),
      }),
    }),
    base.extend({
      ...run,
      eventCode: z.literal('RUN_STATE_CHANGED'),
      details: z
        .strictObject({
          fromStatus: AgentRunStatusSchema,
          toStatus: AgentRunStatusSchema,
        })
        .refine(
          (value) => value.fromStatus !== value.toStatus,
          'State change requires different statuses',
        ),
    }),
    base.extend({
      ...run,
      eventCode: z.literal('BUDGET_RESERVED'),
      details: z.strictObject({
        reservationId: UuidSchema,
        pool: z.enum(['PROACTIVE', 'REACTIVE']),
        utcDay: z.iso.date(),
        grantedCalls: z.int().min(1).max(2),
      }),
    }),
    base.extend({
      ...run,
      eventCode: z.literal('MODEL_ATTEMPT_RECORDED'),
      details: z
        .strictObject({
          attemptNo: z.int().min(1).max(4),
          outcome: z.enum([
            'ADMITTED',
            'COMPLETED',
            'TIMED_OUT',
            'PROVIDER_ERROR',
            'OUTCOME_UNKNOWN',
          ]),
          model: z.union([
            AgentConfigSchema.shape.primaryModel,
            AgentConfigSchema.shape.secondaryModel,
          ]),
          provider: z.union([
            AgentConfigSchema.shape.primaryProvider,
            AgentConfigSchema.shape.secondaryProvider,
          ]),
          actualModel: z
            .union([
              AgentConfigSchema.shape.primaryModel,
              AgentConfigSchema.shape.secondaryModel,
            ])
            .nullable(),
          actualProvider: z
            .union([
              AgentConfigSchema.shape.primaryProvider,
              AgentConfigSchema.shape.secondaryProvider,
            ])
            .nullable(),
          reason: z
            .enum([
              'MODEL_TIMEOUT',
              'OUTCOME_UNKNOWN',
              'PROVIDER_ERROR',
              'RATE_LIMITED',
              'COST_POLICY_VIOLATION',
            ])
            .nullable(),
          inputTokens: count,
          outputTokens: count,
          totalTokens: z.int().min(0).max(2000000).nullable(),
          costUsd: z
            .string()
            .regex(/^(0|[1-9]\d{0,7})(\.\d{1,12})?$/)
            .nullable(),
        })
        .superRefine((value, context) => {
          const reject = (message: string) =>
            context.addIssue({ code: 'custom', message });
          if (
            (value.model === 'nvidia/nemotron-3-super-120b-a12b:free') !==
            (value.provider === 'nvidia')
          )
            reject('Model/provider mismatch');
          if (
            (value.actualModel === null) !== (value.actualProvider === null) ||
            (value.actualModel !== null &&
              (value.actualModel !== value.model ||
                value.actualProvider !== value.provider))
          )
            reject('Actual provider mismatch');
          const usage = [
            value.inputTokens,
            value.outputTokens,
            value.totalTokens,
          ];
          if (
            usage.some((value) => value === null) &&
            usage.some((value) => value !== null)
          )
            reject('Incomplete usage');
          if (
            value.inputTokens !== null &&
            value.outputTokens !== null &&
            value.totalTokens !== value.inputTokens + value.outputTokens
          )
            reject('Usage total mismatch');
          if (
            value.costUsd !== null &&
            !/^0(?:\.0+)?$/.test(value.costUsd) &&
            (value.outcome !== 'PROVIDER_ERROR' ||
              value.reason !== 'COST_POLICY_VIOLATION')
          )
            reject('Nonzero cost is a provider policy failure');
          if (
            ['ADMITTED', 'TIMED_OUT', 'OUTCOME_UNKNOWN'].includes(
              value.outcome,
            ) &&
            (usage.some((value) => value !== null) ||
              value.costUsd !== null ||
              value.actualModel !== null ||
              value.actualProvider !== null)
          )
            reject('Unconfirmed outcome cannot claim provider usage');
          if (
            (['ADMITTED', 'COMPLETED'].includes(value.outcome) &&
              value.reason !== null) ||
            (value.outcome === 'PROVIDER_ERROR' &&
              ![
                'PROVIDER_ERROR',
                'RATE_LIMITED',
                'COST_POLICY_VIOLATION',
              ].includes(value.reason ?? '')) ||
            (value.outcome === 'TIMED_OUT' &&
              value.reason !== 'MODEL_TIMEOUT') ||
            (value.outcome === 'OUTCOME_UNKNOWN' &&
              value.reason !== 'OUTCOME_UNKNOWN')
          )
            reject('Outcome/reason mismatch');
        }),
    }),
    base.extend({
      ...run,
      eventCode: z.literal('RETENTION_HOLD_CHANGED'),
      details: z.strictObject({
        holderType: z.enum(AGENT_RETENTION_HOLDER_TYPES),
        holderId: UuidSchema,
        state: z.enum(['ACTIVE', 'RELEASED']),
      }),
    }),
    base.extend({
      eventCode: z.literal('ADMISSION_REPLAY'),
      runId: z.null(),
      details: z.strictObject({
        receiptId: UuidSchema,
        outcome: z.enum(['REPLAY', 'CONFLICT', 'EXPIRED']),
      }),
    }),
  ])
  .superRefine((value, context) => {
    if (
      value.eventCode === 'RETENTION_ACTION' &&
      value.details.operationId.toLowerCase() !== value.id.toLowerCase()
    )
      context.addIssue({
        code: 'custom',
        message: 'RETENTION_OPERATION_ID_MISMATCH',
      });
    if (
      Date.parse(value.createdAt) < Date.parse(value.occurredAt) ||
      Date.parse(value.historyExpiresAt) - Date.parse(value.occurredAt) !==
        AUDIT_HISTORY_MS
    )
      context.addIssue({
        code: 'custom',
        message: 'Invalid audit history clock',
      });
    if (
      Buffer.byteLength(JSON.stringify(value), 'utf8') >
      AUDIT_ENVELOPE_MAX_BYTES
    )
      context.addIssue({ code: 'custom', message: 'AUDIT_ENVELOPE_TOO_LARGE' });
  });
export type AgentAuditLogSnapshot = z.infer<typeof AgentAuditLogSnapshotSchema>;
const BindingSchema = z.strictObject({ id: UuidSchema, caseId: UuidSchema });
export type AgentAuditRunBinding = z.infer<typeof BindingSchema>;

/** Pseudonymization only; caller supplies trusted principal/system UUID, never model input. */
export function pseudonymousAgentAuditActor(input: unknown): string {
  const value = z
    .strictObject({
      kind: z.enum(['SYSTEM', 'DISPATCHER']),
      principalId: UuidSchema,
    })
    .parse(input);
  return `actor_${createHash('sha256')
    .update(
      JSON.stringify([
        'vector.agent.audit.actor.v1',
        value.kind,
        value.principalId.toLowerCase(),
      ]),
      'utf8',
    )
    .digest('hex')}`;
}
function validateBinding(
  snapshot: AgentAuditLogSnapshot,
  binding?: AgentAuditRunBinding,
): void {
  if (snapshot.runId === null) {
    if (binding !== undefined) throw new Error('AUDIT_UNEXPECTED_RUN_BINDING');
    return;
  }
  if (binding === undefined) throw new Error('AUDIT_RUN_BINDING_REQUIRED');
  const validated = BindingSchema.parse(binding);
  if (
    validated.id.toLowerCase() !== snapshot.runId.toLowerCase() ||
    validated.caseId.toLowerCase() !== snapshot.caseId.toLowerCase()
  )
    throw new Error('AUDIT_RUN_CASE_MISMATCH');
}
const dates = ['occurredAt', 'createdAt', 'historyExpiresAt'] as const;
export function agentAuditLogFromSnapshot(
  input: unknown,
  binding?: AgentAuditRunBinding,
): AgentAuditLog {
  const snapshot = AgentAuditLogSnapshotSchema.parse(input);
  validateBinding(snapshot, binding);
  const row = Object.assign(new AgentAuditLog(), snapshot);
  for (const key of dates)
    Object.assign(row, { [key]: new Date(snapshot[key]) });
  return row;
}
export function agentAuditLogToSnapshot(
  row: AgentAuditLog,
  binding?: AgentAuditRunBinding,
): AgentAuditLogSnapshot {
  const input: Record<string, unknown> = {};
  for (const key of [
    'id',
    'schemaVersion',
    'caseId',
    'runId',
    'actorRef',
    'eventCode',
    'details',
  ] as const)
    input[key] = row[key];
  for (const key of dates) {
    const value = row[key];
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      throw new Error('PERSISTENCE_TIMESTAMP_INVALID');
    input[key] = value.toISOString();
  }
  const snapshot = AgentAuditLogSnapshotSchema.parse(input);
  validateBinding(snapshot, binding);
  return snapshot;
}
/** Semantic comparison, never a fingerprint of PostgreSQL JSONB serialization. */
export function validateAgentAuditLogUnchanged(
  previous: AgentAuditLog,
  next: AgentAuditLog,
  binding?: AgentAuditRunBinding,
): void {
  if (
    !isDeepStrictEqual(
      agentAuditLogToSnapshot(previous, binding),
      agentAuditLogToSnapshot(next, binding),
    )
  )
    throw new Error('AUDIT_APPEND_ONLY');
}
