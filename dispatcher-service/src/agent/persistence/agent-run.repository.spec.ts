/* eslint-disable @typescript-eslint/require-await -- Async database doubles never connect. */
import { DataSource } from 'typeorm';
import { parseAgentConfig } from '../agent-config';
import { AgentCase } from '../entities/agent-case.entity';
import { AgentRun } from '../entities/agent-run.entity';
import { AgentAuditLog } from '../entities/agent-audit-log.entity';
import { AgentAdmissionReceipt } from '../entities/agent-admission-receipt.entity';
import { AgentRunRepository } from './agent-run.repository';
import { agentRunToSnapshot } from './agent-persistence-mappers';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = new Date('2026-10-13T00:00:01.000Z');
const event = {
  eventId: id(1),
  eventVersion: 1,
  eventType: 'dispatch.redispatch_exhausted.v1',
  aggregateType: 'Manifest',
  manifestId: id(2),
  parentOrderIds: [id(3)],
  offerAttempt: 4,
  maxRedispatchAttempts: 3,
  finalCloseReason: 'DRIVER_REJECTED',
  occurredAt: now.toISOString(),
  correlationId: id(4),
  causationId: null,
};
const flags = {
  type: 'postgres',
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
};
function fixture() {
  const agentCase = Object.assign(new AgentCase(), {
    id: id(6),
    caseKind: 'REDISPATCH_EXHAUSTED',
    sourceManifestId: id(2),
    episodeKey: `redispatch-exhausted:${id(2)}`,
    state: 'OPEN',
    nextGeneration: '0',
    createdAt: now,
    updatedAt: now,
  });
  let stored: AgentRun | null = null;
  const locks: string[] = [];
  const chain = (get: () => unknown) => {
    const qb: { [key: string]: jest.Mock } = {};
    for (const method of ['where', 'addSelect', 'orderBy'])
      qb[method] = jest.fn(() => qb);
    qb.setLock = jest.fn((mode: string) => {
      locks.push(mode);
      return qb;
    });
    qb.getOne = jest.fn(async () => get());
    qb.getOneOrFail = jest.fn(async () => get());
    return qb;
  };
  const runInsert = jest.fn(async (row: AgentRun) => {
      stored = row;
    }),
    receiptInsert = jest.fn(async () => undefined),
    auditSave = jest.fn(async () => undefined);
  const manager = {
    getRepository: (entity: unknown) => {
      if (entity === AgentCase)
        return { createQueryBuilder: () => chain(() => agentCase) };
      if (entity === AgentRun)
        return {
          createQueryBuilder: () => chain(() => stored),
          insert: runInsert,
        };
      if (entity === AgentAdmissionReceipt) return { insert: receiptInsert };
      if (entity === AgentAuditLog) return { save: auditSave };
      throw new Error('Unexpected entity');
    },
    query: jest.fn(async (sql: string) => {
      if (sql.startsWith('SELECT clock')) return [{ now }];
      if (sql.startsWith('INSERT INTO public.agent_cases'))
        return [{ id: agentCase.id }];
      if (sql.startsWith('UPDATE public.agent_cases')) {
        agentCase.nextGeneration = '1';
        return [];
      }
      throw new Error('Unexpected query');
    }),
  };
  const source = {
    options: flags,
    transaction: jest.fn((operation: (m: typeof manager) => Promise<unknown>) =>
      operation(manager),
    ),
  };
  return {
    source,
    manager,
    agentCase,
    locks,
    runInsert,
    receiptInsert,
    auditSave,
    repository: new AgentRunRepository(
      source as unknown as DataSource,
      parseAgentConfig({ AGENT_ENABLED: 'true' }),
    ),
  };
}
describe('minimum run admission offline', () => {
  it('creates the queued run, receipt and audit in one transaction under case lock', async () => {
    const f = fixture(),
      result = await f.repository.admit(event);
    expect(result.replayed).toBe(false);
    expect(result.run).toMatchObject({
      status: 'QUEUED',
      trigger: 'PROACTIVE',
      reasoningMode: 'DETERMINISTIC',
      generation: 0,
      leaseVersion: '0',
    });
    expect(f.source.transaction).toHaveBeenCalledTimes(1);
    expect(f.locks).toContain('pessimistic_write');
    expect(f.receiptInsert).toHaveBeenCalledTimes(1);
    expect(f.auditSave).toHaveBeenCalledTimes(2);
    const row = f.runInsert.mock.calls[0][0];
    expect(agentRunToSnapshot(row)).toEqual(result.run);
    expect(f.agentCase.nextGeneration).toBe('1');
  });
  it('replays duplicate event IDs and duplicate episode events without another run', async () => {
    const f = fixture(),
      first = await f.repository.admit(event),
      second = await f.repository.admit(event),
      third = await f.repository.admit({ ...event, eventId: id(9) });
    expect(second).toMatchObject({
      replayed: true,
      run: { runId: first.run.runId },
    });
    expect(third).toMatchObject({
      replayed: true,
      run: { runId: first.run.runId },
    });
    expect(f.runInsert).toHaveBeenCalledTimes(1);
    expect(f.receiptInsert).toHaveBeenCalledTimes(1);
  });
  it('never recreates a retained episode after its run disappears', async () => {
    const f = fixture();
    f.agentCase.nextGeneration = '1';
    await expect(f.repository.admit(event)).rejects.toThrow(
      'EPISODE_ALREADY_ADMITTED',
    );
    expect(f.runInsert).not.toHaveBeenCalled();
  });
  it('rejects a closed case and an unexhausted event', async () => {
    const f = fixture();
    f.agentCase.state = 'TOMBSTONED';
    await expect(f.repository.admit(event)).rejects.toThrow('CASE_CLOSED');
    await expect(
      f.repository.admit({ ...event, offerAttempt: 1 }),
    ).rejects.toThrow();
    expect(f.runInsert).not.toHaveBeenCalled();
  });
  it('rejects disabled Agent before opening a transaction', async () => {
    const f = fixture(),
      repo = new AgentRunRepository(
        f.source as unknown as DataSource,
        parseAgentConfig({}),
      );
    await expect(repo.admit(event)).rejects.toThrow('AGENT_DISABLED');
    await expect(repo.claimNext(id(7))).resolves.toBeNull();
    expect(f.source.transaction).not.toHaveBeenCalled();
  });
});
