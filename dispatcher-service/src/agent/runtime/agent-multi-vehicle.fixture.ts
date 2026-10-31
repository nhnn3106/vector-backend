import { AgentMultiVehicleVrpSimulation } from './agent-multi-vehicle-vrp.simulation';
import type { OfflineDecisionResult } from '../contracts/offline-decision.schemas';
import {
  agentDecisionFromContract,
  agentDecisionToEnvelope,
} from '../persistence/agent-decision.mapper';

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

export type VrpStop = {
  sequence: number;
  orderId: string;
  type: 'PICKUP' | 'DELIVERY';
  lat: number;
  lng: number;
  etaMin: number;
};
export type VrpManifest = {
  driverId: string;
  vehicleId: string;
  totalDistanceKm: number;
  estimatedMinutes: number;
  orderIds: string[];
  packingWarnings: string[];
  stops: VrpStop[];
};
export type VrpResponse = {
  success: boolean;
  unassignedOrders: string[];
  manifests: VrpManifest[];
  provenance: {
    version: number;
    executionId: string;
    solver: { engine: string; outcome: string };
    matrix: {
      distanceSource: string;
      durationSource: string;
      complete: boolean;
    };
    returnedMetrics: { distanceSource: string; durationSource: string };
    finalPacking: string;
    inputsComplete: boolean;
  };
};
/** The parts of an AI Routing request body these doubles read. */
export type RoutingBody = {
  orders: { orderId: string }[];
  vehicles?: { vehicleId: string }[];
  vehicle?: { vehicleId: string };
};

const stops = (units: string[]): VrpStop[] => [
  ...units.map((u, i) => ({
    sequence: i + 1,
    orderId: u,
    type: 'PICKUP' as const,
    lat: 10,
    lng: 106,
    etaMin: i,
  })),
  ...units.map((u, i) => ({
    sequence: units.length + i + 1,
    orderId: u,
    type: 'DELIVERY' as const,
    lat: 11,
    lng: 107,
    etaMin: 30 + i * 5,
  })),
];

export const manifest = (
  driver: number,
  vehicle: number,
  units: string[],
): VrpManifest => ({
  driverId: id(driver),
  vehicleId: id(vehicle),
  totalDistanceKm: 12,
  estimatedMinutes: 40,
  orderIds: units,
  packingWarnings: [],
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
    vrp: <VrpResponse>{
      success: true,
      unassignedOrders: [] as string[],
      manifests: [
        manifest(21, 31, [UNITS[0], UNITS[1]]),
        manifest(22, 32, [UNITS[2]]),
      ],
      provenance: {
        version: 1,
        executionId: id(90),
        solver: { engine: 'ORTOOLS', outcome: 'SOLUTION' },
        matrix: {
          distanceSource: 'OSRM',
          durationSource: 'OSRM',
          complete: true,
        },
        returnedMetrics: {
          distanceSource: 'OSRM',
          durationSource: 'SPEED_PLUS_HANDLING_ESTIMATE',
        },
        finalPacking: 'PASS',
        inputsComplete: true,
      },
    },
  };
  const order = {
    id: ORDER,
    status: 'CREATED',
    serviceType: 'STANDARD',
    contact: {
      senderLat: 10,
      senderLng: 106,
      receiverLat: 11,
      receiverLng: 107,
    },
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
    maxWeight:
      routed && state.maxWeightAfterRouting
        ? state.maxWeightAfterRouting
        : f.maxWeight,
    boxLength: 200,
    boxWidth: 200,
    boxHeight: 200,
  });
  const answerQuery = (sql: string, params: readonly string[]) => {
    if (sql.includes('public.dispatcher_orders'))
      return [
        {
          data: {
            dispatchStatus: 'WAITING_FOR_DRIVER',
            handoffLat: null,
            handoffLng: null,
          },
        },
      ];
    if (sql.includes('JOIN public.manifest_stops'))
      return [{ blocked: state.unitsReserved }];
    if (sql.includes('AS blocked'))
      return [{ blocked: state.busyVehicles.has(params[1]) }];
    throw new Error(`unexpected query ${sql}`);
  };
  const query = jest.fn((sql: string, params: readonly string[]) =>
    Promise.resolve().then(() => answerQuery(sql, params)),
  );
  const answerGet = (service: string, path: string) => {
    if (service === 'order') return { data: order };
    if (service === 'location') {
      const driverId = path.split('/').pop();
      return {
        data: {
          driverId,
          latitude: 10,
          longitude: 106,
          lastSeenAt: clock,
          isStale: false,
          ageSeconds: 0,
        },
      };
    }
    if (path === '/api/v1/drivers') return fleet.map(driver);
    if (path === '/api/v1/vehicles') return fleet.map(vehicle);
    const entry = fleet.find(
      (f) => path.endsWith(id(f.driver)) || path.endsWith(id(f.vehicle)),
    )!;
    return path.includes('/drivers/') ? driver(entry) : vehicle(entry);
  };
  const get = jest.fn((service: string, path: string) =>
    Promise.resolve().then(() => answerGet(service, path)),
  );
  const answerPost = (path: string, body: RoutingBody): unknown => {
    if (path.endsWith('optimize-vrp')) {
      routed = true;
      return state.vrp;
    }
    const failed = body.vehicle?.vehicleId === state.packingFailsFor;
    const ids = body.orders.map((o) => o.orderId);
    return {
      is_feasible: !failed,
      packed_orders: failed ? [] : ids,
      failed_orders: failed ? ids : [],
    };
  };
  const post = jest.fn((path: string, body: RoutingBody) =>
    Promise.resolve().then(() => answerPost(path, body)),
  );
  const simulation = new AgentMultiVehicleVrpSimulation(
    query,
    { get, post },
    () => clock,
  );
  return {
    state,
    query,
    http: { get, post },
    post,
    simulation,
    run: () =>
      simulation.simulate(ORDER, [...UNITS].reverse(), 'evidence_split'),
    advanceClock: (ms: number) => {
      clock = new Date(Date.parse(NOW) + ms).toISOString();
    },
  };
}

/** A completeWithDecision double with the repository's { replayed, decision } result. */
export const storeDecision =
  (caseId: string, runId: string) =>
  (_context: unknown, decision: OfflineDecisionResult) =>
    Promise.resolve({
      replayed: false,
      decision: agentDecisionToEnvelope(
        agentDecisionFromContract(decision, {
          id: id(63),
          caseId,
          runId,
          caseRef: decision.caseRef,
          createdAt: NOW,
        }),
      ),
    });

type Stored = {
  decision: ReturnType<typeof agentDecisionToEnvelope>;
} | null;

/** The stored decision envelope from a tick() result. */
export function storedDecision(stored: Stored) {
  if (!stored) throw new Error('NO_STORED_DECISION');
  return stored.decision;
}

export function storedSnapshot(stored: Stored): OfflineDecisionResult {
  return storedDecision(stored).snapshot;
}

export function splitSummaryOf(stored: Stored) {
  const snapshot = storedSnapshot(stored);
  if (snapshot.kind !== 'ADVISORY' || !snapshot.multiVehicleSplitSimulation)
    throw new Error('NO_SPLIT_SIMULATION');
  return snapshot.multiVehicleSplitSimulation;
}
