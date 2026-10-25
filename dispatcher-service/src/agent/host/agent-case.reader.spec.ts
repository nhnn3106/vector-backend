/* eslint-disable @typescript-eslint/require-await -- Offline scoped repository fixtures. */
import type { DataSource } from 'typeorm';
import type { AgentRunRepository } from '../persistence/agent-run.repository';
import type { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import { AgentCaseReader } from './agent-case.reader';
import { agentDecisionFromContract } from '../persistence/agent-decision.mapper';
const id = '00000000-0000-4000-8000-000000000001';

describe('trusted approval Decision storage read', () => {
  function approvalFixture() {
    const row = agentDecisionFromContract(
      {
        schemaVersion: 1,
        caseRef: 'case_test',
        kind: 'ADVISORY',
        reasoningMode: 'DETERMINISTIC',
        executionAuthority: false,
        persistent: false,
        requiresHumanApproval: true,
        liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
        preparedAt: '2026-10-18T00:00:00.000Z',
        evidenceRefs: [],
        missingFields: [],
        unknownMandatoryConstraints: [],
        actionable: false,
        reason: 'OUT_OF_SCOPE',
      },
      {
        id,
        caseId: id,
        runId: id,
        caseRef: 'case_test',
        createdAt: '2026-10-18T00:00:00.000Z',
      },
    );
    const record = {
      caseKind: 'REDISPATCH_EXHAUSTED',
      state: 'OPEN',
      sourceManifestId: id,
      runs: [{ runId: id, status: 'SUCCEEDED', outcome: 'ADVISORY' }],
    };
    const builder: any = {
      addSelect: () => builder,
      where: () => builder,
      getOne: jest.fn(async () => row),
    };
    const reader = new AgentCaseReader(
      { getRepository: () => ({ createQueryBuilder: () => builder }) } as any,
      { readCase: async () => record } as any,
      {} as any,
    );
    return { row, record, builder, reader };
  }
  it('verifies the canonical persisted fingerprint and current run linkage', async () => {
    const f = approvalFixture();
    const result = await f.reader.approval(id);
    expect(result).toMatchObject({
      current: true,
      decisionFingerprint: f.row.payloadFingerprint,
      decision: { decisionId: id, caseId: id, executionAuthority: false },
    });
  });
  it('rejects payload tampering instead of exposing a trusted snapshot', async () => {
    const f = approvalFixture();
    f.row.snapshotText += ' ';
    await expect(f.reader.approval(id)).rejects.toThrow(
      'DECISION_PAYLOAD_INTEGRITY',
    );
  });
  it('marks replaced/running Decisions stale and returns null for unknown IDs', async () => {
    const f = approvalFixture();
    f.record.runs[0].status = 'RUNNING';
    expect((await f.reader.approval(id))?.current).toBe(false);
    f.builder.getOne.mockResolvedValue(null);
    expect(await f.reader.approval(id)).toBeNull();
  });
});
const fixture = () => {
  const record = {
    caseId: id,
    caseKind: 'REDISPATCH_EXHAUSTED',
    sourceManifestId: id,
    state: 'OPEN',
    runs: [
      {
        runId: id,
        status: 'SUCCEEDED',
        outcome: 'ADVISORY',
        createdAt: '2026-10-13T00:00:01.000Z',
        finishedAt: '2026-10-13T00:00:01.000Z',
        leaseOwner: 'private',
        configSnapshot: 'private',
      },
    ],
  };
  const snapshot = {
    kind: 'ADVISORY',
    caseRef: 'case_test',
    persistent: false,
    executionAuthority: false,
    actionable: false,
  };
  const readCase = jest.fn(async () => record),
    readByRun = jest.fn(async () => ({
      decisionId: id,
      durable: true,
      storedAt: '2026-10-13T00:00:01.000Z',
      snapshot,
    })),
    find = jest.fn(async () => [{ id }]);
  const source = { getRepository: () => ({ find }) };
  const reader = new AgentCaseReader(
    source as unknown as DataSource,
    { readCase } as unknown as AgentRunRepository,
    { readByRun } as unknown as AgentDecisionRepository,
  );
  return { record, snapshot, readCase, readByRun, find, reader };
};
describe('scoped Agent operator projection offline', () => {
  it('retrieves a case/run-scoped durable snapshot without lease or config fields', async () => {
    const f = fixture();
    const result = await f.reader.read(id);
    expect(f.readByRun).toHaveBeenCalledWith(id, id);
    expect(result?.decision?.snapshot).toBe(f.snapshot);
    expect(result?.decision?.decisionId).toBe(id);
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it('does not expose a decision when separate reads observe a pending run', async () => {
    const f = fixture();
    f.record.runs[0].status = 'RUNNING';
    expect((await f.reader.read(id))?.decision).toBeNull();
  });
  it('limits listing to RETRY_EXHAUSTED and refuses a synthetic case', async () => {
    const f = fixture();
    await f.reader.recent(2);
    expect(f.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { caseKind: 'REDISPATCH_EXHAUSTED' },
        take: 2,
      }),
    );
    f.record.caseKind = 'SYNTHETIC';
    expect(await f.reader.read(id)).toBeNull();
    await expect(f.reader.recent(11)).rejects.toThrow(
      'AGENT_READ_LIMIT_INVALID',
    );
  });
});
describe('cascading rejection case reads (spec T14)', () => {
  const warningId = '11111111-1111-4111-8111-111111111111';
  const cascading = () => {
    const record = {
      caseId: id,
      caseKind: 'CASCADING_REJECTION',
      sourceManifestId: id,
      sourceWarningId: warningId,
      state: 'OPEN',
      runs: [
        {
          runId: id,
          status: 'SUCCEEDED',
          outcome: 'ADVISORY',
          createdAt: '2026-10-25T00:00:01.000Z',
          finishedAt: '2026-10-25T00:00:02.000Z',
        },
      ],
    };
    const snapshot = { kind: 'ADVISORY', reason: 'CASCADING_REJECTION_REVIEW' };
    const findOne = jest.fn(async () => ({ id }));
    const reader = new AgentCaseReader(
      { getRepository: () => ({ findOne }) } as unknown as DataSource,
      {
        readCase: jest.fn(async () => record),
      } as unknown as AgentRunRepository,
      {
        readByRun: jest.fn(async () => ({
          decisionId: id,
          durable: true,
          storedAt: '2026-10-25T00:00:02.000Z',
          snapshot,
        })),
      } as unknown as AgentDecisionRepository,
    );
    return { reader, findOne, record, snapshot };
  };
  it('reads a cascading case by episode key with its discriminator', async () => {
    const f = cascading();
    const result = await f.reader.byEpisode(`cascading-rejection:${warningId}`);
    expect(f.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          episodeKey: `cascading-rejection:${warningId}`,
          caseKind: 'CASCADING_REJECTION',
        },
      }),
    );
    expect(result).toMatchObject({
      caseKind: 'CASCADING_REJECTION',
      sourceWarningId: warningId,
      decision: { snapshot: f.snapshot },
    });
  });
  it.each([
    `redispatch-exhausted:${warningId}`,
    `cascading-rejection:AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA`,
    'cascading-rejection:not-a-uuid',
  ])('rejects episode key %s before storage access', async (key) => {
    const f = cascading();
    await expect(f.reader.byEpisode(key)).rejects.toThrow(
      'AGENT_EPISODE_KEY_INVALID',
    );
    expect(f.findOne).not.toHaveBeenCalled();
  });
  it('keeps exhausted views untagged and approval exhausted-only', async () => {
    const exhausted = fixture();
    const view = await exhausted.reader.read(id);
    expect(view).not.toHaveProperty('caseKind');
    expect(view).not.toHaveProperty('sourceWarningId');
    const f = cascading();
    expect(await f.reader.read(id)).toMatchObject({
      caseKind: 'CASCADING_REJECTION',
    });
  });
});
