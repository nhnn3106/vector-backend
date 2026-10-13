import { createHash } from 'node:crypto';
import {
  CaseReferenceSchema,
  UtcTimestampSchema,
  UuidSchema,
} from '../contracts/agent.schemas';
import { OfflineDecisionResultSchema } from '../contracts/offline-decision.schemas';
import {
  AgentDecision,
  DECISION_MAX_BYTES,
} from '../entities/agent-decision.entity';

const retentionMs = 90 * 86400000;
const hash = (text: string) =>
  createHash('sha256').update(text, 'utf8').digest('hex');
function date(input: string): Date {
  UtcTimestampSchema.parse(input);
  const value = new Date(input);
  if (value.toISOString() !== input)
    throw new Error('DECISION_TIMESTAMP_PRECISION');
  return value;
}
export function agentDecisionFromContract(
  input: unknown,
  binding: {
    id: string;
    caseId: string;
    runId: string;
    caseRef: string;
    createdAt: string;
  },
): AgentDecision {
  const snapshot = OfflineDecisionResultSchema.parse(input);
  if (snapshot.caseRef !== CaseReferenceSchema.parse(binding.caseRef))
    throw new Error('DECISION_CASE_SCOPE');
  const text = JSON.stringify(snapshot);
  if (Buffer.byteLength(text, 'utf8') > DECISION_MAX_BYTES)
    throw new Error('DECISION_TOO_LARGE');
  const createdAt = date(binding.createdAt);
  if (date(snapshot.preparedAt).getTime() > createdAt.getTime())
    throw new Error('DECISION_FUTURE_SNAPSHOT');
  return Object.assign(new AgentDecision(), {
    id: UuidSchema.parse(binding.id).toLowerCase(),
    caseId: UuidSchema.parse(binding.caseId).toLowerCase(),
    runId: UuidSchema.parse(binding.runId).toLowerCase(),
    caseRef: snapshot.caseRef,
    schemaVersion: 1,
    kind: snapshot.kind,
    snapshotText: text,
    payloadFingerprint: hash(text),
    createdAt,
    historyExpiresAt: new Date(createdAt.getTime() + retentionMs),
  });
}
/** Durable storage does not alter the nested offline decision's authority. */
export function agentDecisionToEnvelope(row: AgentDecision) {
  if (typeof row.snapshotText !== 'string')
    throw new Error('DECISION_CONTENT_NOT_LOADED');
  if (
    Buffer.byteLength(row.snapshotText, 'utf8') > DECISION_MAX_BYTES ||
    hash(row.snapshotText) !== row.payloadFingerprint
  )
    throw new Error('DECISION_PAYLOAD_INTEGRITY');
  const snapshot = OfflineDecisionResultSchema.parse(
    JSON.parse(row.snapshotText),
  );
  const mapped = agentDecisionFromContract(snapshot, {
    id: row.id,
    caseId: row.caseId,
    runId: row.runId,
    caseRef: row.caseRef,
    createdAt: row.createdAt.toISOString(),
  });
  if (
    mapped.snapshotText !== row.snapshotText ||
    mapped.kind !== row.kind ||
    row.schemaVersion !== 1 ||
    mapped.historyExpiresAt.getTime() !== row.historyExpiresAt.getTime()
  )
    throw new Error('DECISION_STORAGE_INTEGRITY');
  return {
    storageVersion: 1 as const,
    durable: true as const,
    decisionId: mapped.id,
    caseId: mapped.caseId,
    runId: mapped.runId,
    storedAt: mapped.createdAt.toISOString(),
    historyExpiresAt: mapped.historyExpiresAt.toISOString(),
    executionAuthority: false as const,
    snapshot,
  };
}
