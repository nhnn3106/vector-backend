import { AgentReasoningRunner } from './agent-reasoning.runner';
import { ReasoningProviderError } from './agent-reasoning.provider';
import { AgentVrpSimulation } from './agent-vrp.simulation';
import { createAgentSimulationHttp } from './agent-simulation.http';
import { AgentAdvisoryOrchestrator } from './agent-advisory.orchestrator';
import { AgentRunRepository } from '../persistence/agent-run.repository';
import { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import {
  agentDecisionFromContract,
  agentDecisionToEnvelope,
} from '../persistence/agent-decision.mapper';
import type { AgentRunSnapshot } from '../contracts/agent.schemas';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-14T00:00:01.000Z';
function fixture() {
  const source = {
    id: id(1),
    status: 'REJECTED',
    offerResolution: 'RETRY_EXHAUSTED',
    driverId: id(9),
    vehicleId: id(8),
    excludedDriverIds: [id(9)],
    excludedVehicleIds: [id(8)],
    stops: [
      { parentOrderId: id(2), shipmentUnitIds: [id(3)], stopType: 'PICKUP' },
    ],
  };
  const order = {
    id: id(2),
    status: 'CREATED',
    paymentStatus: 'PAID',
    serviceType: 'STANDARD',
    contact: {
      senderLat: 10,
      senderLng: 106,
      receiverLat: 11,
      receiverLng: 107,
    },
    items: [{ id: id(4), weight: 10, length: 30, width: 20, height: 10 }],
    shipmentUnits: [
      {
        id: id(3),
        status: 'CREATED',
        driverId: null,
        pickupProgress: 'NOT_STARTED',
        orderItemId: id(4),
      },
    ],
  };
  const driver = {
    id: id(5),
    status: 'AVAILABLE',
    accountLocked: false,
    verifyStatus: 'APPROVED',
    currentVehicleId: id(6),
  };
  const vehicle = {
    id: id(6),
    currentDriverId: id(5),
    status: 'ACTIVE',
    maxWeight: 100,
    boxLength: 200,
    boxWidth: 100,
    boxHeight: 100,
  };
  const location = {
    driverId: id(5),
    latitude: 10,
    longitude: 106,
    lastSeenAt: now,
    isStale: false,
    ageSeconds: 0,
  };
  const response = {
    success: true,
    unassignedOrders: [],
    manifests: [
      {
        driverId: id(5),
        vehicleId: id(6),
        totalDistanceKm: 12,
        estimatedMinutes: 40,
        orderIds: [id(3)],
        packingWarnings: [],
        stops: [
          {
            sequence: 1,
            orderId: id(3),
            type: 'PICKUP',
            lat: 10,
            lng: 106,
            etaMin: 0,
          },
          {
            sequence: 2,
            orderId: id(3),
            type: 'DELIVERY',
            lat: 11,
            lng: 107,
            etaMin: 30,
          },
        ],
      },
    ],
    provenance: {
      version: 1,
      executionId: id(10),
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
  };
  let blocked = false,
    packing = true;
  const query = jest.fn(async (sql: string) => {
    expect(sql.startsWith('SELECT ')).toBe(true);
    if (sql.includes('AS blocked')) return [{ blocked }];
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
    return [{ data: source }];
  });
  const get = jest.fn(async (service: string, path: string) => {
    if (service === 'order') return { data: order };
    if (service === 'location') return { data: location };
    if (path.endsWith('/drivers')) return [driver];
    if (path.endsWith('/vehicles')) return [vehicle];
    return path.includes('/drivers/') ? driver : vehicle;
  });
  const post = jest.fn(async (path: string) =>
    path.endsWith('check-packing')
      ? { is_feasible: packing, packed_orders: [id(3)], failed_orders: [] }
      : response,
  );
  const simulation = new AgentVrpSimulation(query, { get, post }, () => now);
  return {
    source,
    order,
    driver,
    vehicle,
    location,
    response,
    query,
    get,
    post,
    simulation,
    reserve: () => {
      blocked = true;
    },
    failPacking: () => {
      packing = false;
    },
  };
}
describe('RETRY_EXHAUSTED real simulation adapter with offline service doubles', () => {
  it('uses physical parcel contracts, validates route and saves deterministic advisory alternatives', async () => {
    const f = fixture();
    const first = await f.simulation.simulate(id(1), id(2), 'evidence_sim');
    const replay = await f.simulation.simulate(id(1), id(2), 'evidence_sim');
    expect(first.status).toBe('FEASIBLE');
    expect(first.proposals).toHaveLength(1);
    expect(first.proposals[0].proposalId).toBe(replay.proposals[0].proposalId);
    expect(first.proposals[0]).toMatchObject({
      status: 'ADVISORY',
      executionAuthority: false,
      baseline: null,
      distanceKm: 12,
    });
    expect(f.post.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/routing/optimize-vrp',
      '/api/v1/routing/check-packing',
      '/api/v1/routing/optimize-vrp',
      '/api/v1/routing/check-packing',
    ]);
  });
  it.each([
    'OFFLINE',
    'LOCKED',
    'STALE',
    'CAPACITY',
    'PACKING',
    'RESERVED',
    'PRECEDENCE',
    'COVERAGE',
    'FALLBACK',
    'WINDOW',
    'NO_SOLUTION',
  ])('rejects %s without dispatch side effects', async (reason) => {
    const f = fixture();
    if (reason === 'OFFLINE') f.driver.status = 'OFFLINE';
    if (reason === 'LOCKED') f.driver.accountLocked = true;
    if (reason === 'STALE') f.location.lastSeenAt = '2026-10-13T00:00:00.000Z';
    if (reason === 'CAPACITY') f.vehicle.maxWeight = 1;
    if (reason === 'PACKING') f.failPacking();
    if (reason === 'RESERVED') f.reserve();
    if (reason === 'PRECEDENCE')
      f.response.manifests[0].stops[0].type = 'DELIVERY';
    if (reason === 'COVERAGE') f.response.manifests[0].orderIds = [id(99)];
    if (reason === 'FALLBACK')
      f.response.provenance.solver.engine = 'HEURISTIC';
    if (reason === 'WINDOW')
      Object.assign(f.order, {
        deliveryTimeWindow: { startMin: 0, endMin: 10 },
      });
    if (reason === 'NO_SOLUTION') f.response.manifests = [];
    const result = await f.simulation.simulate(id(1), id(2), 'evidence_sim');
    expect(result.proposals).toEqual([]);
    expect(result.status).not.toBe('FEASIBLE');
    expect(f.query.mock.calls.every(([sql]) => sql.startsWith('SELECT '))).toBe(
      true,
    );
    expect(
      f.post.mock.calls.every(([path]) => path.includes('/routing/')),
    ).toBe(true);
  });
  it.each(['DEPENDENCY_UNAVAILABLE', 'DEPENDENCY_TIMEOUT'])(
    'returns unknown feasibility on %s',
    async (code) => {
      const f = fixture();
      f.post.mockRejectedValueOnce(new Error(code));
      const result = await f.simulation.simulate(id(1), id(2), 'evidence_sim');
      expect(result).toMatchObject({
        status: 'UNAVAILABLE',
        proposals: [],
        reasonCodes: [code],
      });
    },
  );
  it('bounds alternatives to three, each with independent route and packing verification', async () => {
    const f = fixture();
    const pairs = [0, 1, 2, 3].map((i) => ({
      driver: { ...f.driver, id: id(60 + i), currentVehicleId: id(70 + i) },
      vehicle: { ...f.vehicle, id: id(70 + i), currentDriverId: id(60 + i) },
    }));
    const get = async (
      service: 'order' | 'fleet' | 'location',
      path: string,
    ) => {
      if (service === 'order') return { data: f.order };
      if (path.endsWith('/drivers')) return pairs.map((p) => p.driver);
      if (path.endsWith('/vehicles')) return pairs.map((p) => p.vehicle);
      const pair = pairs.find(
        (p) => path.endsWith(p.driver.id) || path.endsWith(p.vehicle.id),
      )!;
      if (service === 'location')
        return { data: { ...f.location, driverId: pair.driver.id } };
      return path.includes('/drivers/') ? pair.driver : pair.vehicle;
    };
    const post = jest.fn(async (path: string, body: unknown) => {
      if (path.endsWith('check-packing'))
        return { is_feasible: true, packed_orders: [id(3)], failed_orders: [] };
      const request = body as {
        vehicles: { driverId: string; vehicleId: string }[];
      };
      return {
        ...f.response,
        manifests: [{ ...f.response.manifests[0], ...request.vehicles[0] }],
      };
    });
    const summary = await new AgentVrpSimulation(
      f.query,
      { get, post },
      () => now,
    ).simulate(id(1), id(2), 'evidence_sim');
    expect(summary.proposals).toHaveLength(3);
    expect(post).toHaveBeenCalledTimes(6);
    expect(new Set(summary.proposals.map((p) => p.proposalId)).size).toBe(3);
  });
  it('accepts existing windows only when the returned schedule satisfies them', async () => {
    const f = fixture();
    Object.assign(f.order, {
      pickupTimeWindow: { startMin: 0, endMin: 10 },
      deliveryTimeWindow: { startMin: 20, endMin: 50 },
    });
    expect(
      (await f.simulation.simulate(id(1), id(2), 'evidence_sim')).status,
    ).toBe('FEASIBLE');
    f.response.manifests[0].stops[1].etaMin = NaN;
    expect(
      (await f.simulation.simulate(id(1), id(2), 'evidence_sim')).proposals,
    ).toEqual([]);
  });
  it('rejects changed Order state during revalidation', async () => {
    const f = fixture();
    f.post.mockImplementation(async () => {
      f.order.status = 'CANCELED';
      return f.response;
    });
    expect(
      (await f.simulation.simulate(id(1), id(2), 'evidence_sim')).proposals,
    ).toEqual([]);
  });
  it.each(['disabled', 'success', 'timeout', 'budget', 'malformed'])(
    'runs admitted event through VRP and %s reasoning without duplicate decisions',
    async (mode) => {
      const f = fixture();
      let claimed = false;
      const run: AgentRunSnapshot = {
        schemaVersion: 1,
        policyVersion: 'test.v1',
        runId: id(20),
        caseId: id(21),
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
        leaseOwner: id(22),
        leaseToken: '1',
        leaseExpiresAt: '2026-10-14T00:02:00.000Z',
        heartbeatAt: now,
        createdAt: now,
        executionStartedAt: now,
        runDeadlineAt: '2026-10-14T00:01:30.000Z',
        nextAttemptAt: null,
        finishedAt: null,
        errorCode: null,
      };
      const runs = {
        readTimeoutMs: 3000,
        admit: jest.fn(async () => ({ replayed: claimed })),
        claimNext: jest.fn(async () => {
          if (claimed) return null;
          claimed = true;
          return { run, manifestId: id(1), readTimeoutMs: 3000 };
        }),
        failClaim: jest.fn(),
      };
      const completeWithDecision = jest.fn(async (_context, decision) =>
        agentDecisionToEnvelope(
          agentDecisionFromContract(decision, {
            id: id(23),
            caseId: run.caseId,
            runId: run.runId,
            caseRef: decision.caseRef,
            createdAt: now,
          }),
        ),
      );
      const budget = {
        admitModelAttempt: jest.fn(async () => {
          if (mode === 'budget') throw new Error('MODEL_BUDGET_EXCEEDED');
          return { attemptId: id(61), attemptNo: 1, retryAfterMs: 1 };
        }),
        finishModelAttempt: jest.fn(async () => ({ replayed: false })),
      };
      const provider = {
        complete: jest.fn(
          async (
            input: import('../contracts/dispatch-reasoning.schemas').DispatchReasoningInput,
          ) => {
            if (mode === 'timeout')
              throw new ReasoningProviderError('MODEL_TIMEOUT', true);
            return {
              httpStatus: 200,
              latencyMs: 1,
              content: {
                schemaVersion: 1,
                caseRef: input.caseRef,
                recommendedOptionRef:
                  mode === 'malformed'
                    ? 'option_fake'
                    : input.options[0].optionRef,
                rankedOptionRefs:
                  mode === 'malformed'
                    ? ['option_fake']
                    : input.options.map((o) => o.optionRef),
                reasonCodes: ['VERIFIED_CONSTRAINTS'],
                explanation:
                  'This alternative respects the verified constraints.',
                evidenceRefs: input.evidenceRefs,
                requiresHumanApproval: true,
                executionAuthority: false,
              },
            };
          },
        ),
      };
      const reasoning =
        mode === 'disabled'
          ? undefined
          : new AgentReasoningRunner(
              budget,
              provider,
              'nvidia/nemotron-3-super-120b-a12b:free',
              1000,
              () => now,
              async () => undefined,
            );
      const orchestrator = new AgentAdvisoryOrchestrator(
        runs as unknown as AgentRunRepository,
        { completeWithDecision } as unknown as AgentDecisionRepository,
        {
          attestEvent: async () => undefined,
          select: async (manifestId, caseRef) => ({
            manifestId,
            caseRef,
            parentOrderId: id(2),
            shipmentUnitId: id(3),
            driverId: id(9),
            vehicleId: id(8),
            orderRef: 'order_test',
            candidateRef: 'candidate_test',
            caseEvidenceRef: 'evidence_case',
            orderEvidenceRef: 'evidence_order',
            fleetEvidenceRef: 'evidence_sim',
            caseToolCallId: id(30),
            orderToolCallId: id(31),
          }),
          reads: {
            read: async () =>
              Object.fromEntries(
                [
                  'manifest',
                  'order',
                  'localOrder',
                  'reservations',
                  'driver',
                  'vehicle',
                  'exhaustion',
                ].map((key, i) => [
                  key,
                  {
                    availability: 'UNAVAILABLE',
                    readId: id(40 + i),
                    observedAt: now,
                    sourceUpdatedAt: null,
                    complete: false,
                    data: null,
                  },
                ]),
              ) as never,
          },
        },
        id(22),
        () => now,
        f.simulation,
        undefined,
        reasoning,
      );
      const event = {
        eventId: id(50),
        eventVersion: 1,
        eventType: 'dispatch.redispatch_exhausted.v1',
        aggregateType: 'Manifest',
        manifestId: id(1),
        parentOrderIds: [id(2)],
        offerAttempt: 4,
        maxRedispatchAttempts: 3,
        finalCloseReason: 'DRIVER_REJECTED',
        occurredAt: now,
        correlationId: id(51),
        causationId: null,
      };
      await orchestrator.admit(event);
      const stored = await orchestrator.tick();
      await orchestrator.admit(event);
      await orchestrator.tick();
      expect(stored).toMatchObject({
        durable: true,
        executionAuthority: false,
        snapshot: {
          kind: 'ADVISORY',
          reason: 'VRP_PROPOSALS_AVAILABLE',
          vrpSimulation: { status: 'FEASIBLE' },
        },
      });
      expect(completeWithDecision).toHaveBeenCalledTimes(1);
      expect(stored).toMatchObject({
        snapshot: {
          vrpSimulation: {
            proposals: [
              expect.objectContaining({
                executionAuthority: false,
                distanceKm: 12,
              }),
            ],
          },
        },
      });
      if (mode !== 'disabled')
        expect(stored).toMatchObject({
          snapshot: {
            reasoning: {
              status: mode === 'success' ? 'SUCCEEDED' : 'UNAVAILABLE',
            },
          },
        });
      if (mode === 'budget' || mode === 'disabled')
        expect(provider.complete).not.toHaveBeenCalled();
      expect(
        f.post.mock.calls.every(([path]) => path.includes('/routing/')),
      ).toBe(true);
    },
  );
});
describe('calculation HTTP boundary', () => {
  const settings = {
    origins: {
      order: 'http://order',
      fleet: 'http://fleet',
      location: 'http://location',
      routing: 'http://routing',
    },
    accessToken: 'test',
    internalApiKey: 'test',
    readTimeoutMs: 10,
    simulationTimeoutMs: 10,
  };
  it('rejects business POSTs before network access', async () => {
    const fetchMock = jest.fn();
    const http = createAgentSimulationHttp({ ...settings, fetch: fetchMock });
    await expect(
      http.post('/api/v1/dispatch/manual-assign' as never, {}),
    ).rejects.toThrow('PATH_INVALID');
    await expect(http.get('order', '/api/v1/orders')).rejects.toThrow(
      'PATH_INVALID',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('aborts unavailable Routing without generating a fallback', async () => {
    const fetchMock = jest.fn(
      (_url, options) =>
        new Promise<Response>((_resolve, reject) =>
          options.signal.addEventListener('abort', () =>
            reject(new Error('timeout')),
          ),
        ),
    );
    const http = createAgentSimulationHttp({ ...settings, fetch: fetchMock });
    await expect(http.post('/api/v1/routing/optimize-vrp', {})).rejects.toThrow(
      'DEPENDENCY_TIMEOUT',
    );
  });
});
