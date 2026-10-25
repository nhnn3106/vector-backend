import { AgentAdvisoryOrchestrator } from './agent-advisory.orchestrator';
import { AgentRunRepository } from '../persistence/agent-run.repository';
import { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import {
  agentDecisionFromContract,
  agentDecisionToEnvelope,
} from '../persistence/agent-decision.mapper';
import type { AgentRunSnapshot } from '../contracts/agent.schemas';
import { fixture, id, NOW, ORDER, UNITS } from './agent-multi-vehicle.fixture';

const splitEvent = {
  eventId: id(50),
  eventVersion: 1,
  eventType: 'dispatch.no_single_vehicle_capacity.v1',
  aggregateType: 'Order',
  orderId: ORDER,
  shipmentUnitIds: [...UNITS],
  totalWeightKg: 750,
  totalVolumeCbm: 3,
  maxFleetWeightKg: 500,
  maxFleetVolumeCbm: 8,
  occurredAt: NOW,
  correlationId: id(50),
  causationId: null,
};

const run: AgentRunSnapshot = {
  schemaVersion: 1,
  policyVersion: 'multi-vehicle-split-mvp.v1',
  runId: id(60),
  caseId: id(61),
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
  leaseOwner: id(62),
  leaseToken: '1',
  leaseExpiresAt: '2026-10-24T08:02:00.000Z',
  heartbeatAt: NOW,
  createdAt: NOW,
  executionStartedAt: NOW,
  runDeadlineAt: '2026-10-24T08:01:30.000Z',
  nextAttemptAt: null,
  finishedAt: null,
  errorCode: null,
};

function setup(options: { withSimulation?: boolean; attestFails?: boolean } = {}) {
  const sim = fixture();
  const attestEvent = jest.fn(async () => {
    if (options.attestFails) throw new Error('AGENT_PRODUCER_EVENT_MISMATCH');
  });
  let claimed = false;
  const runs = {
    readTimeoutMs: 3000,
    admit: jest.fn(),
    admitMultiVehicleSplit: jest.fn(async () => ({ replayed: false, run })),
    claimNext: jest.fn(async () => {
      if (claimed) return null;
      claimed = true;
      return {
        run,
        manifestId: null,
        caseKind: 'MULTI_VEHICLE_SPLIT' as const,
        orderId: ORDER,
        shipmentUnitIds: [...UNITS],
        readTimeoutMs: 3000,
      };
    }),
    failClaim: jest.fn(),
  };
  const completeWithDecision = jest.fn(async (_context: unknown, decision: any) =>
    agentDecisionToEnvelope(
      agentDecisionFromContract(decision, {
        id: id(63),
        caseId: run.caseId,
        runId: run.runId,
        caseRef: decision.caseRef,
        createdAt: NOW,
      }),
    ),
  );
  const orchestrator = new AgentAdvisoryOrchestrator(
    runs as unknown as AgentRunRepository,
    { completeWithDecision } as unknown as AgentDecisionRepository,
    { attestEvent, select: jest.fn(), reads: {} as any },
    run.leaseOwner!,
    () => NOW,
    undefined,
    options.withSimulation === false ? undefined : sim.simulation,
  );
  return { sim, runs, attestEvent, completeWithDecision, orchestrator };
}

describe('AgentAdvisoryOrchestrator MULTI_VEHICLE_SPLIT branch', () => {
  it('attests the split event with the producer before admitting it', async () => {
    const t = setup();
    await t.orchestrator.admit(splitEvent);
    expect(t.attestEvent).toHaveBeenCalledWith(splitEvent);
    expect(t.attestEvent.mock.invocationCallOrder[0]).toBeLessThan(
      t.runs.admitMultiVehicleSplit.mock.invocationCallOrder[0],
    );
    expect(t.runs.admit).not.toHaveBeenCalled();
  });

  it('does not admit a split event the producer cannot attest', async () => {
    const t = setup({ attestFails: true });
    await expect(t.orchestrator.admit(splitEvent)).rejects.toThrow('EVENT_MISMATCH');
    expect(t.runs.admitMultiVehicleSplit).not.toHaveBeenCalled();
  });

  it('rejects a malformed split event before attestation', async () => {
    const t = setup();
    await expect(
      t.orchestrator.admit({ ...splitEvent, shipmentUnitIds: [UNITS[0]] }),
    ).rejects.toThrow();
    expect(t.attestEvent).not.toHaveBeenCalled();
  });

  it('stores a schema-valid ADVISORY decision with the split proposal', async () => {
    const t = setup();
    const stored: any = await t.orchestrator.tick();
    expect(t.completeWithDecision).toHaveBeenCalledTimes(1);
    expect(stored).toMatchObject({
      executionAuthority: false,
      snapshot: {
        kind: 'ADVISORY',
        reason: 'MULTI_VEHICLE_SPLIT_PROPOSALS_AVAILABLE',
        requiresHumanApproval: true,
        multiVehicleSplitSimulation: { status: 'FEASIBLE' },
      },
    });
    const proposal = stored.snapshot.multiVehicleSplitSimulation.proposals[0];
    expect(proposal.splitParts.map((p: any) => p.vehicleId)).toEqual([id(31), id(32)]);
    expect(proposal.evidenceRefs).toEqual(stored.snapshot.evidenceRefs);
    expect(t.runs.failClaim).not.toHaveBeenCalled();
  });

  it('stores NO_FEASIBLE_PLAN when no vehicle combination fits', async () => {
    const t = setup();
    t.sim.state.unitsReserved = true;
    const stored: any = await t.orchestrator.tick();
    expect(stored.snapshot).toMatchObject({
      kind: 'ADVISORY',
      reason: 'MULTI_VEHICLE_SPLIT_NO_FEASIBLE_PLAN',
      multiVehicleSplitSimulation: { proposals: [] },
    });
  });

  it('fails the claim when the split simulation is not configured', async () => {
    const t = setup({ withSimulation: false });
    await expect(t.orchestrator.tick()).rejects.toThrow(
      'AGENT_MULTI_VEHICLE_SIMULATION_NOT_CONFIGURED',
    );
    expect(t.runs.failClaim).toHaveBeenCalledWith(run.runId, run.leaseOwner, '1');
    expect(t.completeWithDecision).not.toHaveBeenCalled();
  });
});
