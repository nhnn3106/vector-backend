/* eslint-disable @typescript-eslint/require-await -- Offline scoped repository fixtures. */
import type { DataSource } from 'typeorm';
import type { AgentRunRepository } from '../persistence/agent-run.repository';
import type { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import { AgentCaseReader } from './agent-case.reader';
const id = '00000000-0000-4000-8000-000000000001';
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
