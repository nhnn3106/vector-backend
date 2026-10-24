import { ConflictException } from '@nestjs/common';
import { AgentApprovalService } from './agent-approval.service';
import { AgentApprovalReceiptRepository } from './agent-approval-receipt.repository';
import { AgentVrpSimulation } from '../agent/runtime/agent-vrp.simulation';
import { VERIFIED_VRP_CONSTRAINTS } from '../agent/contracts/vrp-proposal.schemas';
jest.mock('uuid', () => ({ v4: () => '00000000-0000-4000-8000-000000000001' }));
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const savedEnv = { ...process.env };
function fixture() {
  const fixtureNow = Date.now();
  const proposal = {
    proposalId: 'a'.repeat(64),
    status: 'ADVISORY',
    executionAuthority: false,
    driverId: id(4),
    vehicleId: id(5),
    parentOrderId: id(6),
    shipmentUnitIds: [id(7)],
    snapshotAt: new Date(fixtureNow - 1000).toISOString(),
    expiresAt: new Date(fixtureNow + 119000).toISOString(),
    reason: 'ELIGIBLE_ALTERNATIVE_AFTER_RETRY_EXHAUSTED',
    evidenceRefs: ['evidence_test'],
    verifiedConstraints: [...VERIFIED_VRP_CONSTRAINTS],
    distanceKm: 4.59,
    estimatedMinutes: 19.2,
    metricSource: 'ROUTING_OSRM_DISTANCE_SPEED_PLUS_HANDLING_ESTIMATE',
    baseline: null,
    stops: [
      { sequence: 1, shipmentUnitId: id(7), type: 'PICKUP', etaMin: 1 },
      { sequence: 2, shipmentUnitId: id(7), type: 'DELIVERY', etaMin: 19.2 },
    ],
  };
  const context = {
    current: true,
    caseKind: 'REDISPATCH_EXHAUSTED',
    sourceManifestId: id(8),
    decisionFingerprint: 'b'.repeat(64),
    decision: {
      decisionId: id(1),
      caseId: id(2),
      runId: id(3),
      snapshot: {
        kind: 'ADVISORY',
        vrpSimulation: { status: 'FEASIBLE', proposals: [proposal] },
      },
    },
  };
  const host = {
    approval: jest.fn(async () => context),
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
    query: jest.fn(async (sql: string) =>
      sql.includes('manifest_stops')
        ? [{ order_id: id(6), shipment_unit_ids: [id(7)] }]
        : [
            {
              status: 'REJECTED',
              offer_resolution: 'RETRY_EXHAUSTED',
              excluded_driver_ids: [],
              excluded_vehicle_ids: [],
            },
          ],
    ),
  };
  const prepared = {
    businessFingerprint: 'stable',
    notify: jest.fn(),
    persist: jest.fn(async (_manager, _proposal, validate) => {
      await validate();
      return { id: id(9) };
    }),
  };
  const dispatch = { prepareManualAssignment: jest.fn(async () => prepared) };
  const receipt = { receiptId: id(10), manifestId: id(9), status: 'OFFERED' };
  const replay = jest
    .spyOn(AgentApprovalReceiptRepository.prototype, 'replay')
    .mockResolvedValue(null);
  const decide = jest
    .spyOn(AgentApprovalReceiptRepository.prototype, 'decide')
    .mockImplementation(async (input: any, write, validate) => {
      if (validate) await validate(manager as any);
      if (input.request.action === 'APPROVE') await write(manager as any);
      return receipt as any;
    });
  const simulate = jest
    .spyOn(AgentVrpSimulation.prototype, 'simulate')
    .mockResolvedValue({ status: 'FEASIBLE', proposals: [proposal] } as any);
  const service = new AgentApprovalService(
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
    service,
    call,
    proposal,
    context,
    host,
    manager,
    prepared,
    dispatch,
    receipt,
    replay,
    decide,
    simulate,
  };
}
describe('Human Approval API orchestration', () => {
  it('readback queries only the authenticated actor and exact references without Agent/TTL preflight', async () => {
    const f = fixture();
    const stored = {
      receipt: f.receipt,
      offerStatus: 'OFFERED',
      offerUpdatedAt: null,
    };
    const read = jest
      .spyOn(AgentApprovalReceiptRepository.prototype, 'read')
      .mockResolvedValue(stored as any);
    await expect(
      new AgentApprovalService(
        { manager: f.manager } as any,
        f.dispatch as any,
        f.host as any,
      ).read('a'.repeat(64), id(1), id(12)),
    ).resolves.toEqual(stored);
    expect(read).toHaveBeenCalledWith('a'.repeat(64), id(1), id(12));
    expect(f.host.approval).not.toHaveBeenCalled();
  });
  it('invalid readback references are 400 before DB access', async () => {
    const f = fixture();
    await expect(
      new AgentApprovalService(
        { manager: f.manager } as any,
        f.dispatch as any,
        f.host as any,
      ).read('invalid', id(1), id(12)),
    ).rejects.toMatchObject({ status: 400 });
    expect(f.manager.query).not.toHaveBeenCalled();
  });
  beforeEach(() =>
    Object.assign(process.env, {
      ORDER_SERVICE_URL: 'http://order.test',
      FLEET_SERVICE_URL: 'http://fleet.test',
      LOCATION_SERVICE_URL: 'http://location.test',
      AI_ROUTING_SERVICE_URL: 'http://routing.test',
      INTERNAL_API_KEY: 'synthetic-test-only',
    }),
  );
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...savedEnv };
  });
  it('passes only trusted references/actor to receipt and writes the exact selected proposal', async () => {
    const f = fixture();
    await expect(f.call()).resolves.toEqual(f.receipt);
    expect(f.prepared.persist.mock.calls[0][1]).toBe(f.proposal);
    expect(f.decide.mock.calls[0][0]).toMatchObject({
      actorId: id(12),
      caseId: id(2),
      decisionFingerprint: 'b'.repeat(64),
    });
    expect(f.prepared.notify).toHaveBeenCalledTimes(1);
  });
  it('REJECT never calls manual preparation, solver or offer writer', async () => {
    const f = fixture();
    await f.call({ decisionId: id(1), action: 'REJECT' });
    expect(f.dispatch.prepareManualAssignment).not.toHaveBeenCalled();
    expect(f.simulate).not.toHaveBeenCalled();
    expect(f.prepared.persist).not.toHaveBeenCalled();
  });
  it('rejects caller snapshots and malformed identity as 400', async () => {
    const f = fixture();
    await expect(
      f.call({ decisionId: id(1), action: 'APPROVE', driverId: id(4) }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      f.service.decide('invalid', undefined, {}, id(12), ''),
    ).rejects.toMatchObject({ status: 400 });
  });
  it.each(['missing', 'unknown-proposal', 'stale', 'expired', 'dependency'])(
    'fails closed: %s',
    async (kind) => {
      const f = fixture();
      let status = 409;
      if (kind === 'missing') {
        f.host.approval.mockResolvedValue(null as any);
        status = 404;
      }
      if (kind === 'unknown-proposal') {
        f.context.decision.snapshot.vrpSimulation.proposals = [];
        status = 404;
      }
      if (kind === 'stale') f.context.current = false;
      if (kind === 'expired') {
        const expiredNow = Date.now();
        f.proposal.snapshotAt = new Date(expiredNow - 121000).toISOString();
        f.proposal.expiresAt = new Date(expiredNow - 1000).toISOString();
      }
      if (kind === 'dependency') {
        f.host.approval.mockRejectedValue(
          new Error('private dependency detail'),
        );
        status = 503;
      }
      await expect(f.call()).rejects.toMatchObject({ status });
      expect(f.prepared.persist).not.toHaveBeenCalled();
    },
  );
  it('rejects solver route/metric mismatch before offer writes', async () => {
    const f = fixture();
    f.simulate.mockResolvedValue({
      status: 'FEASIBLE',
      proposals: [{ ...f.proposal, distanceKm: 99 }],
    } as any);
    await expect(f.call()).rejects.toMatchObject({ status: 409 });
    expect(f.prepared.persist).not.toHaveBeenCalled();
  });
  it('rejects changed Order/Fleet preparation after simulation', async () => {
    const f = fixture();
    f.dispatch.prepareManualAssignment
      .mockResolvedValueOnce(f.prepared)
      .mockResolvedValueOnce({ ...f.prepared, businessFingerprint: 'changed' });
    await expect(f.call()).rejects.toMatchObject({ status: 409 });
    expect(f.prepared.persist).not.toHaveBeenCalled();
  });
  it('keeps business eligibility failures as conflicts', async () => {
    const f = fixture();
    f.dispatch.prepareManualAssignment.mockRejectedValue(
      new ConflictException('DRIVER_NOT_AVAILABLE'),
    );
    await expect(f.call()).rejects.toMatchObject({ status: 409 });
  });
  it('fails closed if trusted Agent producer and Dispatcher databases differ', async () => {
    const f = fixture();
    f.manager.connection.options.database = 'another-database';
    await expect(f.call()).rejects.toMatchObject({ status: 503 });
    expect(f.prepared.persist).not.toHaveBeenCalled();
  });
  it('fails closed if business HTTP origins differ from the trusted Agent realm', async () => {
    const f = fixture();
    process.env.AI_ROUTING_SERVICE_URL = 'http://another-routing.test';
    await expect(f.call()).rejects.toMatchObject({ status: 503 });
    expect(f.dispatch.prepareManualAssignment).not.toHaveBeenCalled();
  });
  it('rechecks supersession inside the final reservation transaction', async () => {
    const f = fixture();
    f.host.approval
      .mockResolvedValueOnce(f.context)
      .mockResolvedValueOnce(f.context)
      .mockResolvedValue({ ...f.context, current: false });
    await expect(f.call()).rejects.toMatchObject({ status: 409 });
    expect(f.prepared.notify).not.toHaveBeenCalled();
  });
  it('replays committed receipt before dependency/TTL preflight', async () => {
    const f = fixture();
    const expiredNow = Date.now();
    f.proposal.snapshotAt = new Date(expiredNow - 121000).toISOString();
    f.proposal.expiresAt = new Date(expiredNow - 1000).toISOString();
    f.replay.mockResolvedValue(f.receipt as any);
    await expect(f.call()).resolves.toEqual(f.receipt);
    expect(f.host.approval).not.toHaveBeenCalled();
    expect(f.simulate).not.toHaveBeenCalled();
    expect(f.prepared.notify).not.toHaveBeenCalled();
  });
  it('recovers a same-key commit racing an eligibility failure', async () => {
    const f = fixture();
    f.replay.mockResolvedValueOnce(null).mockResolvedValue(f.receipt as any);
    f.dispatch.prepareManualAssignment.mockRejectedValue(
      new ConflictException('already reserved'),
    );
    await expect(f.call()).resolves.toEqual(f.receipt);
    expect(f.prepared.persist).not.toHaveBeenCalled();
  });
});
