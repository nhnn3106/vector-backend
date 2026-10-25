import { MultiVehicleSplitSummarySchema } from '../contracts/vrp-proposal.schemas';
import {
  fixture,
  id,
  manifest,
  UNITS,
  type VrpResponse,
} from './agent-multi-vehicle.fixture';

const vrpCalls = (post: ReturnType<typeof fixture>['post']) =>
  post.mock.calls.filter(([path]) => path.endsWith('optimize-vrp'));

describe('AgentMultiVehicleVrpSimulation', () => {
  it('proposes a verified two-vehicle split from the only sufficient pair', async () => {
    const f = fixture();
    const summary = await f.run();
    expect(MultiVehicleSplitSummarySchema.parse(summary).status).toBe(
      'FEASIBLE',
    );
    expect(summary.proposals).toHaveLength(1);
    const proposal = summary.proposals[0];
    expect(
      proposal.splitParts.map((p) => [
        p.vehicleId,
        p.shipmentUnitIds,
        p.weightKg,
      ]),
    ).toEqual([
      [id(31), [UNITS[0], UNITS[1]], 500],
      [id(32), [UNITS[2]], 250],
    ]);
    expect(proposal.expiresAt).toBe('2026-10-24T08:02:00.000Z');
    expect(proposal.coordinationWindow.spreadMinutes).toBe(5);
    const [[, request]] = vrpCalls(f.post);
    expect(request.vehicles?.map((v) => v.vehicleId)).toEqual([id(31), id(32)]);
    expect(request.orders.map((o) => o.orderId)).toEqual([...UNITS].sort());
    expect(
      f.post.mock.calls.filter(([p]) => p.endsWith('check-packing')),
    ).toHaveLength(2);
  });

  it('produces the same proposal id for the same snapshot', async () => {
    const [a, b] = [await fixture().run(), await fixture().run()];
    expect(a.proposals[0].proposalId).toBe(b.proposals[0].proposalId);
  });

  it('returns NO_FEASIBLE_PLAN without routing when no 2-3 vehicle combination has capacity', async () => {
    const f = fixture({
      fleet: [
        { driver: 21, vehicle: 31, maxWeight: 200 },
        { driver: 22, vehicle: 32, maxWeight: 200 },
        { driver: 23, vehicle: 33, maxWeight: 200 },
      ],
    });
    const summary = await f.run();
    expect(summary).toMatchObject({
      status: 'NO_FEASIBLE_PLAN',
      reasonCodes: ['NO_FEASIBLE_COMBINATION'],
    });
    expect(vrpCalls(f.post)).toHaveLength(0);
  });

  it('skips combinations whose largest vehicle cannot hold the largest item', async () => {
    const f = fixture({
      itemWeight: 450,
      fleet: [
        { driver: 21, vehicle: 31, maxWeight: 400 },
        { driver: 22, vehicle: 32, maxWeight: 400 },
        { driver: 23, vehicle: 33, maxWeight: 400 },
      ],
    });
    expect((await f.run()).reasonCodes).toEqual(['NO_FEASIBLE_COMBINATION']);
    expect(vrpCalls(f.post)).toHaveLength(0);
  });

  it('does not offer a vehicle that already has active work', async () => {
    const f = fixture();
    f.state.busyVehicles.add(id(32));
    expect((await f.run()).status).toBe('NO_FEASIBLE_PLAN');
  });

  it('stops before routing when any unit is already reserved', async () => {
    const f = fixture();
    f.state.unitsReserved = true;
    expect(await f.run()).toMatchObject({
      status: 'INCOMPLETE',
      reasonCodes: ['RESERVATION_BLOCKED'],
    });
    expect(vrpCalls(f.post)).toHaveLength(0);
  });

  it.each<[string, (vrp: VrpResponse) => void]>([
    [
      'DUPLICATE_ASSIGNMENT',
      (vrp) => {
        vrp.manifests[1] = manifest(22, 32, [UNITS[1]]);
      },
    ],
    [
      'SPLIT_INCOMPLETE',
      (vrp) => {
        vrp.manifests[0] = manifest(21, 31, [UNITS[0]]);
      },
    ],
    [
      'CAPACITY_EXCEEDED',
      (vrp) => {
        vrp.manifests = [
          manifest(21, 31, [UNITS[2]]),
          manifest(22, 32, [UNITS[0], UNITS[1]]),
        ];
      },
    ],
    [
      'SINGLE_VEHICLE_PLAN',
      (vrp) => {
        vrp.manifests = [manifest(21, 31, UNITS)];
      },
    ],
    [
      'VEHICLE_MISMATCH',
      (vrp) => {
        vrp.manifests[1].driverId = id(29);
      },
    ],
    [
      'PRECEDENCE_INVALID',
      (vrp) => {
        vrp.manifests[1].stops = [
          { ...vrp.manifests[1].stops[1], sequence: 1 },
          { ...vrp.manifests[1].stops[0], sequence: 2 },
        ];
      },
    ],
    [
      'ROUTING_UNVERIFIED',
      (vrp) => {
        vrp.provenance.solver.engine = 'HEURISTIC';
      },
    ],
    [
      'NO_FEASIBLE_PLAN',
      (vrp) => {
        vrp.unassignedOrders = [UNITS[2]];
      },
    ],
  ])('rejects a routing result with %s', async (code, mutate) => {
    const f = fixture();
    mutate(f.state.vrp);
    expect(await f.run()).toMatchObject({
      status: 'NO_FEASIBLE_PLAN',
      proposals: [],
      reasonCodes: [code],
    });
  });

  it('rejects the plan when 3D packing fails on any part', async () => {
    const f = fixture();
    f.state.packingFailsFor = id(32);
    expect((await f.run()).reasonCodes).toEqual(['PACKING_INVALID']);
  });

  it('rejects the plan when a driver stops being available between the two reads', async () => {
    const f = fixture();
    f.state.driverStatusAfterRouting = 'BUSY';
    expect(await f.run()).toMatchObject({
      status: 'NO_FEASIBLE_PLAN',
      reasonCodes: ['FLEET_INELIGIBLE'],
    });
  });

  it('rejects the plan when vehicle data changes between the two reads', async () => {
    const f = fixture();
    f.state.maxWeightAfterRouting = 450;
    expect((await f.run()).reasonCodes).toEqual(['SNAPSHOT_CHANGED']);
  });

  it('rejects the plan when a unit becomes reserved during routing', async () => {
    const f = fixture();
    f.post.mockImplementationOnce(() => {
      f.state.unitsReserved = true;
      return Promise.resolve(f.state.vrp);
    });
    expect((await f.run()).reasonCodes).toEqual(['SNAPSHOT_CHANGED']);
  });

  it('drops proposals when the snapshot is older than 60 seconds', async () => {
    const f = fixture();
    f.post.mockImplementationOnce(() => {
      f.advanceClock(61_000);
      return Promise.resolve(f.state.vrp);
    });
    const summary = await f.run();
    expect(summary.proposals).toEqual([]);
    expect(summary.reasonCodes).toContain('SNAPSHOT_STALE');
  });
});
