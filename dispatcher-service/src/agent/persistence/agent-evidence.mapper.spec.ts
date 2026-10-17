import { AgentEvidence } from '../entities/agent-evidence.entity';
import {
  agentEvidenceFromContract,
  agentEvidenceToContent,
  validateAgentEvidenceContentPurge,
} from './agent-evidence.mapper';

const id = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const observedAt = '2026-10-10T00:00:00.000Z';
const createdAt = '2026-10-11T00:00:00.000Z';
function projection(status: 'OK' | 'PARTIAL' | 'ERROR' = 'OK') {
  const envelope = {
    schemaVersion: 1,
    toolCallId: id,
    status,
    evidenceRefs: ['evidence_one'],
  };
  if (status === 'ERROR')
    return {
      ...envelope,
      toolName: 'get_redispatch_case',
      error: { code: 'READ_TIMEOUT', retryable: true },
    };
  const data = {
    toolName: 'get_redispatch_case',
    caseRef: 'case_one',
    offerAttempt: 4,
    maxRedispatchAttempts: 3,
    orderRefs: ['order_one'],
    checks: [
      {
        code: 'ELIGIBILITY',
        result: status === 'PARTIAL' ? 'UNKNOWN' : 'PASS',
        mandatory: true,
        evidenceRefs: ['evidence_one'],
      },
    ],
  };
  return status === 'OK'
    ? { ...envelope, data }
    : {
        ...envelope,
        data,
        missingFields: [],
        unknownMandatoryConstraints: ['ELIGIBILITY'],
      };
}
function contract(status: 'OK' | 'PARTIAL' | 'ERROR' = 'OK') {
  return {
    schemaVersion: 1,
    evidenceId: id,
    runId: otherId,
    toolCallId: id,
    toolName: 'get_redispatch_case',
    leaseToken: '9223372036854775807',
    observedAt,
    sourceUpdatedAt: null,
    inputFingerprint: 'a'.repeat(64),
    outputFingerprint: 'b'.repeat(64),
    redactionVersion: 1,
    durationMs: 5,
    projection: projection(status),
  };
}
function row() {
  return agentEvidenceFromContract(contract(), createdAt);
}
function exactEnvelope(bytes: number) {
  const base = projection('OK');
  if (!('data' in base)) throw new Error('Expected data');
  for (let count = 1; count <= 100; count++) {
    for (let codeLength = 1; codeLength <= 80; codeLength++) {
      const checks = Array.from({ length: count }, (_, index) => ({
        code: index === count - 1 ? 'A' : 'B'.repeat(codeLength),
        result: 'PASS',
        mandatory: true,
        evidenceRefs: [],
      }));
      const payload = { ...base, data: { ...base.data, checks } };
      const remaining =
        bytes - Buffer.byteLength(JSON.stringify(payload), 'utf8');
      if (remaining >= 0 && remaining < 80) {
        checks[count - 1].code = 'A'.repeat(remaining + 1);
        return payload;
      }
    }
  }
  throw new Error('Cannot construct exact envelope fixture');
}
function purged(previous = row()) {
  return Object.assign(new AgentEvidence(), previous, {
    projectionText: null,
    purgedAt: new Date(previous.contentExpiresAt.getTime()),
  });
}

