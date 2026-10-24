import { AgentMultiVehicleVrpSimulation } from './agent-multi-vehicle-vrp.simulation';
import { MultiVehicleSplitSummarySchema } from '../contracts/vrp-proposal.schemas';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORDER = id(1);
const UNITS = [id(11), id(12), id(13)];
const NOW = '2026-10-24T08:00:00.000Z';

type Fleet = { driver: number; vehicle: number; maxWeight: number }[];
const defaultFleet: Fleet = [
  { driver: 21, vehicle: 31, maxWeight: 500 },
  { driver: 22, vehicle: 32, maxWeight: 400 },
  { driver: 23, vehicle: 33, maxWeight: 200 },
];

const stops = (units: string[]) => [
  ...units.map((u, i) => ({
    sequence: i + 1,
    orderId: u,
    type: 'PICKUP',
    lat: 10,
    lng: 106,
    etaMin: i,
  })),
  ...units.map((u, i) => ({
    sequence: units.length + i + 1,
    orderId: u,
    type: 'DELIVERY',
    lat: 11,
    lng: 107,
    etaMin: 30 + i * 5,
  })),
];

const manifest = (driver: number, vehicle: number, units: string[]) => ({
  driverId: id(driver),
  vehicleId: id(vehicle),
  totalDistanceKm: 12,
  estimatedMinutes: 40,
  orderIds: units,
  packingWarnings: [] as string[],
  stops: stops(units),
});

function fixture(options: { fleet?: Fleet; itemWeight?: number } = {}) {
  const fleet = options.fleet ?? defaultFleet;
  let clock = NOW;
  let routed = false;
  const state = {
    unitsReserved: false,
    busyVehicles: new Set<string>(),
    packingFailsFor: null as string | null,
    driverStatusAfterRouting: 'AVAILABLE',
    maxWeightAfterRouting: null as number | null,
    vrp: {
      success: true,
      unassignedOrders: [] as string[],
      manifests: [manifest(21, 31, [UNITS[0], UNITS[1]]), manifest(22, 32, [UNITS[2]])],
      provenance: {
        version: 1,
        executionId: id(90),
        solver: { engine: 'ORTOOLS', outcome: 'SOLUTION' },
        matrix: { distanceSource: 'OSRM', durationSource: 'OSRM', complete: true },
        returnedMetrics: {
          distanceSource: 'OSRM',
          durationSource: 'SPEED_PLUS_HANDLING_ESTIMATE',
        },
        finalPacking: 'PASS',
        inputsComplete: true,
      },
    } as any,
  };
  const order = {
    id: ORDER,
    status: 'CREATED',
    serviceType: 'STANDARD',
    contact: { senderLat: 10, senderLng: 106, receiverLat: 11, receiverLng: 107 },
    items: UNITS.map((_, i) => ({
      id: id(40 + i),
      weight: options.itemWeight ?? 250,
      length: 100,
      width: 100,
      height: 100,
    })),
    shipmentUnits: UNITS.map((u, i) => ({
      id: u,
      status: 'CREATED',
      driverId: null,
      pickupProgress: 'NOT_STARTED',
      orderItemId: id(40 + i),
    })),
  };
  const driver = (f: Fleet[number]) => ({
    id: id(f.driver),
    status: routed ? state.driverStatusAfterRouting : 'AVAILABLE',
    verifyStatus: 'APPROVED',
    accountLocked: false,
    currentVehicleId: id(f.vehicle),
  });
  const vehicle = (f: Fleet[number]) => ({
    id: id(f.vehicle),
    currentDriverId: id(f.driver),
    status: 'ACTIVE',
    maxWeight: routed && state.maxWeightAfterRouting ? state.maxWeightAfterRouting : f.maxWeight,
    boxLength: 200,
    boxWidth: 200,
    boxHeight: 200,
  });
  const query = jest.fn(async (sql: string, params: readonly string[]) => {
    if (sql.includes('public.dispatcher_orders'))
      return [{ data: { dispatchStatus: 'WAITING_FOR_DRIVER', handoffLat: null, handoffLng: null } }];
    if (sql.includes('JOIN public.manifest_stops'))
      return [{ blocked: state.unitsReserved }];
    if (sql.includes('AS blocked'))
      return [{ blocked: state.busyVehicles.has(params[1]) }];
    throw new Error(`unexpected query ${sql}`);
  });
  const get = jest.fn(async (service: string, path: string) => {
    if (service === 'order') return { data: order };
    if (service === 'location') {
      const driverId = path.split('/').pop();
      return { data: { driverId, latitude: 10, longitude: 106, lastSeenAt: clock, isStale: false, ageSeconds: 0 } };
    }
    if (path === '/api/v1/drivers') return fleet.map(driver);
    if (path === '/api/v1/vehicles') return fleet.map(vehicle);
    const entry = fleet.find((f) => path.endsWith(id(f.driver)) || path.endsWith(id(f.vehicle)))!;
    return path.includes('/drivers/') ? driver(entry) : vehicle(entry);
  });
  const post = jest.fn(async (path: string, body: any) => {
    if (path.endsWith('optimize-vrp')) {
      routed = true;
      return state.vrp;
    }
    const failed = body.vehicle.vehicleId === state.packingFailsFor;
    const ids = body.orders.map((o: any) => o.orderId);
    return {
      is_feasible: !failed,
      packed_orders: failed ? [] : ids,
      failed_orders: failed ? ids : [],
    };
  });
  const simulation = new AgentMultiVehicleVrpSimulation(query, { get, post } as any, () => clock);
  return {
    state,
    post,
    simulation,
    run: () => simulation.simulate(ORDER, [...UNITS].reverse(), 'evidence_split'),
    advanceClock: (ms: number) => {
      clock = new Date(Date.parse(NOW) + ms).toISOString();
    },
  };
}

