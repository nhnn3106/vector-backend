import { AgentAdvisoryOrchestrator } from './agent-advisory.orchestrator';
import type { AgentRunRepository } from '../persistence/agent-run.repository';
import type { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import { OfflineDecisionResultSchema } from '../contracts/offline-decision.schemas';

const warningId = '11111111-1111-4111-8111-111111111111';
const orderId = '22222222-2222-4222-8222-222222222222';
const unitId = '33333333-3333-4333-8333-333333333333';
const outA = '44444444-4444-4444-8444-444444444444';
const outB = '55555555-5555-4555-8555-555555555555';
const owner = '66666666-6666-4666-8666-666666666666';
const now = '2026-10-25T00:01:00.000Z';

const run = () => ({
  schemaVersion: 1 as const,
  policyVersion: 'cascading-rejection-mvp.v1',
  runId: '77777777-7777-4777-8777-777777777777',
  caseId: '88888888-8888-4888-8888-888888888888',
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
  leaseOwner: owner,
  leaseToken: '1',
  leaseExpiresAt: '2026-10-25T00:02:30.000Z',
  heartbeatAt: '2026-10-25T00:00:59.000Z',
  createdAt: '2026-10-25T00:00:30.000Z',
  executionStartedAt: '2026-10-25T00:00:59.000Z',
  runDeadlineAt: '2026-10-25T00:02:29.000Z',
  nextAttemptAt: null,
  finishedAt: null,
  errorCode: null,
});
const evidence = (lifecycle: string | null = 'ACTIVE') => ({
  warning: { id: warningId, parentOrderId: orderId, shipmentUnitIds: [unitId] },
  rejections: [
    {
      id: outA,
      driverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      reasonCode: 'INSUFFICIENT_ESCROW' as const,
    },
    {
      id: outB,
      driverId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      reasonCode: 'INSUFFICIENT_ESCROW' as const,
    },
  ],
  timeoutCount: 0,
  evidenceSnapshotAt: '2026-10-25T00:00:59.500Z',
  lifecycle: {
    lifecycle: lifecycle as 'ACTIVE' | null,
    observedAt: '2026-10-25T00:00:59.900Z',
  },
});

function fixture() {
  const runs = {
    readTimeoutMs: 3000,
    cascadingRejectionEnabled: true,
    claimNext: jest.fn(() =>
      Promise.resolve({
        run: run(),
        caseKind: 'CASCADING_REJECTION',
        manifestId: '99999999-9999-4999-8999-999999999999',
        sourceWarningId: warningId,
        readTimeoutMs: 3000,
      }),
    ),
    failClaim: jest.fn(() => Promise.resolve()),
  };
  const decisions = {
    completeWithDecision: jest.fn(
      (_context: unknown, decision: unknown, rows: unknown[]) =>
        Promise.resolve({ replayed: false, decision, rows }),
    ),
  };
  const cascading = {
    attestCascadingEvent: jest.fn(),
    cascadingEvidence: jest
      .fn()
      .mockResolvedValueOnce(evidence())
      .mockResolvedValueOnce(evidence()),
    orderFacts: jest.fn(() =>
      Promise.resolve({
        ORDER_STATUS: 'PENDING',
        PAYMENT_STATUS: 'PAID',
        SERVICE_TYPE: 'STANDARD',
        DECLARED_VALUE_TOTAL: '5000000',
      }),
    ),
  };
  const ports = {
    attestEvent: jest.fn(),
    select: jest.fn(),
    reads: { read: jest.fn() },
    cascading,
  };
  const simulation = { simulate: jest.fn() };
  const reasoning = { rank: jest.fn() };
  const subject = new AgentAdvisoryOrchestrator(
    runs as unknown as AgentRunRepository,
    decisions as unknown as AgentDecisionRepository,
    ports,
    owner,
    () => now,
    simulation as never,
    reasoning as never,
  );
  return { subject, runs, decisions, cascading, ports, simulation, reasoning };
}
const decisionOf = (f: ReturnType<typeof fixture>) =>
  OfflineDecisionResultSchema.parse(
    f.decisions.completeWithDecision.mock.calls[0][1],
  );

describe('cascading investigation worker branch (spec T12/T13, C2/C4)', () => {
  it('persists a deterministic advisory without VRP, model or proposal', async () => {
    const f = fixture();
    await f.subject.tick();
    expect(f.ports.select).not.toHaveBeenCalled();
    expect(f.simulation.simulate).not.toHaveBeenCalled();
    expect(f.reasoning.rank).not.toHaveBeenCalled();
    const decision = decisionOf(f);
    expect(decision).toMatchObject({
      kind: 'ADVISORY',
      reason: 'CASCADING_REJECTION_REVIEW',
      actionable: false,
      executionAuthority: false,
      requiresHumanApproval: true,
      evidenceRefs: [],
    });
    expect(f.decisions.completeWithDecision.mock.calls[0][2]).toEqual([]);
    if (decision.kind !== 'ADVISORY') throw new Error('kind');
    expect(decision.cascadingRejection?.diagnoses[0]).toMatchObject({
      code: 'REPEATED_REPORTED_REASON',
      basis: 'DRIVER_REPORTED',
    });
    expect(f.cascading.orderFacts).toHaveBeenCalledTimes(1);
  });

  it('records the lifecycle re-read right before completion', async () => {
    const f = fixture();
    f.cascading.cascadingEvidence
      .mockReset()
      .mockResolvedValueOnce(evidence('ACTIVE'))
      .mockResolvedValueOnce(evidence('RESOLVED'));
    await f.subject.tick();
    const decision = decisionOf(f);
    if (decision.kind !== 'ADVISORY') throw new Error('kind');
    expect(decision.cascadingRejection?.lifecycleAtCompletion).toMatchObject({
      lifecycle: 'RESOLVED',
      verified: true,
    });
  });

  it('keeps an unverifiable lifecycle unverified instead of resolving it', async () => {
    const f = fixture();
    f.cascading.cascadingEvidence
      .mockReset()
      .mockResolvedValueOnce(evidence())
      .mockResolvedValueOnce(evidence(null));
    await f.subject.tick();
    const decision = decisionOf(f);
    if (decision.kind !== 'ADVISORY') throw new Error('kind');
    expect(decision.cascadingRejection?.lifecycleAtCompletion.verified).toBe(
      false,
    );
  });

  it('turns an Order read failure into unknown fields and still completes', async () => {
    const f = fixture();
    f.cascading.orderFacts.mockRejectedValueOnce(
      new Error('AGENT_HTTP_TIMEOUT'),
    );
    await f.subject.tick();
    const decision = decisionOf(f);
    if (decision.kind !== 'ADVISORY') throw new Error('kind');
    expect(decision.cascadingRejection?.verifiedFacts).toEqual([]);
    expect(decision.cascadingRejection?.unknownFields).toContain(
      'DECLARED_VALUE_TOTAL',
    );
    expect(f.runs.failClaim).not.toHaveBeenCalled();
  });

  it('fails the claim when the ledger cannot be read', async () => {
    const f = fixture();
    f.cascading.cascadingEvidence
      .mockReset()
      .mockRejectedValueOnce(new Error('REJECTION_HISTORY_INCOMPLETE'));
    await expect(f.subject.tick()).rejects.toThrow(
      'REJECTION_HISTORY_INCOMPLETE',
    );
    expect(f.runs.failClaim).toHaveBeenCalledWith(run().runId, owner, '1');
    expect(f.decisions.completeWithDecision).not.toHaveBeenCalled();
  });

  it('fails the claim when fenced completion loses its lease', async () => {
    const f = fixture();
    f.decisions.completeWithDecision.mockRejectedValueOnce(
      new Error('DECISION_LEASE_LOST'),
    );
    await expect(f.subject.tick()).rejects.toThrow('DECISION_LEASE_LOST');
    expect(f.runs.failClaim).toHaveBeenCalledTimes(1);
  });
});
