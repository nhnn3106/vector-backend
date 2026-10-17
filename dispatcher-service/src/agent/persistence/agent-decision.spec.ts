import { VERIFIED_VRP_CONSTRAINTS } from '../contracts/vrp-proposal.schemas';
import { AgentModelAttempt } from '../entities/agent-budget.entity';
import { ToolResultSchema } from '../contracts/agent.schemas';
import { DispatchReasoningInputSchema } from '../contracts/dispatch-reasoning.schemas';
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Test doubles implement async repository methods without network calls. */
import { createHash } from 'node:crypto';
import { DataSource, type QueryRunner } from 'typeorm';
import { createAgentExecutionContext } from '../contracts/agent-context';
import { parseAgentConfig } from '../agent-config';
import { AgentDecision } from '../entities/agent-decision.entity';
import { AgentRun } from '../entities/agent-run.entity';
import { AgentCase } from '../entities/agent-case.entity';
import { AgentDecisionStorage1791763200002 } from '../migrations/1791763200002-AgentDecisionStorage';
import {
  agentDecisionFromContract,
  agentDecisionToEnvelope,
} from './agent-decision.mapper';
import { AgentDecisionRepository } from './agent-decision.repository';
import { agentRunFromSnapshot } from './agent-persistence-mappers';

const id = '11111111-1111-4111-8111-111111111111',
  runId = '22222222-2222-4222-8222-222222222222',
  owner = '33333333-3333-4333-8333-333333333333';
const time = '2026-10-13T00:00:01.000Z';
const decision = () => ({
  schemaVersion: 1,
  caseRef: 'case_test',
  reasoningMode: 'DETERMINISTIC',
  executionAuthority: false,
  persistent: false,
  requiresHumanApproval: true,
  liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
  preparedAt: time,
  evidenceRefs: [],
  missingFields: [],
  unknownMandatoryConstraints: [],
  kind: 'ADVISORY',
  actionable: false,
  reason: 'SIMULATION_MISSING',
});
const binding = () => ({
  id,
  runId,
  caseId: id,
  caseRef: 'case_test',
  createdAt: time,
});
const context = () =>
  createAgentExecutionContext(
    {
      run: {
        schemaVersion: 1,
        policyVersion: 'test.v1',
        runId,
        caseId: id,
        generation: 0,
        trigger: 'PROACTIVE',
        status: 'RUNNING',
        phase: 'INVESTIGATING',
        outcome: 'NONE',
        reasoningMode: 'DETERMINISTIC',
        infrastructureAttempts: 1,
        modelHttpAttempts: 0,
        toolExecutions: 0,
        leaseVersion: '1',
        leaseOwner: owner,
        leaseToken: '1',
        leaseExpiresAt: '2026-10-13T00:02:00.000Z',
        heartbeatAt: '2026-10-13T00:00:00.000Z',
        createdAt: '2026-10-13T00:00:00.000Z',
        executionStartedAt: '2026-10-13T00:00:00.000Z',
        runDeadlineAt: '2026-10-13T00:01:30.000Z',
        nextAttemptAt: null,
        finishedAt: null,
        errorCode: null,
      },
      references: {
        caseRef: 'case_test',
        orderRefs: [],
        candidateRefs: [],
        optionRefs: [],
        feasibleOptionRefs: [],
        evidenceRefs: ['evidence_one'],
      },
    },
    time,
  );
