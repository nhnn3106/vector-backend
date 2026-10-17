import { DataSource } from 'typeorm';
import { AgentRunRepository } from './agent-run.repository';
import { parseAgentConfig } from '../agent-config';
import { AgentRun } from '../entities/agent-run.entity';
import {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
} from '../entities/agent-budget.entity';
import { AgentAuditLog } from '../entities/agent-audit-log.entity';
import { agentBudgetDayFromConfig } from './agent-budget.mapper';
import { createAgentExecutionContext } from '../contracts/agent-context';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const model = 'nvidia/nemotron-3-super-120b-a12b:free';
function fixture() {
  const config = parseAgentConfig({
    AGENT_ENABLED: 'true',
    AGENT_LLM_ENABLED: 'true',
    AGENT_LLM_LIVE_APPROVED: 'true',
  });
  let now = new Date('2026-10-14T00:00:01.000Z');
  const snapshot = {
    schemaVersion: 1 as const,
    policyVersion: 'test.v1',
    runId: id(1),
    caseId: id(2),
    generation: 0,
    trigger: 'PROACTIVE' as const,
    status: 'RUNNING' as const,
    phase: 'INVESTIGATING' as const,
    outcome: 'NONE' as const,
    reasoningMode: 'DETERMINISTIC' as const,
    infrastructureAttempts: 1,
    modelHttpAttempts: 0,
    toolExecutions: 0,
    leaseVersion: '1',
    leaseOwner: id(3),
    leaseToken: '1',
    leaseExpiresAt: '2026-10-14T00:02:00.000Z',
    heartbeatAt: now.toISOString(),
    createdAt: now.toISOString(),
    executionStartedAt: now.toISOString(),
    runDeadlineAt: '2026-10-14T00:01:30.000Z',
    nextAttemptAt: null,
    finishedAt: null,
    errorCode: null,
  };
  const context = createAgentExecutionContext(
    {
      run: snapshot,
      references: {
        caseRef: 'case_test',
        orderRefs: [],
        candidateRefs: [],
        optionRefs: [],
        feasibleOptionRefs: [],
        evidenceRefs: [],
      },
    },
    now.toISOString(),
  );
  const run = Object.assign(new AgentRun(), {
    id: snapshot.runId,
    caseId: snapshot.caseId,
    status: 'RUNNING',
    leaseOwner: snapshot.leaseOwner,
    leaseToken: '1',
    leaseVersion: '1',
    workerFenceVersion: '1',
    leaseExpiresAt: new Date(snapshot.leaseExpiresAt),
    runDeadlineAt: new Date(snapshot.runDeadlineAt),
    configSnapshot: config,
    modelHttpAttempts: 0,
    trigger: 'PROACTIVE',
  });
  const day = agentBudgetDayFromConfig('2026-10-14', now.toISOString(), config);
  const slot: any = {
    active_run_id: run.id,
    lease_owner: run.leaseOwner,
    fence_version: '1',
    lease_expires_at: run.leaseExpiresAt,
    attempts_per_minute: 10,
    next_model_admission_at: null,
  };
  const stored: AgentModelAttempt[] = [],
    reservations: AgentBudgetReservation[] = [],
    audits: AgentAuditLog[] = [],
    locks: string[] = [];
  const chain = (value: () => unknown) => {
    const qb: any = {};
    for (const method of ['addSelect', 'where', 'insert', 'values', 'orIgnore'])
      qb[method] = jest.fn(() => qb);
    qb.setLock = jest.fn((lock: string) => {
      locks.push(lock);
      return qb;
    });
    qb.getOneOrFail = jest.fn(async () => value());
    qb.execute = jest.fn(async () => ({}));
    return qb;
  };
  const manager = {
    getRepository: (entity: unknown): any => {
      if (entity === AgentRun)
        return {
          createQueryBuilder: () => chain(() => run),
          findOneByOrFail: async () => run,
        };
      if (entity === AgentBudgetDay)
        return {
          createQueryBuilder: () => chain(() => day),
          save: async () => undefined,
        };
      if (entity === AgentBudgetReservation)
        return {
          insert: async (r: AgentBudgetReservation) => {
            reservations.push(r);
          },
        };
      if (entity === AgentModelAttempt)
        return {
          findOneBy: async (where: any) =>
            stored.find((a) => a.status === where.status) ?? null,
          findOne: async () => stored.at(-1) ?? null,
          createQueryBuilder: () => chain(() => stored.at(-1)),
          insert: async (a: AgentModelAttempt) => {
            stored.push(a);
          },
          save: async (a: AgentModelAttempt) => {
            stored[stored.length - 1] = a;
          },
        };
      if (entity === AgentAuditLog)
        return {
          save: async (a: AgentAuditLog) => {
            audits.push(a);
          },
        };
      throw new Error('Unexpected table');
    },
    query: jest.fn(async (sql: string, params?: any[]) => {
      if (sql.startsWith('SELECT clock')) return [{ now }];
      if (sql.startsWith('SELECT *')) return [slot];
      if (sql.startsWith('UPDATE public.agent_runs')) run.modelHttpAttempts++;
      if (sql.includes('SET last_model_admitted_at'))
        slot.next_model_admission_at = params![1];
      return [];
    }),
  };
  const source = {
    options: {
      type: 'postgres',
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
    },
    transaction: async (callback: (m: typeof manager) => Promise<unknown>) =>
      callback(manager),
  };
  const repo = new AgentRunRepository(source as unknown as DataSource, config);
  const projection = {
    schemaVersion: 1,
    caseRef: 'case_test',
    projections: [],
    options: [],
  };
  const admit = () =>
    repo.admitModelAttempt(
      context,
      model,
      'nvidia',
      'a'.repeat(64),
      projection,
    );
  return {
    repo,
    context,
    run,
    day,
    slot,
    stored,
    reservations,
    audits,
    locks,
    manager,
    admit,
    advance: () => {
      now = new Date(now.getTime() + 6000);
    },
  };
}
describe('existing Agent budget/model-attempt storage admission (offline transaction doubles)', () => {
  it('locks and consumes before HTTP, releases unused reserved call and records audit', async () => {
    const f = fixture();
    const result = await f.admit();
    expect(result.attemptNo).toBe(1);
    expect(f.day.proactiveConsumed).toBe(1);
    expect(f.run.modelHttpAttempts).toBe(1);
    expect(f.reservations[0]).toMatchObject({
      grantedCalls: 2,
      consumedCalls: 1,
      releasedCalls: 1,
    });
    expect(f.stored[0].status).toBe('ADMITTED');
    expect(f.locks).toEqual(['pessimistic_write', 'pessimistic_write']);
    expect(f.audits[0].eventCode).toBe('BUDGET_RESERVED');
  });
  it.each(['budget', 'pool', 'fence', 'deadline', 'rate', 'limit', 'disabled'])(
    'denies %s before attempt insertion',
    async (kind) => {
      const f = fixture();
      if (kind === 'budget') {
        f.day.proactiveConsumed = 20;
        f.day.reactiveConsumed = 10;
      }
      if (kind === 'pool') f.day.proactiveConsumed = 19;
      if (kind === 'fence') f.slot.fence_version = '2';
      if (kind === 'deadline') f.run.runDeadlineAt = new Date(0);
      if (kind === 'rate')
        f.slot.next_model_admission_at = new Date('2026-10-14T00:02:00.000Z');
      if (kind === 'limit') f.run.modelHttpAttempts = 4;
      if (kind === 'disabled')
        f.run.configSnapshot = parseAgentConfig({ AGENT_ENABLED: 'true' });
      await expect(f.admit()).rejects.toThrow();
      expect(f.stored).toHaveLength(0);
      expect(f.reservations).toHaveLength(0);
    },
  );
  it('blocks unknown in-flight replay without another consumed call', async () => {
    const f = fixture();
    await f.admit();
    f.advance();
    await expect(f.admit()).rejects.toThrow('OUTCOME_UNKNOWN');
    expect(f.day.proactiveConsumed).toBe(1);
  });
  it('records completion once and blocks a completed request replay', async () => {
    const f = fixture();
    const admitted = await f.admit();
    f.advance();
    const outcome = {
      status: 'COMPLETED' as const,
      code: null,
      httpStatus: 200,
      latencyMs: 5,
    };
    expect(
      (await f.repo.finishModelAttempt(admitted.attemptId, outcome)).replayed,
    ).toBe(false);
    expect(
      (await f.repo.finishModelAttempt(admitted.attemptId, outcome)).replayed,
    ).toBe(true);
    await expect(f.admit()).rejects.toThrow('REPLAY_BLOCKED');
    expect(f.day.proactiveConsumed).toBe(1);
    expect(f.audits.map((a) => a.eventCode)).toEqual([
      'BUDGET_RESERVED',
      'MODEL_ATTEMPT_RECORDED',
    ]);
  });
  it('consumes a timeout and admits at most one bounded retry', async () => {
    const f = fixture();
    const first = await f.admit();
    f.advance();
    await f.repo.finishModelAttempt(first.attemptId, {
      status: 'TIMED_OUT',
      code: 'MODEL_TIMEOUT',
      httpStatus: null,
      latencyMs: null,
    });
    const second = await f.admit();
    expect(second.attemptNo).toBe(2);
    expect(f.day.proactiveConsumed).toBe(2);
    f.advance();
    await f.repo.finishModelAttempt(second.attemptId, {
      status: 'TIMED_OUT',
      code: 'MODEL_TIMEOUT',
      httpStatus: null,
      latencyMs: null,
    });
    await expect(f.admit()).rejects.toThrow('ATTEMPT_LIMIT');
  });
});
