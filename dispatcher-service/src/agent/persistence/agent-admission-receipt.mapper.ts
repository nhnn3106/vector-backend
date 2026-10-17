import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  FingerprintSchema,
  UtcTimestampSchema,
  UuidSchema,
} from '../contracts/agent.schemas';
import {
  AGENT_ADMISSION_OPERATIONS,
  AgentAdmissionReceipt,
} from '../entities/agent-admission-receipt.entity';

export const ADMISSION_GUARANTEE_MS = 90 * 24 * 60 * 60 * 1000;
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
const IdentitySchema = z.strictObject({
  operation: z.enum(AGENT_ADMISSION_OPERATIONS),
  scopeHash: FingerprintSchema,
  keyHash: FingerprintSchema,
  requestFingerprint: FingerprintSchema,
});
export type AgentAdmissionIdentity = z.infer<typeof IdentitySchema>;
export const AgentAdmissionReceiptSnapshotSchema = IdentitySchema.extend({
  id: UuidSchema,
  schemaVersion: z.literal(1),
  hashVersion: z.literal(1),
  caseId: UuidSchema,
  runId: UuidSchema,
  admittedGeneration: generation,
  admittedAt: timestamp,
  createdAt: timestamp,
  guaranteeUntil: timestamp,
}).superRefine((value, context) => {
  if (
    Date.parse(value.createdAt) < Date.parse(value.admittedAt) ||
    Date.parse(value.guaranteeUntil) - Date.parse(value.createdAt) <
      ADMISSION_GUARANTEE_MS
  )
    context.addIssue({
      code: 'custom',
      message: 'Invalid admission retention clock',
    });
});
export type AgentAdmissionReceiptSnapshot = z.infer<
  typeof AgentAdmissionReceiptSnapshotSchema
>;

const HashInputSchema = z.strictObject({
  operation: z.enum(AGENT_ADMISSION_OPERATIONS),
  scope: z.strictObject({ caseId: UuidSchema, principalId: UuidSchema }),
  idempotencyKey: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (value) =>
        Buffer.byteLength(value, 'utf8') <= 256 &&
        Buffer.from(value, 'utf8').toString('utf8') === value &&
        value.trim().length > 0 &&
        Array.from(value).every((character) => {
          const code = character.charCodeAt(0);
          return code >= 32 && code !== 127;
        }),
    ),
  request: z.strictObject({
    trigger: z.enum(['PROACTIVE', 'REACTIVE', 'SMOKE']),
    analysisKind: z.enum(['INITIAL', 'REANALYSIS']),
    policyVersion: z.string().regex(/^[a-zA-Z0-9.-]{1,64}$/),
    configFingerprint: FingerprintSchema,
  }),
});

/** Fixed-order JSON tuples, UTF-8 SHA-256, independent versioned domains.
 * Inputs must come from trusted authorization/request parsing. No raw input is returned.
 * Keys are opaque: no trimming or Unicode normalization. Hashing is not authorization.
 */
export function hashAgentAdmissionIdentity(
  input: unknown,
): AgentAdmissionIdentity {
  const value = HashInputSchema.parse(input);
  const hash = (tuple: readonly string[]) =>
    createHash('sha256').update(JSON.stringify(tuple), 'utf8').digest('hex');
  const scopeHash = hash([
    'vector.agent.admission.scope.v1',
    value.operation,
    value.scope.caseId.toLowerCase(),
    value.scope.principalId.toLowerCase(),
  ]);
  const keyHash = hash([
    'vector.agent.admission.key.v1',
    value.operation,
    scopeHash,
    value.idempotencyKey,
  ]);
  const requestFingerprint = hash([
    'vector.agent.admission.request.v1',
    value.operation,
    scopeHash,
    value.request.trigger,
    value.request.analysisKind,
    value.request.policyVersion,
    value.request.configFingerprint,
  ]);
  return { operation: value.operation, scopeHash, keyHash, requestFingerprint };
}

const dates = ['admittedAt', 'createdAt', 'guaranteeUntil'] as const;
export function agentAdmissionReceiptFromSnapshot(
  input: unknown,
): AgentAdmissionReceipt {
  const snapshot = AgentAdmissionReceiptSnapshotSchema.parse(input);
  const row = Object.assign(new AgentAdmissionReceipt(), snapshot);
  for (const key of dates)
    Object.assign(row, { [key]: new Date(snapshot[key]) });
  return row;
}
export function agentAdmissionReceiptToSnapshot(
  row: AgentAdmissionReceipt,
): AgentAdmissionReceiptSnapshot {
  const input: Record<string, unknown> = {};
  for (const key of [
    'id',
    'schemaVersion',
    'hashVersion',
    'operation',
    'scopeHash',
    'keyHash',
    'requestFingerprint',
    'caseId',
    'runId',
    'admittedGeneration',
  ] as const)
    input[key] = row[key];
  for (const key of dates) {
    const value = row[key];
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      throw new Error('PERSISTENCE_TIMESTAMP_INVALID');
    input[key] = value.toISOString();
  }
  return AgentAdmissionReceiptSnapshotSchema.parse(input);
}

export type AgentAdmissionReplay =
  | {
      kind: 'REPLAY';
      receiptId: string;
      caseId: string;
      runId: string;
      admittedGeneration: string;
    }
  | { kind: 'CONFLICT'; errorCode: 'IDEMPOTENCY_CONFLICT' }
  | { kind: 'EXPIRED'; errorCode: 'ADMISSION_RECEIPT_EXPIRED' }
  | { kind: 'NOT_MATCHED' };

/** Pure classification only. Never allocates a run or authorizes admission/cleanup. */
export function classifyAgentAdmissionReplay(
  row: AgentAdmissionReceipt,
  identity: unknown,
  serverNow: string,
): AgentAdmissionReplay {
  const receipt = agentAdmissionReceiptToSnapshot(row);
  const request = IdentitySchema.parse(identity);
  const now = Date.parse(timestamp.parse(serverNow));
  if (now < Date.parse(receipt.createdAt))
    throw new Error('ADMISSION_REPLAY_CLOCK_INVALID');
  if (
    receipt.operation !== request.operation ||
    receipt.scopeHash !== request.scopeHash ||
    receipt.keyHash !== request.keyHash
  )
    return { kind: 'NOT_MATCHED' };
  if (receipt.requestFingerprint !== request.requestFingerprint)
    return { kind: 'CONFLICT', errorCode: 'IDEMPOTENCY_CONFLICT' };
  if (now >= Date.parse(receipt.guaranteeUntil))
    return { kind: 'EXPIRED', errorCode: 'ADMISSION_RECEIPT_EXPIRED' };
  return {
    kind: 'REPLAY',
    receiptId: receipt.id,
    caseId: receipt.caseId,
    runId: receipt.runId,
    admittedGeneration: receipt.admittedGeneration,
  };
}
