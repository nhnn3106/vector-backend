import { AgentMultiVehicleApprovalService } from './agent-multi-vehicle-approval.service';
import { AgentApprovalReceiptRepository } from './agent-approval-receipt.repository';
import { AgentMultiVehicleVrpSimulation } from '../agent/runtime/agent-multi-vehicle-vrp.simulation';
import { VERIFIED_MULTI_VEHICLE_CONSTRAINTS } from '../agent/contracts/vrp-proposal.schemas';
import type { ApprovedRoute } from './dispatch.service';
jest.mock('uuid', () => ({ v4: () => '00000000-0000-4000-8000-000000000001' }));

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const savedEnv = { ...process.env };
type MultiVehicleReceipt = Awaited<
  ReturnType<AgentApprovalReceiptRepository['decideMultiVehicle']>
>;

const part = (
  index: number,
  vehicle: number,
  driver: number,
  unit: number,
) => ({
  partIndex: index,
  vehicleId: id(vehicle),
  driverId: id(driver),
  shipmentUnitIds: [id(unit)],
  weightKg: 400,
  volumeCbm: 2,
  distanceKm: 5 + index,
  estimatedMinutes: 20 + index,
  stops: [
    { sequence: 1, shipmentUnitId: id(unit), type: 'PICKUP', etaMin: 1 },
    { sequence: 2, shipmentUnitId: id(unit), type: 'DELIVERY', etaMin: 20 },
  ],
});

function fixture() {
  const now = Date.now();
  const snapshotAt = new Date(now - 1000).toISOString();
  const proposal = {
    proposalId: 'c'.repeat(64),
    status: 'ADVISORY',
    executionAuthority: false,
    parentOrderId: id(6),
    reason: 'ELIGIBLE_MULTI_VEHICLE_SPLIT_AFTER_NO_SINGLE_CAPACITY',
    splitParts: [part(0, 20, 30, 40), part(1, 21, 31, 41)],
    snapshotAt,
    expiresAt: new Date(Date.parse(snapshotAt) + 120000).toISOString(),
    evidenceRefs: ['evidence_split'],
    verifiedConstraints: [...VERIFIED_MULTI_VEHICLE_CONSTRAINTS],
    vrpSolverStatus: 'FEASIBLE',
    coordinationWindow: {
      earliestArrival: snapshotAt,
      latestArrival: snapshotAt,
      spreadMinutes: 0,
    },
    metricSource: 'ROUTING_OSRM_DISTANCE_SPEED_PLUS_HANDLING_ESTIMATE',
  };
  const context = {
    current: true,
    caseKind: 'MULTI_VEHICLE_SPLIT',
    sourceManifestId: null,
    sourceOrderId: id(6),
    decisionFingerprint: 'b'.repeat(64),
    decision: {
      decisionId: id(1),
      caseId: id(2),
      runId: id(3),
      snapshot: {
        kind: 'ADVISORY',
        multiVehicleSplitSimulation: {
          status: 'FEASIBLE',
          proposals: [proposal],
        },
      },
    },
  };
  const host = {
    approval: jest.fn(() => Promise.resolve(context)),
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
        database: 'test-dispatcher',
        port: 5432,
      },
    },
    query: jest.fn(() => Promise.resolve([])),
  };
  let manifestSeq = 50;
  const persist = jest.fn(
    async (
      _m: unknown,
      _route: ApprovedRoute,
      validate?: () => Promise<void>,
    ) => {
      if (validate) await validate();
      return { id: id(manifestSeq++) };
    },
  );
  const notify = jest.fn();
  const fingerprints: string[] = [];
  const dispatch = {
    prepareManualAssignment: jest.fn(() =>
      Promise.resolve({
        businessFingerprint: fingerprints.shift() ?? 'stable',
        persist,
        notify,
      }),
    ),
  };
  jest
    .spyOn(AgentApprovalReceiptRepository.prototype, 'replayMultiVehicle')
    .mockResolvedValue(null);
  const decide = jest
    .spyOn(AgentApprovalReceiptRepository.prototype, 'decideMultiVehicle')
    .mockImplementation(async (input, write, validate) => {
      const { action } = input.request as { action: 'APPROVE' | 'REJECT' };
      if (validate) await validate(manager as any);
      const manifestIds =
        action === 'APPROVE' ? await write(manager as any) : null;
      return {
        action,
        status: action === 'APPROVE' ? 'OFFERED' : 'REJECTED',
        manifestIds,
      } as unknown as MultiVehicleReceipt;
    });
  const simulate = jest
    .spyOn(AgentMultiVehicleVrpSimulation.prototype, 'simulate')
    .mockResolvedValue({ status: 'FEASIBLE', proposals: [proposal] } as any);
  const service = new AgentMultiVehicleApprovalService(
    { manager } as any,
    dispatch as any,
    host as any,
  );
  const call = (body: any = { decisionId: id(1), action: 'APPROVE' }) =>
    service.decide(
      proposal.proposalId,
      id(11),
      body,
      id(12),
      'Bearer synthetic-test',
    );
  return {
    proposal,
    context,
    dispatch,
    persist,
    notify,
    decide,
    simulate,
    call,
    fingerprints,
  };
}