const flags = {
  type: 'postgres',
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
};
function fixture(previous: AgentDecision | null = null) {
  const ctx = context();
  const run = agentRunFromSnapshot(ctx.run, {
    configSnapshot: parseAgentConfig({}),
    workerFenceVersion: '1',
    updatedAt: time,
  });
  const chain = (value: unknown) => {
    const qb: { [key: string]: jest.Mock } = {};
    for (const key of ['addSelect', 'where', 'setLock'])
      qb[key] = jest.fn(() => qb);
    qb.getOne = jest.fn(async () => value);
    return qb;
  };
  const insert = jest.fn(async () => undefined),
    save = jest.fn(async () => undefined);
  const manager = {
    getRepository: jest.fn((entity: unknown) =>
      entity === AgentRun
        ? { createQueryBuilder: () => chain(run) }
        : entity === AgentDecision
          ? { createQueryBuilder: () => chain(previous), insert }
          : { insert, save },
    ),
    query: jest.fn(async (sql: string) =>
      sql.startsWith('SELECT *')
        ? [
            {
              active_run_id: runId,
              lease_owner: owner,
              fence_version: '1',
              lease_expires_at: new Date('2026-10-13T00:02:00.000Z'),
            },
          ]
        : sql.startsWith('SELECT clock')
          ? [{ now: new Date(time) }]
          : [],
    ),
  };
  const source = {
    options: flags,
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
  };
  return {
    ctx,
    run,
    manager,
    insert,
    save,
    repo: new AgentDecisionRepository(source as unknown as DataSource),
  };
}
describe('AgentDecision storage contract', () => {
  it('separates durable envelope from offline authority and round trips', () => {
    const row = agentDecisionFromContract(decision(), binding());
    const envelope = agentDecisionToEnvelope(row);
    expect(envelope).toMatchObject({
      durable: true,
      executionAuthority: false,
      snapshot: {
        persistent: false,
        executionAuthority: false,
        actionable: false,
      },
    });
    expect(row.historyExpiresAt.getTime() - row.createdAt.getTime()).toBe(
      90 * 86400000,
    );
  });
  it.each(['persistent', 'executionAuthority'])(
    'rejects changing %s',
    (field) =>
      expect(() =>
        agentDecisionFromContract({ ...decision(), [field]: true }, binding()),
      ).toThrow(),
  );
  it('rejects raw response/credentials and cross-case alias', () => {
    expect(() =>
      agentDecisionFromContract(
        { ...decision(), rawResponse: 'private' },
        binding(),
      ),
    ).toThrow();
    expect(() =>
      agentDecisionFromContract(decision(), {
        ...binding(),
        caseRef: 'case_other',
      }),
    ).toThrow('DECISION_CASE_SCOPE');
  });
  it('rejects future or submillisecond timestamps', () => {
    expect(() =>
      agentDecisionFromContract(
        { ...decision(), preparedAt: '2026-10-13T00:00:02.000Z' },
        binding(),
      ),
    ).toThrow('DECISION_FUTURE');
    expect(() =>
      agentDecisionFromContract(decision(), {
        ...binding(),
        createdAt: '2026-10-13T00:00:01.0001Z',
      }),
    ).toThrow('DECISION_TIMESTAMP_PRECISION');
  });
  it('verifies exact bytes, fingerprints, metadata and retention when reading', () => {
    const row = agentDecisionFromContract(decision(), binding());
    expect(() =>
      agentDecisionToEnvelope({
        ...row,
        snapshotText: undefined,
      } as unknown as AgentDecision),
    ).toThrow('CONTENT_NOT_LOADED');
    expect(() =>
      agentDecisionToEnvelope({ ...row, snapshotText: row.snapshotText + ' ' }),
    ).toThrow('PAYLOAD_INTEGRITY');
    expect(() =>
      agentDecisionToEnvelope({ ...row, historyExpiresAt: new Date(time) }),
    ).toThrow('STORAGE_INTEGRITY');
    expect(() => agentDecisionToEnvelope({ ...row, kind: 'SKIPPED' })).toThrow(
      'STORAGE_INTEGRITY',
    );
  });
  it('counts UTF-8 bytes rather than characters', () => {
    const row = agentDecisionFromContract(decision(), binding()),
      text = '界'.repeat(20000);
    expect(text.length).toBeLessThan(49152);
    expect(() =>
      agentDecisionToEnvelope({
        ...row,
        snapshotText: text,
        payloadFingerprint: createHash('sha256').update(text).digest('hex'),
      }),
    ).toThrow('PAYLOAD_INTEGRITY');
  });
  it('has one decision per run and composite cross-case FK metadata', () => {
    const source = new DataSource({
      type: 'postgres',
      entities: [AgentDecision, AgentRun, AgentCase],
    });
    // Other Agent relations are not needed for these three entities.
    return (source as unknown as { buildMetadatas(): Promise<void> })
      .buildMetadatas()
      .then(() => {
        const meta = source.getMetadata(AgentDecision);
        expect(
          meta.uniques
            .find((u) => u.name === 'uq_agent_decisions_run')
            ?.columns.map((c) => c.databaseName),
        ).toEqual(['run_id']);
        const fk = meta.foreignKeys.find(
          (f) => f.name === 'fk_agent_decisions_case_run',
        )!;
        expect(
          fk.columns
            .map((column, index) => [
              column.databaseName,
              fk.referencedColumns[index].databaseName,
            ])
            .sort(),
        ).toEqual([
          ['case_id', 'case_id'],
          ['run_id', 'id'],
        ]);
      });
  });
});
describe('fenced decision completion', () => {
  it('atomically inserts decision, terminalizes run, releases worker and audits', async () => {
    const f = fixture();
    const result = await f.repo.completeWithDecision(f.ctx, decision());
    expect(result.replayed).toBe(false);
    expect(f.insert).toHaveBeenCalledTimes(1);
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(
      f.manager.query.mock.calls.some(([sql]) =>
        sql.includes('UPDATE public.agent_runs'),
      ),
    ).toBe(true);
    expect(
      f.manager.query.mock.calls.some(([sql]) =>
        sql.includes('UPDATE public.agent_worker_control'),
      ),
    ).toBe(true);
  });
  it('returns exact replay without another write', async () => {
    const row = agentDecisionFromContract(decision(), binding()),
      f = fixture(row);
    f.run.status = 'SUCCEEDED';
    f.run.outcome = 'ADVISORY';
    const result = await f.repo.completeWithDecision(f.ctx, decision());
    expect(result.replayed).toBe(true);
    expect(f.insert).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
  });
  it('rejects a differing replay', async () => {
    const f = fixture(agentDecisionFromContract(decision(), binding()));
    f.run.status = 'SUCCEEDED';
    f.run.outcome = 'ADVISORY';
    await expect(
      f.repo.completeWithDecision(f.ctx, {
        ...decision(),
        reason: 'SOURCE_INCOMPLETE',
      }),
    ).rejects.toThrow('REPLAY_CONFLICT');
    expect(f.insert).not.toHaveBeenCalled();
  });
  it('rejects stale owner and missing evidence before writing', async () => {
    const f = fixture();
    f.run.leaseOwner = id;
    await expect(
      f.repo.completeWithDecision(f.ctx, decision()),
    ).rejects.toThrow();
    expect(f.insert).not.toHaveBeenCalled();
    const g = fixture();
    await expect(
      g.repo.completeWithDecision(g.ctx, {
        ...decision(),
        evidenceRefs: ['evidence_one'],
      }),
    ).rejects.toThrow('EVIDENCE_MISSING');
    expect(g.insert).not.toHaveBeenCalled();
  });
  it('rejects a stale singleton worker fence before insertion', async () => {
    const f = fixture();
    f.manager.query.mockImplementation(async (sql: string) =>
      sql.startsWith('SELECT *')
        ? [
            {
              active_run_id: runId,
              lease_owner: owner,
              fence_version: '2',
              lease_expires_at: new Date('2026-10-13T00:02:00.000Z'),
            },
          ]
        : [{ now: new Date(time) }],
    );
    await expect(
      f.repo.completeWithDecision(f.ctx, decision()),
    ).rejects.toThrow('WORKER_FENCE_LOST');
    expect(f.insert).not.toHaveBeenCalled();
  });
  it('resamples the clock and refuses completion after the deadline', async () => {
    const f = fixture();
    let clocks = 0;
    f.manager.query.mockImplementation(async (sql: string) =>
      sql.startsWith('SELECT *')
        ? [
            {
              active_run_id: runId,
              lease_owner: owner,
              fence_version: '1',
              lease_expires_at: new Date('2026-10-13T00:02:00.000Z'),
            },
          ]
        : sql.startsWith('SELECT clock')
          ? [
              {
                now: new Date(
                  ++clocks === 1 ? time : '2026-10-13T00:01:31.000Z',
                ),
              },
            ]
          : [],
    );
    await expect(
      f.repo.completeWithDecision(f.ctx, decision()),
    ).rejects.toThrow('RUN_DEADLINE_EXCEEDED');
    expect(f.save).not.toHaveBeenCalled();
    expect(
      f.manager.query.mock.calls.some(([sql]) =>
        sql.includes('UPDATE public.agent_runs'),
      ),
    ).toBe(false);
  });
  it('rejects unsafe DataSource flags', () => {
    for (const flag of [
      'synchronize',
      'migrationsRun',
      'dropSchema',
      'installExtensions',
    ])
      expect(
        () =>
          new AgentDecisionRepository({
            options: { ...flags, [flag]: true },
          } as unknown as DataSource),
      ).toThrow('DATASOURCE_UNSAFE');
  });
});
describe('additive decision migration offline', () => {
  const migration = new AgentDecisionStorage1791763200002();
  const runner = () =>
    ({
      connection: { options: { type: 'postgres' } },
      isReleased: false,
      isTransactionActive: true,
      query: jest.fn(async () => [{ safe: true }]),
    }) as unknown as QueryRunner;
  it('requires an active PostgreSQL transaction', async () => {
    const r = runner();
    Object.assign(r, { isTransactionActive: false });
    await expect(migration.up(r)).rejects.toThrow('TRANSACTION_REQUIRED');
    expect(r.query).not.toHaveBeenCalled();
  });
  it('adds only decision storage, composite FK, byte checks and DML guards', async () => {
    const r = runner();
    await migration.up(r);
    const sql = (r.query as jest.Mock).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join('\n');
    expect(sql).toContain('FOREIGN KEY (case_id,run_id)');
    expect(sql).toContain('UNIQUE (run_id)');
    expect(sql).toContain('octet_length(snapshot_text)');
    expect(sql).toContain('BEFORE UPDATE OR DELETE');
    expect(sql).toContain('BEFORE TRUNCATE');
    expect(sql).not.toMatch(/ALTER TABLE|CASCADE/);
  });
  it('refuses nonempty down before any destructive statement', async () => {
    const r = runner();
    (r.query as jest.Mock).mockImplementation(async (sql: string) => [
      {
        safe: !sql.includes(
          'NOT EXISTS (SELECT 1 FROM public.agent_decisions)',
        ),
      },
    ]);
    await expect(migration.down(r)).rejects.toThrow('DOWN_NONEMPTY');
    expect(
      (r.query as jest.Mock).mock.calls.some((call: unknown[]) =>
        String(call[0]).startsWith('DROP'),
      ),
    ).toBe(false);
  });
  it('removes own triggers/table/function with RESTRICT and no CASCADE', async () => {
    const r = runner();
    await migration.down(r);
    const sql = (r.query as jest.Mock).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join('\n');
    expect(sql).toContain('DROP TABLE public.agent_decisions RESTRICT');
    expect(sql).toContain('ACCESS EXCLUSIVE');
    expect(sql).not.toContain('CASCADE');
  });
});