const vrpCalls = (post: jest.Mock) =>
  post.mock.calls.filter(([path]) => String(path).endsWith('optimize-vrp'));

describe('AgentMultiVehicleVrpSimulation', () => {
  it('proposes a verified two-vehicle split from the only sufficient pair', async () => {
    const f = fixture();
    const summary = await f.run();
    expect(MultiVehicleSplitSummarySchema.parse(summary).status).toBe('FEASIBLE');
    expect(summary.proposals).toHaveLength(1);
    const proposal = summary.proposals[0];
    expect(proposal.splitParts.map((p) => [p.vehicleId, p.shipmentUnitIds, p.weightKg])).toEqual([
      [id(31), [UNITS[0], UNITS[1]], 500],
      [id(32), [UNITS[2]], 250],
    ]);
    expect(proposal.expiresAt).toBe('2026-10-24T08:02:00.000Z');
    expect(proposal.coordinationWindow.spreadMinutes).toBe(5);
    const [[, request]] = vrpCalls(f.post);
    expect((request as any).vehicles.map((v: any) => v.vehicleId)).toEqual([id(31), id(32)]);
    expect((request as any).orders.map((o: any) => o.orderId)).toEqual([...UNITS].sort());
    expect(f.post.mock.calls.filter(([p]) => String(p).endsWith('check-packing'))).toHaveLength(2);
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
    expect(summary).toMatchObject({ status: 'NO_FEASIBLE_PLAN', reasonCodes: ['NO_FEASIBLE_COMBINATION'] });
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
    expect(await f.run()).toMatchObject({ status: 'INCOMPLETE', reasonCodes: ['RESERVATION_BLOCKED'] });
    expect(vrpCalls(f.post)).toHaveLength(0);
  });

  it.each<[string, (vrp: any) => void]>([
    ['DUPLICATE_ASSIGNMENT', (vrp) => {
      vrp.manifests[1] = manifest(22, 32, [UNITS[1]]);
    }],
    ['SPLIT_INCOMPLETE', (vrp) => {
      vrp.manifests[0] = manifest(21, 31, [UNITS[0]]);
    }],
    ['CAPACITY_EXCEEDED', (vrp) => {
      vrp.manifests = [manifest(21, 31, [UNITS[2]]), manifest(22, 32, [UNITS[0], UNITS[1]])];
    }],
    ['SINGLE_VEHICLE_PLAN', (vrp) => {
      vrp.manifests = [manifest(21, 31, UNITS)];
    }],
    ['VEHICLE_MISMATCH', (vrp) => {
      vrp.manifests[1].driverId = id(29);
    }],
    ['PRECEDENCE_INVALID', (vrp) => {
      vrp.manifests[1].stops = [
        { ...vrp.manifests[1].stops[1], sequence: 1 },
        { ...vrp.manifests[1].stops[0], sequence: 2 },
      ];
    }],
    ['ROUTING_UNVERIFIED', (vrp) => {
      vrp.provenance.solver.engine = 'HEURISTIC';
    }],
    ['NO_FEASIBLE_PLAN', (vrp) => {
      vrp.unassignedOrders = [UNITS[2]];
    }],
  ])('rejects a routing result with %s', async (code, mutate) => {
    const f = fixture();
    mutate(f.state.vrp);
    expect(await f.run()).toMatchObject({ status: 'NO_FEASIBLE_PLAN', proposals: [], reasonCodes: [code] });
  });

  it('rejects the plan when 3D packing fails on any part', async () => {
    const f = fixture();
    f.state.packingFailsFor = id(32);
    expect((await f.run()).reasonCodes).toEqual(['PACKING_INVALID']);
  });

  it('rejects the plan when a driver stops being available between the two reads', async () => {
    const f = fixture();
    f.state.driverStatusAfterRouting = 'BUSY';
    expect(await f.run()).toMatchObject({ status: 'NO_FEASIBLE_PLAN', reasonCodes: ['FLEET_INELIGIBLE'] });
  });

  it('rejects the plan when vehicle data changes between the two reads', async () => {
    const f = fixture();
    f.state.maxWeightAfterRouting = 450;
    expect((await f.run()).reasonCodes).toEqual(['SNAPSHOT_CHANGED']);
  });

  it('rejects the plan when a unit becomes reserved during routing', async () => {
    const f = fixture();
    f.post.mockImplementationOnce(async () => {
      f.state.unitsReserved = true;
      return f.state.vrp;
    });
    expect((await f.run()).reasonCodes).toEqual(['SNAPSHOT_CHANGED']);
  });

  it('drops proposals when the snapshot is older than 60 seconds', async () => {
    const f = fixture();
    f.post.mockImplementationOnce(async () => {
      f.advanceClock(61_000);
      return f.state.vrp;
    });
    const summary = await f.run();
    expect(summary.proposals).toEqual([]);
    expect(summary.reasonCodes).toContain('SNAPSHOT_STALE');
  });
});
