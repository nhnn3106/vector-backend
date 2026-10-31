import {
  AgentAdvisoryOrchestrator,
  type AgentAdvisoryPorts,
} from '../agent/runtime/agent-advisory.orchestrator';
import { AgentMultiVehicleVrpSimulation } from '../agent/runtime/agent-multi-vehicle-vrp.simulation';
import { createAgentSimulationHttp } from '../agent/runtime/agent-simulation.http';
import {
  fixture,
  id,
  NOW,
  ORDER,
  splitSummaryOf,
  storeDecision,
  storedDecision,
  UNITS,
} from '../agent/runtime/agent-multi-vehicle.fixture';
import { AgentMultiVehicleApprovalService } from './agent-multi-vehicle-approval.service';
import { AgentApprovalReceiptRepository } from './agent-approval-receipt.repository';
import type { ApprovedRoute } from './dispatch.service';

type MultiVehicleReceipt = Awaited<
  ReturnType<AgentApprovalReceiptRepository['decideMultiVehicle']>
>;

jest.mock('uuid', () => ({ v4: () => '00000000-0000-4000-8000-000000000001' }));
jest.mock('../agent/runtime/agent-simulation.http', () => ({
  createAgentSimulationHttp: jest.fn(),
}));

const savedEnv = { ...process.env };
const run = {
  schemaVersion: 1 as const,
  policyVersion: 'multi-vehicle-split-mvp.v1',
  runId: id(60),
  caseId: id(61),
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

describe('multi-vehicle split end to end (offline service doubles)', () => {
  beforeEach(() => {
    process.env.ORDER_SERVICE_URL = 'http://order.test';
    process.env.FLEET_SERVICE_URL = 'http://fleet.test';
    process.env.LOCATION_SERVICE_URL = 'http://location.test';
    process.env.AI_ROUTING_SERVICE_URL = 'http://routing.test';
    process.env.INTERNAL_API_KEY = 'synthetic-test-key';
    jest.useFakeTimers({
      now: Date.parse(NOW) + 10_000,
      doNotFake: ['setTimeout', 'clearTimeout'],
    });
  });
  afterEach(() => {
    process.env = { ...savedEnv };
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('turns a split event into an approved offer of one manifest per vehicle', async () => {
    const sim = fixture();
    (createAgentSimulationHttp as jest.Mock).mockReturnValue(sim.http);

    // 1. Agent: admit the event and produce the ADVISORY decision.
    let claimed = false;
    const runs = {
      readTimeoutMs: 3000,
      admitMultiVehicleSplit: jest.fn(() =>
        Promise.resolve({ replayed: false, run }),
      ),
      claimNext: jest.fn(() => {
        if (claimed) return Promise.resolve(null);
        claimed = true;
        return Promise.resolve({
          run,
          manifestId: null,
          caseKind: 'MULTI_VEHICLE_SPLIT' as const,
          orderId: ORDER,
          shipmentUnitIds: [...UNITS],
          readTimeoutMs: 3000,
        });
      }),
      failClaim: jest.fn(),
    };
    const completeWithDecision = jest.fn(storeDecision(run.caseId, run.runId));
    const orchestrator = new AgentAdvisoryOrchestrator(
      runs as any,
      { completeWithDecision } as any,
      {
        attestEvent: jest.fn(() => Promise.resolve()),
        select: jest.fn(),
        reads: {} as AgentAdvisoryPorts['reads'],
      },
      run.leaseOwner,
      () => NOW,
      undefined,
      sim.simulation,
    );
    await orchestrator.admit({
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
    });
    const stored = await orchestrator.tick();
    const decision = storedDecision(stored);
    const proposal = splitSummaryOf(stored).proposals[0];
    expect(proposal.splitParts).toHaveLength(2);

    // 2. Dispatcher: the operator approves; routing is re-run against the same doubles.
    const host = {
      approval: jest.fn(() =>
        Promise.resolve({
          current: true,
          caseKind: 'MULTI_VEHICLE_SPLIT',
          sourceManifestId: null,
          sourceOrderId: ORDER,
          decisionFingerprint: 'b'.repeat(64),
          decision,
        }),
      ),
      approvalTarget: () => ({
        host: 'test-pg',
        port: 5432,
        database: 'test-dispatcher',
        origins: {
          order: 'http://order.test',
          fleet: 'http://fleet.test',
          location: 'http://location.test',
          routing: 'http://routing.test',
        },
      }),
    };
    const manager = {
      connection: {
        options: {
          type: 'postgres',
          host: 'test-pg',
          port: 5432,
          database: 'test-dispatcher',
        },
      },
      query: sim.query,
    };
    const persisted: ApprovedRoute[] = [];
    const notified: string[] = [];
    const dispatch = {
      prepareManualAssignment: jest.fn(
        (
          orderId: string,
          vehicleId: string,
          driverId: string,
          units: string[],
        ) =>
          Promise.resolve({
            businessFingerprint: `${orderId}:${vehicleId}:${driverId}:${units.join(',')}`,
            persist: async (
              _m: unknown,
              route: ApprovedRoute,
              validate?: () => Promise<void>,
            ) => {
              if (validate) await validate();
              persisted.push(route);
              return { id: id(70 + persisted.length) };
            },
            notify: (m: { id: string }) => notified.push(m.id),
          }),
      ),
    };
    jest
      .spyOn(AgentApprovalReceiptRepository.prototype, 'replayMultiVehicle')
      .mockResolvedValue(null);
    jest
      .spyOn(AgentApprovalReceiptRepository.prototype, 'decideMultiVehicle')
      .mockImplementation(async (_input, write, validate) => {
        if (validate) await validate(manager as any);
        return {
          status: 'OFFERED',
          manifestIds: await write(manager as any),
        } as unknown as MultiVehicleReceipt;
      });
    const reverify = jest.spyOn(
      AgentMultiVehicleVrpSimulation.prototype,
      'simulate',
    );
    const service = new AgentMultiVehicleApprovalService(
      { manager } as any,
      dispatch as any,
      host as any,
    );

    const receipt = await service.decide(
      proposal.proposalId,
      id(80),
      { decisionId: decision.decisionId, action: 'APPROVE' },
      'operator-1',
      'Bearer synthetic-test',
    );

    expect(reverify).toHaveBeenCalledTimes(1);
    expect(receipt).toEqual({
      status: 'OFFERED',
      manifestIds: [id(71), id(72)],
    });
    expect(
      persisted.map((r) => [r.vehicleId, r.shipmentUnitIds, r.stops.length]),
    ).toEqual([
      [id(31), [UNITS[0], UNITS[1]], 4],
      [id(32), [UNITS[2]], 2],
    ]);
    expect(notified).toEqual([id(71), id(72)]);
  });
});
