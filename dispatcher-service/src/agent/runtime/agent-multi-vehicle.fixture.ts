import { AgentMultiVehicleVrpSimulation } from './agent-multi-vehicle-vrp.simulation';

/** Offline service doubles for the multi-vehicle split; test-only, never imported by runtime code. */
export const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const ORDER = id(1);
export const UNITS = [id(11), id(12), id(13)];
export const NOW = '2026-10-24T08:00:00.000Z';

export type Fleet = { driver: number; vehicle: number; maxWeight: number }[];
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

export const manifest = (driver: number, vehicle: number, units: string[]) => ({
  driverId: id(driver),
  vehicleId: id(vehicle),
  totalDistanceKm: 12,
  estimatedMinutes: 40,
  orderIds: units,
  packingWarnings: [] as string[],
  stops: stops(units),
});

export function fixture(options: { fleet?: Fleet; itemWeight?: number } = {}) {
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
    query,
    http: { get, post },
    post,
    simulation,
    run: () => simulation.simulate(ORDER, [...UNITS].reverse(), 'evidence_split'),
    advanceClock: (ms: number) => {
      clock = new Date(Date.parse(NOW) + ms).toISOString();
    },
  };
}

