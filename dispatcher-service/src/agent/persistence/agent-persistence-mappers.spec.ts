import { parseAgentConfig } from '../agent-config';
import type { AgentRunSnapshot } from '../contracts/agent.schemas';
import {
  agentRunFromSnapshot,
  agentRunToSnapshot,
} from './agent-persistence-mappers';

const created = '2026-10-10T00:00:00.000Z';
const start = '2026-10-10T00:00:01.000Z';
const deadline = '2026-10-10T00:01:31.000Z';
const finish = '2026-10-10T00:00:05.000Z';
const token = '9223372036854775807';
function queued(): AgentRunSnapshot {
  return {
    schemaVersion: 1,
    policyVersion: 'v1',
    runId: '11111111-1111-4111-8111-111111111111',
    caseId: '22222222-2222-4222-8222-222222222222',
    generation: 0,
    trigger: 'PROACTIVE',
    status: 'QUEUED',
    phase: null,
    outcome: 'NONE',
    reasoningMode: 'DETERMINISTIC',
    infrastructureAttempts: 0,
    modelHttpAttempts: 0,
    toolExecutions: 0,
    leaseVersion: '0',
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    createdAt: created,
    executionStartedAt: null,
    runDeadlineAt: null,
    nextAttemptAt: null,
    finishedAt: null,
    errorCode: null,
  };
}
function running(): AgentRunSnapshot {
  return {
    ...queued(),
    status: 'RUNNING',
    phase: 'VALIDATING',
    infrastructureAttempts: 1,
    leaseVersion: token,
    leaseToken: token,
    leaseOwner: '33333333-3333-4333-8333-333333333333',
    executionStartedAt: start,
    runDeadlineAt: deadline,
    heartbeatAt: start,
    leaseExpiresAt: '2026-10-10T00:02:01.000Z',
  };
}
function inactive(status: AgentRunSnapshot['status']): AgentRunSnapshot {
  return {
    ...running(),
    status,
    phase: null,
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    finishedAt: status === 'TIMED_OUT' ? deadline : finish,
  };
}
function map(snapshot: unknown, workerFenceVersion: string | null = null) {
  return agentRunFromSnapshot(snapshot, {
    configSnapshot: parseAgentConfig({}),
    workerFenceVersion,
    updatedAt: finish,
  });
}
describe('AgentRun pure persistence mapper', () => {
  it('round-trips queued run without extras leaking into strict C1 snapshot', () => {
    const row = map(queued());
    expect(agentRunToSnapshot(row)).toEqual(queued());
    expect(row).not.toHaveProperty('runId');
    expect(row.generation).toBe('0');
    expect(row.historyExpiresAt).toBeNull();
  });
  it('preserves max bigint fences as decimal strings', () => {
    const row = map(running(), token);
    expect(agentRunToSnapshot(row)).toEqual(running());
    expect(row.leaseVersion).toBe(token);
    expect(row.workerFenceVersion).toBe(token);
    expect(() => JSON.stringify(row)).not.toThrow();
  });
  it('supports maximum safe generation without rounding', () => {
    const row = map({ ...queued(), generation: Number.MAX_SAFE_INTEGER });
    expect(row.generation).toBe('9007199254740991');
    expect(agentRunToSnapshot(row).generation).toBe(Number.MAX_SAFE_INTEGER);
  });
  it.each(['9007199254740992', '-1', '01', '1.5', '1e3'])(
    'rejects invalid persisted generation %s',
    (generation) => {
      expect(() =>
        agentRunToSnapshot(Object.assign(map(queued()), { generation })),
      ).toThrow('PERSISTENCE_GENERATION_INVALID');
    },
  );
  it.each(['SUCCEEDED', 'SKIPPED', 'FAILED', 'TIMED_OUT'] as const)(
    'round-trips terminal %s with 90-day history',
    (status) => {
      const snapshot = inactive(status);
      const row = map(snapshot, token);
      expect(agentRunToSnapshot(row)).toEqual(snapshot);
      expect(row.historyExpiresAt!.getTime() - row.finishedAt!.getTime()).toBe(
        7776000000,
      );
    },
  );
  it('supports pre-execution skipped and failed runs', () => {
    for (const status of ['SKIPPED', 'FAILED'] as const)
      expect(
        agentRunToSnapshot(map({ ...queued(), status, finishedAt: finish })),
      ).toEqual({ ...queued(), status, finishedAt: finish });
  });
  it('preserves original deadline and counters in retry-wait mapping', () => {
    const snapshot = {
      ...inactive('RETRY_WAIT'),
      finishedAt: null,
      nextAttemptAt: finish,
      errorCode: 'INFRA_FAILURE',
      modelHttpAttempts: 2,
      toolExecutions: 3,
    };
    expect(agentRunToSnapshot(map(snapshot, token))).toEqual(snapshot);
  });
  it.each([
    { leaseToken: null },
    { leaseOwner: null },
    { leaseExpiresAt: null },
    { heartbeatAt: null },
    { phase: null },
    { nextAttemptAt: finish },
    { leaseVersion: '1' },
    { heartbeatAt: deadline },
    { heartbeatAt: created },
    { leaseExpiresAt: start },
    { leaseExpiresAt: '2026-10-10T00:02:01.001Z' },
    { executionStartedAt: null },
    { runDeadlineAt: null },
    { runDeadlineAt: start },
    { runDeadlineAt: '2026-10-10T00:01:31.001Z' },
    { infrastructureAttempts: 4 },
    { modelHttpAttempts: 5 },
    { toolExecutions: 9 },
    { infrastructureAttempts: 0 },
    { modelHttpAttempts: -1 },
    { toolExecutions: -1 },
    { finishedAt: finish },
    { outcome: 'PROPOSAL' },
    { errorCode: 'invalid-code' },
    { status: 'INVALID' },
    { phase: 'INVALID' },
    { leaseVersion: 1 },
    { leaseToken: '9223372036854775808' },
  ])('rejects invalid C1 running state %j', (patch) => {
    expect(() => map({ ...running(), ...patch }, token)).toThrow();
  });
  it('rejects retry at deadline and exhausted infrastructure attempts', () => {
    const snapshot = {
      ...inactive('RETRY_WAIT'),
      finishedAt: null,
      nextAttemptAt: deadline,
      errorCode: 'INFRA_FAILURE',
    };
    expect(() => map(snapshot, token)).toThrow();
    expect(() =>
      map(
        { ...snapshot, nextAttemptAt: finish, infrastructureAttempts: 3 },
        token,
      ),
    ).toThrow();
  });
  it('rejects queued execution state and terminal timestamps before creation', () => {
    for (const patch of [
      { phase: 'VALIDATING' },
      { modelHttpAttempts: 1 },
      { leaseVersion: '1' },
      { executionStartedAt: start },
    ])
      expect(() => map({ ...queued(), ...patch })).toThrow();
    expect(() =>
      map({
        ...queued(),
        status: 'FAILED',
        finishedAt: '2026-10-09T23:59:59.000Z',
      }),
    ).toThrow();
  });
  it('does not expose configuration or grant execution-context authority', () => {
    const snapshot = agentRunToSnapshot(map(running(), token));
    expect(snapshot).not.toHaveProperty('configSnapshot');
    expect(snapshot).not.toHaveProperty('workerFenceVersion');
    expect(snapshot).not.toHaveProperty('agentCase');
  });
  it('rejects invalid update timestamps and missing explicitly loaded configuration', () => {
    expect(() =>
      agentRunFromSnapshot(queued(), {
        configSnapshot: parseAgentConfig({}),
        workerFenceVersion: null,
        updatedAt: '2026-10-10T00:00:00+00:00',
      }),
    ).toThrow();
    expect(() =>
      agentRunFromSnapshot(queued(), {
        configSnapshot: parseAgentConfig({}),
        workerFenceVersion: null,
        updatedAt: '2026-10-09T00:00:00Z',
      }),
    ).toThrow('PERSISTENCE_UPDATED_AT');
    expect(() =>
      agentRunToSnapshot(
        Object.assign(map(queued()), { configSnapshot: undefined }),
      ),
    ).toThrow();
  });
  it('enforces configured run and lease bounds without changing hard caps', () => {
    for (const configSnapshot of [
      parseAgentConfig({ AGENT_RUN_TIMEOUT_MS: '80000' }),
      parseAgentConfig({ AGENT_LEASE_MS: '100000' }),
    ])
      expect(() =>
        agentRunFromSnapshot(running(), {
          configSnapshot,
          workerFenceVersion: token,
          updatedAt: finish,
        }),
      ).toThrow('PERSISTENCE_CONFIG_BOUNDS');
  });
  it('rejects success at deadline, timeout before deadline and terminal ownership', () => {
    expect(() =>
      map({ ...inactive('SUCCEEDED'), finishedAt: deadline }, token),
    ).toThrow();
    expect(() =>
      map({ ...inactive('TIMED_OUT'), finishedAt: finish }, token),
    ).toThrow();
    expect(() =>
      map({ ...running(), status: 'FAILED', finishedAt: finish }, token),
    ).toThrow();
  });
  it('requires worker fence for running and forbids it for queued', () => {
    expect(() => map(running())).toThrow('PERSISTENCE_WORKER_FENCE');
    expect(() => map(queued(), '1')).toThrow('PERSISTENCE_WORKER_FENCE');
    expect(() => map(running(), '01')).toThrow();
  });
  it('rejects non-millisecond input instead of truncating precision', () => {
    expect(() =>
      map({ ...queued(), createdAt: '2026-10-10T00:00:00.0001Z' }),
    ).toThrow('PERSISTENCE_TIMESTAMP_PRECISION');
    expect(
      agentRunToSnapshot(
        map({ ...queued(), createdAt: '2026-10-10T00:00:00Z' }),
      ).createdAt,
    ).toBe(created);
  });
  it('rejects invalid hydrated dates and incorrect history expiry', () => {
    expect(() =>
      agentRunToSnapshot(
        Object.assign(map(queued()), { createdAt: new Date('invalid') }),
      ),
    ).toThrow('PERSISTENCE_TIMESTAMP_INVALID');
    expect(() =>
      agentRunToSnapshot(
        Object.assign(map(inactive('FAILED'), token), {
          historyExpiresAt: new Date(finish),
        }),
      ),
    ).toThrow('PERSISTENCE_HISTORY_EXPIRY');
    expect(() =>
      agentRunToSnapshot(
        Object.assign(map(queued()), { historyExpiresAt: new Date(finish) }),
      ),
    ).toThrow('PERSISTENCE_HISTORY_EXPIRY');
  });
  it('rejects unknown config fields, mismatched fingerprint and lower configured caps', () => {
    const row = map(running(), token);
    expect(() =>
      agentRunFromSnapshot(queued(), {
        configSnapshot: { ...parseAgentConfig({}), secret: 'fake' },
        workerFenceVersion: null,
        updatedAt: finish,
      }),
    ).toThrow();
    expect(() =>
      agentRunToSnapshot(
        Object.assign(row, { configFingerprint: 'a'.repeat(64) }),
      ),
    ).toThrow('PERSISTENCE_CONFIG_FINGERPRINT');
    expect(() =>
      agentRunFromSnapshot(
        { ...running(), modelHttpAttempts: 2 },
        {
          configSnapshot: parseAgentConfig({ AGENT_MAX_MODEL_ATTEMPTS: '1' }),
          workerFenceVersion: token,
          updatedAt: finish,
        },
      ),
    ).toThrow('PERSISTENCE_CONFIG_BOUNDS');
  });
});