describe('VRP advisory persistence uses the existing fenced decision transaction', () => {
  const simulationContext = () =>
    createAgentExecutionContext(
      {
        run: context().run,
        references: {
          caseRef: 'case_test',
          orderRefs: [],
          candidateRefs: ['candidate_test'],
          optionRefs: [],
          feasibleOptionRefs: [],
          evidenceRefs: ['evidence_one'],
        },
      },
      time,
    );

  const summaryDecision = () => ({
    ...decision(),
    reason: 'VRP_UNAVAILABLE',
    evidenceRefs: ['evidence_one'],
    vrpSimulation: {
      status: 'UNAVAILABLE',
      snapshotAt: time,
      inputFingerprint: 'a'.repeat(64),
      reasonCodes: ['DEPENDENCY_UNAVAILABLE'],
      proposals: [],
    },
  });
  const simulationEvidence = (fingerprint = 'a'.repeat(64)) => {
    const projection = {
      schemaVersion: 1,
      toolCallId: id,
      evidenceRefs: ['evidence_one'],
      status: 'ERROR',
      toolName: 'simulate_dispatch_options',
      error: { code: 'DEPENDENCY_UNAVAILABLE', retryable: true },
    };
    return [
      {
        evidenceRef: 'evidence_one',
        evidence: {
          schemaVersion: 1,
          evidenceId: id,
          runId,
          toolCallId: id,
          toolName: 'simulate_dispatch_options',
          leaseToken: '1',
          observedAt: time,
          sourceUpdatedAt: null,
          inputFingerprint: fingerprint,
          outputFingerprint: createHash('sha256')
            .update(JSON.stringify(projection))
            .digest('hex'),
          redactionVersion: 1,
          durationMs: 0,
          projection,
        },
      },
    ];
  };
  it('stores simulation evidence and advisory in one transaction', async () => {
    const f = fixture();
    const result = await f.repo.completeWithDecision(
      simulationContext(),
      summaryDecision(),
      simulationEvidence(),
    );
    expect(result.replayed).toBe(false);
    expect(f.insert).toHaveBeenCalledTimes(2);
    expect(result.decision.snapshot).toMatchObject({
      vrpSimulation: { status: 'UNAVAILABLE' },
    });
  });
  it('returns identical replay without duplicating evidence or proposal snapshots', async () => {
    const f = fixture(agentDecisionFromContract(summaryDecision(), binding()));
    f.run.status = 'SUCCEEDED';
    f.run.outcome = 'ADVISORY';
    expect(
      (
        await f.repo.completeWithDecision(
          simulationContext(),
          summaryDecision(),
          simulationEvidence(),
        )
      ).replayed,
    ).toBe(true);
    expect(f.insert).not.toHaveBeenCalled();
  });
  it('rejects a mismatched simulation fingerprint before inserting anything', async () => {
    const f = fixture();
    await expect(
      f.repo.completeWithDecision(
        simulationContext(),
        summaryDecision(),
        simulationEvidence('b'.repeat(64)),
      ),
    ).rejects.toThrow('SIMULATION_EVIDENCE_MISMATCH');
    expect(f.insert).not.toHaveBeenCalled();
  });
});