describe('AgentEvidence pure mapper and purge validation', () => {
  it('normalizes UUIDs before insert without changing fingerprints', () => {
    const uuid = 'ABCDEFAB-1234-4234-8234-ABCDEFABCDEF';
    const source = {
      ...contract(),
      evidenceId: uuid,
      runId: uuid,
      toolCallId: uuid,
      projection: { ...projection(), toolCallId: uuid },
    };
    const mapped = agentEvidenceFromContract(source, createdAt);
    expect(mapped.id).toBe(uuid.toLowerCase());
    expect(mapped.runId).toBe(uuid.toLowerCase());
    expect(mapped.toolCallId).toBe(uuid.toLowerCase());
    expect(mapped.inputFingerprint).toBe(source.inputFingerprint);
    expect(mapped.outputFingerprint).toBe(source.outputFingerprint);
    const content = agentEvidenceToContent(mapped);
    if (content.status !== 'CONTENT_AVAILABLE')
      throw new Error('Expected content');
    expect(content.evidence.projection.toolCallId).toBe(uuid.toLowerCase());
    expect(source.toolCallId).toBe(uuid);
  });
  it('accepts the complete 8192-byte envelope and rejects 8193 bytes without truncating', () => {
    const payload = exactEnvelope(8192);
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBe(8192);
    const mapped = agentEvidenceFromContract(
      { ...contract(), projection: payload },
      createdAt,
    );
    expect(agentEvidenceToContent(mapped).status).toBe('CONTENT_AVAILABLE');
    expect(() =>
      agentEvidenceToContent(
        Object.assign(mapped, { projectionText: mapped.projectionText! + ' ' }),
      ),
    ).toThrow('EVIDENCE_PROJECTION_TOO_LARGE');
    expect(() =>
      agentEvidenceFromContract(
        { ...contract(), projection: exactEnvelope(8193) },
        createdAt,
      ),
    ).toThrow();
  });
  it('uses UTF-8 byte length even when character length is below the cap', () => {
    const payload = JSON.stringify({ diagnostic: '🚚Việt'.repeat(850) });
    expect(payload.length).toBeLessThan(8192);
    expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(8192);
    expect(() =>
      agentEvidenceToContent(Object.assign(row(), { projectionText: payload })),
    ).toThrow('EVIDENCE_PROJECTION_TOO_LARGE');
  });
  it.each(['OK', 'PARTIAL', 'ERROR'] as const)(
    'round-trips strict %s evidence',
    (status) => {
      const source = contract(status);
      const mapped = agentEvidenceFromContract(source, createdAt);
      expect(agentEvidenceToContent(mapped)).toEqual({
        status: 'CONTENT_AVAILABLE',
        evidence: source,
      });
      expect(mapped).not.toHaveProperty('evidenceId');
      expect(mapped).not.toHaveProperty('projection');
    },
  );
  it('anchors retention to persistence creation, not source observation', () => {
    const mapped = row();
    expect(mapped.contentExpiresAt.getTime() - mapped.createdAt.getTime()).toBe(
      2592000000,
    );
    expect(mapped.historyExpiresAt.getTime() - mapped.createdAt.getTime()).toBe(
      7776000000,
    );
    expect(mapped.createdAt.getTime()).not.toBe(mapped.observedAt.getTime());
  });
  it('preserves large tokens and duration without unsafe bigint serialization', () => {
    const mapped = agentEvidenceFromContract(
      { ...contract(), durationMs: Number.MAX_SAFE_INTEGER },
      createdAt,
    );
    expect(mapped.durationMs).toBe('9007199254740991');
    expect(mapped.leaseToken).toBe('9223372036854775807');
    expect(() => JSON.stringify(mapped)).not.toThrow();
    const view = agentEvidenceToContent(mapped);
    if (view.status !== 'CONTENT_AVAILABLE')
      throw new Error('Expected content');
    expect(view.evidence.durationMs).toBe(Number.MAX_SAFE_INTEGER);
  });
  it('returns an explicit tombstone without fabricating ToolEvidence', () => {
    const mapped = purged();
    const view = agentEvidenceToContent(mapped);
    expect(view.status).toBe('CONTENT_PURGED');
    expect(view).not.toHaveProperty('evidence');
    expect(view).not.toHaveProperty('projection');
    if (view.status !== 'CONTENT_PURGED') throw new Error('Expected tombstone');
    expect(view.metadata).not.toHaveProperty('projection');
    expect(view.metadata.outputFingerprint).toBe(contract().outputFingerprint);
  });
  it('validates purge at expiry without mutating its inputs', () => {
    const before = row();
    const after = purged(before);
    const saved = JSON.stringify(before);
    expect(() =>
      validateAgentEvidenceContentPurge(before, after),
    ).not.toThrow();
    expect(JSON.stringify(before)).toBe(saved);
    expect(() =>
      validateAgentEvidenceContentPurge(
        after,
        Object.assign(new AgentEvidence(), after),
      ),
    ).not.toThrow();
  });
  it.each([
    'id',
    'runId',
    'toolCallId',
    'inputFingerprint',
    'outputFingerprint',
    'leaseToken',
    'createdAt',
    'contentExpiresAt',
    'historyExpiresAt',
  ] as const)('rejects purge tampering with %s', (key) => {
    const before = row();
    const after = purged(before);
    const value = after[key];
    Object.assign(after, {
      [key]:
        value instanceof Date
          ? new Date(value.getTime() + 1)
          : key === 'leaseToken'
            ? '2'
            : key.includes('Fingerprint')
              ? 'c'.repeat(64)
              : value === otherId
                ? id
                : otherId,
    });
    expect(() => validateAgentEvidenceContentPurge(before, after)).toThrow();
  });
  it('rejects content rewrites, resurrection and purge timestamp changes', () => {
    const rewritten = Object.assign(row(), {
      projectionText: agentEvidenceFromContract(contract('ERROR'), createdAt)
        .projectionText,
    });
    expect(() => validateAgentEvidenceContentPurge(row(), rewritten)).toThrow(
      'EVIDENCE_PURGE_STATE_INVALID',
    );
    expect(() => validateAgentEvidenceContentPurge(row(), row())).toThrow(
      'EVIDENCE_PURGE_STATE_INVALID',
    );
    expect(() => validateAgentEvidenceContentPurge(purged(), row())).toThrow(
      'EVIDENCE_PURGE_STATE_INVALID',
    );
    const before = purged();
    const after = Object.assign(new AgentEvidence(), before, {
      purgedAt: new Date(before.purgedAt.getTime() + 1),
    });
    expect(() => validateAgentEvidenceContentPurge(before, after)).toThrow(
      'EVIDENCE_PURGE_MARKER_CHANGED',
    );
  });
  it('rejects missing loaded projection rather than treating it as purged', () => {
    expect(() =>
      agentEvidenceToContent(
        Object.assign(row(), { projectionText: undefined }),
      ),
    ).toThrow('EVIDENCE_CONTENT_NOT_LOADED');
    expect(() =>
      agentEvidenceToContent(
        Object.assign(purged(), { projectionText: undefined }),
      ),
    ).toThrow('EVIDENCE_CONTENT_NOT_LOADED');
  });
  it('rejects inconsistent purge markers and early content purge', () => {
    expect(() =>
      agentEvidenceToContent(Object.assign(row(), { projectionText: null })),
    ).toThrow('EVIDENCE_PURGE_STATE_INVALID');
    expect(() =>
      agentEvidenceToContent(
        Object.assign(row(), { purgedAt: new Date(createdAt) }),
      ),
    ).toThrow('EVIDENCE_PURGE_STATE_INVALID');
    expect(() =>
      agentEvidenceToContent(
        Object.assign(purged(), { purgedAt: new Date(createdAt) }),
      ),
    ).toThrow('EVIDENCE_PURGE_TOO_EARLY');
  });
  it.each(['sourceUpdatedAt', 'observedAt', 'createdAt'] as const)(
    'rejects sub-millisecond %s',
    (key) => {
      expect(() =>
        agentEvidenceFromContract(
          { ...contract(), [key]: '2026-10-10T00:00:00.0001Z' },
          key === 'createdAt' ? '2026-10-10T00:00:00.0001Z' : createdAt,
        ),
      ).toThrow();
    },
  );
  it.each(['durationMs', 'leaseToken'] as const)(
    'rejects numeric, padded and overflowing persisted %s',
    (key) => {
      for (const value of [1, '01', '-1', '9223372036854775808'])
        expect(() =>
          agentEvidenceToContent(Object.assign(row(), { [key]: value })),
        ).toThrow();
    },
  );
  it('validates metadata even after purge', () => {
    expect(() =>
      agentEvidenceToContent(
        Object.assign(purged(), { inputFingerprint: 'invalid' }),
      ),
    ).toThrow();
    expect(() =>
      agentEvidenceToContent(
        Object.assign(purged(), { toolName: 'execute_assignment' }),
      ),
    ).toThrow();
    expect(() =>
      agentEvidenceToContent(Object.assign(purged(), { redactionVersion: 2 })),
    ).toThrow();
  });
  it('rejects malformed, noncanonical and oversized stored envelopes', () => {
    expect(() =>
      agentEvidenceToContent(Object.assign(row(), { projectionText: '{' })),
    ).toThrow();
    expect(() =>
      agentEvidenceToContent(
        Object.assign(row(), {
          projectionText: JSON.stringify(projection(), null, 2),
        }),
      ),
    ).toThrow('EVIDENCE_PROJECTION_NOT_CANONICAL');
    expect(() =>
      agentEvidenceToContent(
        Object.assign(row(), { projectionText: ' '.repeat(8193) }),
      ),
    ).toThrow('EVIDENCE_PROJECTION_TOO_LARGE');
  });
  it('rejects tool/call mismatch and unknown raw-response fields', () => {
    expect(() =>
      agentEvidenceFromContract(
        { ...contract(), toolCallId: otherId },
        createdAt,
      ),
    ).toThrow();
    expect(() =>
      agentEvidenceFromContract(
        { ...contract(), toolName: 'get_order_context' },
        createdAt,
      ),
    ).toThrow();
    expect(() =>
      agentEvidenceFromContract(
        { ...contract(), rawHttpResponse: {} },
        createdAt,
      ),
    ).toThrow();
    expect(() =>
      agentEvidenceFromContract(
        { ...contract(), projection: { ...projection(), rawGps: {} } },
        createdAt,
      ),
    ).toThrow();
  });
  it('rejects OK hiding unknown mandatory facts', () => {
    const partial = projection('PARTIAL');
    expect(() =>
      agentEvidenceFromContract(
        { ...contract(), projection: { ...partial, status: 'OK' } },
        createdAt,
      ),
    ).toThrow();
  });
  it('rejects wrong retention dates and invalid hydrated timestamps', () => {
    expect(() =>
      agentEvidenceToContent(
        Object.assign(row(), { contentExpiresAt: new Date(createdAt) }),
      ),
    ).toThrow('EVIDENCE_RETENTION_INVALID');
    expect(() =>
      agentEvidenceToContent(
        Object.assign(row(), { historyExpiresAt: new Date(createdAt) }),
      ),
    ).toThrow('EVIDENCE_RETENTION_INVALID');
    expect(() =>
      agentEvidenceToContent(
        Object.assign(row(), { observedAt: new Date('invalid') }),
      ),
    ).toThrow('EVIDENCE_TIMESTAMP_INVALID');
  });
});