describe('Multi-vehicle approval orchestration', () => {
  beforeEach(() => {
    process.env.ORDER_SERVICE_URL = 'http://order.test';
    process.env.FLEET_SERVICE_URL = 'http://fleet.test';
    process.env.LOCATION_SERVICE_URL = 'http://location.test';
    process.env.AI_ROUTING_SERVICE_URL = 'http://routing.test';
    process.env.INTERNAL_API_KEY = 'synthetic-test-key';
  });
  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
  });

  it('re-verifies VRP, then persists every part with its own route in one receipt', async () => {
    const f = fixture();
    const receipt = await f.call();
    expect(f.simulate).toHaveBeenCalledWith(
      id(6),
      [id(40), id(41)],
      'evidence_split',
    );
    expect(f.dispatch.prepareManualAssignment).toHaveBeenCalledTimes(4);
    expect(f.persist).toHaveBeenCalledTimes(2);
    expect(
      f.persist.mock.calls.map(([, route]) => [
        route.vehicleId,
        route.distanceKm,
        route.stops.length,
      ]),
    ).toEqual([
      [id(20), 5, 2],
      [id(21), 6, 2],
    ]);
    expect(receipt.manifestIds).toEqual([id(50), id(51)]);
    expect(f.notify).toHaveBeenCalledTimes(2);
  });

  it('refuses to persist when the fresh solve assigns units differently', async () => {
    const f = fixture();
    const swapped = {
      ...f.proposal,
      splitParts: [
        { ...f.proposal.splitParts[0], vehicleId: id(21) },
        { ...f.proposal.splitParts[1], vehicleId: id(20) },
      ],
    };
    f.simulate.mockResolvedValue({
      status: 'FEASIBLE',
      proposals: [swapped],
    } as any);
    await expect(f.call()).rejects.toMatchObject({
      response: { code: 'APPROVAL_ROUTE_MISMATCH' },
    });
    expect(f.persist).not.toHaveBeenCalled();
  });

  it('accepts a fresh solve whose metrics drifted but assignment did not', async () => {
    const f = fixture();
    const drifted = {
      ...f.proposal,
      proposalId: 'd'.repeat(64),
      splitParts: f.proposal.splitParts.map((p) => ({
        ...p,
        distanceKm: p.distanceKm + 0.3,
      })),
    };
    f.simulate.mockResolvedValue({
      status: 'FEASIBLE',
      proposals: [drifted],
    } as any);
    await expect(f.call()).resolves.toMatchObject({ status: 'OFFERED' });
  });

  it('returns 503 without persisting when routing is unavailable', async () => {
    const f = fixture();
    f.simulate.mockResolvedValue({
      status: 'UNAVAILABLE',
      proposals: [],
    } as any);
    await expect(f.call()).rejects.toMatchObject({
      response: { code: 'APPROVAL_ROUTING_UNAVAILABLE' },
    });
    expect(f.persist).not.toHaveBeenCalled();
  });

  it('refuses when business state changes between the two preflights', async () => {
    const f = fixture();
    f.fingerprints.push('a', 'b', 'a', 'changed');
    await expect(f.call()).rejects.toMatchObject({
      response: { code: 'APPROVAL_BUSINESS_STATE_CHANGED' },
    });
    expect(f.persist).not.toHaveBeenCalled();
  });

  it('records REJECT durably without routing or manifest writes', async () => {
    const f = fixture();
    const receipt = await f.call({
      decisionId: id(1),
      action: 'REJECT',
      reason: 'Too risky',
    });
    expect(f.decide).toHaveBeenCalledTimes(1);
    expect(receipt).toMatchObject({ status: 'REJECTED', manifestIds: null });
    expect(f.simulate).not.toHaveBeenCalled();
    expect(f.dispatch.prepareManualAssignment).not.toHaveBeenCalled();
  });

  it('returns a committed outcome on retry with the same key', async () => {
    const f = fixture();
    const stored = { status: 'OFFERED', manifestIds: [id(50), id(51)] };
    (
      AgentApprovalReceiptRepository.prototype.replayMultiVehicle as jest.Mock
    ).mockResolvedValue(stored);
    await expect(f.call()).resolves.toBe(stored);
    expect(f.decide).not.toHaveBeenCalled();
  });

  it('does not approve a REDISPATCH_EXHAUSTED decision through this endpoint', async () => {
    const f = fixture();
    f.context.caseKind = 'REDISPATCH_EXHAUSTED';
    await expect(f.call()).rejects.toMatchObject({
      response: { code: 'MULTI_VEHICLE_APPROVAL_REFERENCE_NOT_FOUND' },
    });
  });

  it('rejects an expired proposal before any preflight', async () => {
    const f = fixture();
    f.proposal.expiresAt = new Date(Date.now() - 1).toISOString();
    f.proposal.snapshotAt = new Date(Date.now() - 120001).toISOString();
    await expect(f.call()).rejects.toMatchObject({
      response: { code: 'MULTI_VEHICLE_APPROVAL_PROPOSAL_EXPIRED' },
    });
    expect(f.dispatch.prepareManualAssignment).not.toHaveBeenCalled();
  });
});
