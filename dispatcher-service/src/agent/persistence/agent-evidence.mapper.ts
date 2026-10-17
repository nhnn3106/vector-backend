import { z } from 'zod';
import {
  AgentToolNameSchema,
  FingerprintSchema,
  LeaseTokenSchema,
  ToolEvidenceSchema,
  UtcTimestampSchema,
  UuidSchema,
} from '../contracts/agent.schemas';
import { AgentEvidence } from '../entities/agent-evidence.entity';

const dayMs = 86400000;
const MetadataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  evidenceId: UuidSchema,
  runId: UuidSchema,
  toolCallId: UuidSchema,
  toolName: AgentToolNameSchema,
  leaseToken: LeaseTokenSchema,
  observedAt: UtcTimestampSchema,
  sourceUpdatedAt: UtcTimestampSchema.nullable(),
  inputFingerprint: FingerprintSchema,
  outputFingerprint: FingerprintSchema,
  redactionVersion: z.literal(1),
  durationMs: z.int().min(0),
});
type EvidenceMetadata = z.infer<typeof MetadataSchema>;
export type AgentEvidenceContent =
  | {
      status: 'CONTENT_AVAILABLE';
      evidence: z.infer<typeof ToolEvidenceSchema>;
    }
  | { status: 'CONTENT_PURGED'; metadata: EvidenceMetadata; purgedAt: string };

function iso(value: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new Error('EVIDENCE_TIMESTAMP_INVALID');
  return UtcTimestampSchema.parse(value.toISOString());
}
function date(value: string): Date {
  UtcTimestampSchema.parse(value);
  const fraction = /\.(\d+)Z$/.exec(value)?.[1];
  if (fraction && /[1-9]/.test(fraction.slice(3)))
    throw new Error('EVIDENCE_TIMESTAMP_PRECISION');
  return new Date(value);
}
function duration(value: string): number {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,15})$/.test(value) ||
    BigInt(value) > BigInt(Number.MAX_SAFE_INTEGER)
  )
    throw new Error('EVIDENCE_DURATION_INVALID');
  return Number(value);
}

/** Requires explicitly selected projectionText. A missing column never means purged content.
 * Validates structure, not case authorization, lease ownership or cleanup protection. */
export function agentEvidenceToContent(
  row: AgentEvidence,
): AgentEvidenceContent {
  const metadata = MetadataSchema.parse({
    schemaVersion: row.schemaVersion,
    evidenceId: row.id,
    runId: row.runId,
    toolCallId: row.toolCallId,
    toolName: row.toolName,
    leaseToken: row.leaseToken,
    observedAt: iso(row.observedAt),
    sourceUpdatedAt:
      row.sourceUpdatedAt === null ? null : iso(row.sourceUpdatedAt),
    inputFingerprint: row.inputFingerprint,
    outputFingerprint: row.outputFingerprint,
    redactionVersion: row.redactionVersion,
    durationMs: duration(row.durationMs),
  });
  const createdAt = Date.parse(iso(row.createdAt));
  const contentExpiresAt = Date.parse(iso(row.contentExpiresAt));
  if (
    contentExpiresAt !== createdAt + 30 * dayMs ||
    Date.parse(iso(row.historyExpiresAt)) !== createdAt + 90 * dayMs
  )
    throw new Error('EVIDENCE_RETENTION_INVALID');
  if (row.projectionText === null) {
    if (row.purgedAt === null) throw new Error('EVIDENCE_PURGE_STATE_INVALID');
    const purgedAt = iso(row.purgedAt);
    if (Date.parse(purgedAt) < contentExpiresAt)
      throw new Error('EVIDENCE_PURGE_TOO_EARLY');
    return { status: 'CONTENT_PURGED', metadata, purgedAt };
  }
  if (typeof row.projectionText !== 'string')
    throw new Error('EVIDENCE_CONTENT_NOT_LOADED');
  if (row.purgedAt !== null) throw new Error('EVIDENCE_PURGE_STATE_INVALID');
  // Check exact stored envelope before parsing; whitespace also counts toward the cap.
  if (Buffer.byteLength(row.projectionText, 'utf8') > 8192)
    throw new Error('EVIDENCE_PROJECTION_TOO_LARGE');
  const projection: unknown = JSON.parse(row.projectionText);
  const evidence = ToolEvidenceSchema.parse({ ...metadata, projection });
  // Inserted payloads use the canonical backend serialization; do not silently rewrite them.
  if (JSON.stringify(evidence.projection) !== row.projectionText)
    throw new Error('EVIDENCE_PROJECTION_NOT_CANONICAL');
  return { status: 'CONTENT_AVAILABLE', evidence };
}

/** Insert mapping only. createdAt must come from trusted persistence time, not model input. */
export function agentEvidenceFromContract(
  input: unknown,
  createdAt: string,
): AgentEvidence {
  const parsed = ToolEvidenceSchema.parse(input);
  // PostgreSQL stores UUID text in lowercase. Normalize before the immutable insert
  // so the JSON envelope and hydrated UUID column remain exactly consistent.
  const evidence = ToolEvidenceSchema.parse({
    ...parsed,
    evidenceId: parsed.evidenceId.toLowerCase(),
    runId: parsed.runId.toLowerCase(),
    toolCallId: parsed.toolCallId.toLowerCase(),
    projection: {
      ...parsed.projection,
      toolCallId: parsed.projection.toolCallId.toLowerCase(),
    },
  });
  const row: AgentEvidence = Object.assign(new AgentEvidence(), evidence, {
    id: evidence.evidenceId,
    durationMs: String(evidence.durationMs),
  });
  delete (row as AgentEvidence & { evidenceId?: string }).evidenceId;
  delete (row as AgentEvidence & { projection?: unknown }).projection;
  row.observedAt = date(evidence.observedAt);
  row.sourceUpdatedAt =
    evidence.sourceUpdatedAt === null ? null : date(evidence.sourceUpdatedAt);
  row.createdAt = date(createdAt);
  row.contentExpiresAt = new Date(row.createdAt.getTime() + 30 * dayMs);
  row.historyExpiresAt = new Date(row.createdAt.getTime() + 90 * dayMs);
  row.projectionText = JSON.stringify(evidence.projection);
  row.purgedAt = null;
  agentEvidenceToContent(row);
  return row;
}

/** Pure purge-transition validation. Caller must additionally check active holds/receipts
 * under transaction locks; this function neither authorizes nor performs cleanup. */
export function validateAgentEvidenceContentPurge(
  previous: AgentEvidence,
  next: AgentEvidence,
): void {
  const before = agentEvidenceToContent(previous);
  const after = agentEvidenceToContent(next);
  for (const key of [
    'id',
    'runId',
    'toolCallId',
    'toolName',
    'schemaVersion',
    'redactionVersion',
    'leaseToken',
    'inputFingerprint',
    'outputFingerprint',
    'durationMs',
    'observedAt',
    'sourceUpdatedAt',
    'createdAt',
    'contentExpiresAt',
    'historyExpiresAt',
  ] as const) {
    const oldValue = previous[key];
    const newValue = next[key];
    if (
      (oldValue instanceof Date ? oldValue.getTime() : oldValue) !==
      (newValue instanceof Date ? newValue.getTime() : newValue)
    )
      throw new Error('EVIDENCE_IMMUTABLE_FIELD_CHANGED');
  }
  if (after.status !== 'CONTENT_PURGED')
    throw new Error('EVIDENCE_PURGE_STATE_INVALID');
  if (before.status === 'CONTENT_PURGED' && before.purgedAt !== after.purgedAt)
    throw new Error('EVIDENCE_PURGE_MARKER_CHANGED');
}