describe('LLM ranking completes through the existing immutable decision snapshot', () => {
  function reasoningFixture() {
    const optionRef = `option_${'a'.repeat(24)}`;
    const checks = VERIFIED_VRP_CONSTRAINTS.map((code) => ({
      code,
      mandatory: true,
      result: 'PASS',
      evidenceRefs: ['evidence_one'],
    }));
    const option = {
      optionRef,
      candidateRef: 'candidate_one',
      kind: 'NEW_MANIFEST',
      feasible: true,
      quality: 'VERIFIED',
      checks,
      metrics: {
        totalDistanceKm: 12,
        estimatedMinutes: 40,
        additionalDistanceKm: null,
        additionalMinutes: null,
        maxOldDeliveryDelayMin: null,
        weightKg: null,
        volumeCbm: null,
      },
    };
    const projection = ToolResultSchema.parse({
      schemaVersion: 1,
      toolCallId: id,
      evidenceRefs: ['evidence_one'],
      status: 'OK',
      data: {
        toolName: 'simulate_dispatch_options',
        caseRef: 'case_test',
        options: [option],
        checks: [],
      },
    });
    const expiresAt = '2026-10-13T00:02:01.000Z';
    const value = {
      ...decision(),
      liveInferenceGate: 'OPERATOR_APPROVED',
      reason: 'VRP_PROPOSALS_AVAILABLE',
      evidenceRefs: ['evidence_one'],
      vrpSimulation: {
        status: 'FEASIBLE',
        snapshotAt: time,
        inputFingerprint: 'a'.repeat(64),
        reasonCodes: [],
        proposals: [
          {
            proposalId: 'a'.repeat(64),
            status: 'ADVISORY',
            executionAuthority: false,
            driverId: id,
            vehicleId: id,
            parentOrderId: id,
            shipmentUnitIds: [id],
            snapshotAt: time,
            expiresAt,
            reason: 'ELIGIBLE_ALTERNATIVE_AFTER_RETRY_EXHAUSTED',
            evidenceRefs: ['evidence_one'],
            verifiedConstraints: [...VERIFIED_VRP_CONSTRAINTS],
            distanceKm: 12,
            estimatedMinutes: 40,
            metricSource: 'ROUTING_OSRM_DISTANCE_SPEED_PLUS_HANDLING_ESTIMATE',
            baseline: null,
            stops: [
              { sequence: 1, shipmentUnitId: id, type: 'PICKUP', etaMin: 0 },
              { sequence: 2, shipmentUnitId: id, type: 'DELIVERY', etaMin: 30 },
            ],
          },
        ],
      },
      reasoning: {
        status: 'SUCCEEDED',
        mode: 'LLM',
        completedAt: time,
        recommendation: {
          schemaVersion: 1,
          caseRef: 'case_test',
          recommendedOptionRef: optionRef,
          rankedOptionRefs: [optionRef],
          reasonCodes: ['VERIFIED_CONSTRAINTS'],
          explanation: 'This option respects verified constraints.',
          evidenceRefs: ['evidence_one'],
          requiresHumanApproval: true,
          executionAuthority: false,
        },
      },
    };
    const input = DispatchReasoningInputSchema.parse({
      schemaVersion: 1,
      caseRef: 'case_test',
      incidentSummary:
        'RETRY_EXHAUSTED: no accepted offer after bounded dispatch retries',
      snapshotAt: time,
      expiresAt,
      evidenceRefs: ['evidence_one'],
      options: [option],
    });
    const evidence = [
      {
        evidenceRef: 'evidence_one',
        evidence: {
          schemaVersion: 1,
          evidenceId: id,
          runId,
          toolCallId: id,
          toolName: 'simulate_dispatch_options',
          leaseToken: '1',
          observedAt: time,
          sourceUpdatedAt: null,
          inputFingerprint: 'a'.repeat(64),
          outputFingerprint: createHash('sha256')
            .update(JSON.stringify(projection))
            .digest('hex'),
          redactionVersion: 1,
          durationMs: 0,
          projection,
        },
      },
    ];
    const f = fixture();
    f.run.modelHttpAttempts = 1;
    f.run.configSnapshot = parseAgentConfig({
      AGENT_ENABLED: 'true',
      AGENT_LLM_ENABLED: 'true',
      AGENT_LLM_LIVE_APPROVED: 'true',
    });
    f.run.configFingerprint = createHash('sha256')
      .update(JSON.stringify(f.run.configSnapshot))
      .digest('hex');
    const completed = {
      requestFingerprint: createHash('sha256')
        .update(JSON.stringify(input))
        .digest('hex'),
    };
    const base = f.manager.getRepository.getMockImplementation()!;
    const findOne = jest.fn(async () => completed);
    f.manager.getRepository.mockImplementation((entity: unknown) =>
      entity === AgentModelAttempt ? ({ findOne } as never) : base(entity),
    );
    const ctx = createAgentExecutionContext(
      {
        run: f.ctx.run,
        references: {
          caseRef: 'case_test',
          orderRefs: [],
          candidateRefs: ['candidate_one'],
          optionRefs: [optionRef],
          feasibleOptionRefs: [optionRef],
          evidenceRefs: ['evidence_one'],
        },
      },
      time,
    );
    return { f, value, evidence, ctx, completed, findOne };
  }
  it('stores a validated ranking bound to a completed model attempt and preserves VRP', async () => {
    const { f, value, evidence, ctx } = reasoningFixture();
    const result = await f.repo.completeWithDecision(ctx, value, evidence);
    expect(result.decision.snapshot).toMatchObject({
      reasoning: { status: 'SUCCEEDED' },
      vrpSimulation: { status: 'FEASIBLE' },
    });
    expect(f.insert).toHaveBeenCalledTimes(2);
  });
  it('rejects mismatched model input fingerprint before persistence', async () => {
    const { f, value, evidence, ctx, completed } = reasoningFixture();
    completed.requestFingerprint = 'b'.repeat(64);
    await expect(
      f.repo.completeWithDecision(ctx, value, evidence),
    ).rejects.toThrow('REASONING_FINGERPRINT_MISMATCH');
    expect(f.insert).not.toHaveBeenCalled();
  });
  it('does not reinsert or overwrite a completed ranking on exact replay', async () => {
    const { value } = reasoningFixture();
    const f = fixture(agentDecisionFromContract(value, binding()));
    f.run.status = 'SUCCEEDED';
    f.run.outcome = 'ADVISORY';
    expect((await f.repo.completeWithDecision(f.ctx, value)).replayed).toBe(
      true,
    );
    expect(f.insert).not.toHaveBeenCalled();
  });
});
