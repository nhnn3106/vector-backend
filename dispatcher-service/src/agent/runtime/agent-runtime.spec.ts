/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Test doubles implement asynchronous ports without external connections. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Channel, ConsumeMessage } from 'amqplib';
import type { AgentRunSnapshot } from '../contracts/agent.schemas';
import { AgentRunRepository } from '../persistence/agent-run.repository';
import { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import {
  AgentAdvisoryOrchestrator,
  type AgentAdvisoryPorts,
} from './agent-advisory.orchestrator';
import {
  AgentEventConsumer,
  AGENT_DLQ,
  AGENT_EVENT_QUEUE,
} from './agent-event.consumer';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-13T00:00:01.000Z';
const event = () => ({
  eventId: id(1),
  eventVersion: 1,
  eventType: 'dispatch.redispatch_exhausted.v1',
  aggregateType: 'Manifest',
  manifestId: id(2),
  parentOrderIds: [id(3)],
  offerAttempt: 4,
  maxRedispatchAttempts: 3,
  finalCloseReason: 'DRIVER_REJECTED',
  occurredAt: now,
  correlationId: id(4),
  causationId: null,
});
const run = (): AgentRunSnapshot => ({
  schemaVersion: 1,
  policyVersion: 'test.v1',
  runId: id(5),
  caseId: id(6),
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
  leaseOwner: id(7),
  leaseToken: '1',
  leaseExpiresAt: '2026-10-13T00:02:00.000Z',
  heartbeatAt: '2026-10-13T00:00:00.000Z',
  createdAt: '2026-10-13T00:00:00.000Z',
  executionStartedAt: '2026-10-13T00:00:00.000Z',
  runDeadlineAt: '2026-10-13T00:01:30.000Z',
  nextAttemptAt: null,
  finishedAt: null,
  errorCode: null,
});
function runtime() {
  const runs = {
    admit: jest.fn(async () => ({ replayed: false, run: run() })),
    claimNext: jest.fn(async () => ({ run: run(), manifestId: id(2) })),
    failClaim: jest.fn(async () => undefined),
  };
  const decisions = {
    completeWithDecision: jest.fn(
      async (_context: unknown, decision: unknown, evidence: unknown) => ({
        decision,
        evidence,
      }),
    ),
  };
  const reads = Object.fromEntries(
    [
      'manifest',
      'order',
      'localOrder',
      'reservations',
      'driver',
      'vehicle',
      'exhaustion',
    ].map((key, index) => [
      key,
      {
        availability: 'UNAVAILABLE',
        readId: id(20 + index),
        observedAt: now,
        sourceUpdatedAt: null,
        complete: false,
        data: null,
      },
    ]),
  );
  const ports: AgentAdvisoryPorts = {
    attestEvent: jest.fn(async () => undefined),
    select: jest.fn(async (manifestId, caseRef) => ({
      manifestId,
      caseRef,
      parentOrderId: id(3),
      shipmentUnitId: id(8),
      driverId: id(9),
      vehicleId: id(10),
      orderRef: 'order_test',
      candidateRef: 'candidate_test',
      caseEvidenceRef: 'evidence_case',
      orderEvidenceRef: 'evidence_order',
      fleetEvidenceRef: 'evidence_fleet',
      caseToolCallId: id(11),
      orderToolCallId: id(12),
    })),
    reads: { read: jest.fn(async () => reads) },
  };
  return {
    runs,
    decisions,
    ports,
    orchestrator: new AgentAdvisoryOrchestrator(
      runs as unknown as AgentRunRepository,
      decisions as unknown as AgentDecisionRepository,
      ports,
      id(7),
      () => now,
    ),
  };
}
describe('advisory runtime offline', () => {
  it('attests the producer event before admission', async () => {
    const f = runtime();
    await f.orchestrator.admit(event());
    expect(f.ports.attestEvent).toHaveBeenCalledWith(event());
    expect(f.runs.admit).toHaveBeenCalledWith(event());
    expect(
      (f.ports.attestEvent as jest.Mock).mock.invocationCallOrder[0],
    ).toBeLessThan(f.runs.admit.mock.invocationCallOrder[0]);
  });
  it('rejects source exhaustion arithmetic and untrusted event before writes', async () => {
    const f = runtime();
    await expect(
      f.orchestrator.admit({ ...event(), offerAttempt: 1 }),
    ).rejects.toThrow();
    expect(f.runs.admit).not.toHaveBeenCalled();
    (f.ports.attestEvent as jest.Mock).mockRejectedValueOnce(
      new Error('UNTRUSTED_EVENT'),
    );
    await expect(f.orchestrator.admit(event())).rejects.toThrow(
      'UNTRUSTED_EVENT',
    );
    expect(f.runs.admit).not.toHaveBeenCalled();
  });
  it('recovers a durable queued claim and uses the real adapter/core without inventing available sources', async () => {
    const f = runtime();
    const result = await f.orchestrator.tick();
    expect(result).toMatchObject({
      decision: {
        kind: 'ADVISORY',
        reason: 'EVIDENCE_MISSING',
        persistent: false,
        executionAuthority: false,
        actionable: false,
      },
    });
    expect(f.decisions.completeWithDecision).toHaveBeenCalledTimes(1);
    const [context, decision, evidence] = f.decisions.completeWithDecision.mock
      .calls[0] as unknown as [
      { references: { caseRef: string } },
      { caseRef: string },
      {
        evidence: {
          runId: string;
          sourceUpdatedAt: null;
          projection: { status: string };
          outputFingerprint: string;
        };
      }[],
    ];
    expect(context.references.caseRef).toBe(
      `case_${createHash('sha256').update(id(6)).digest('hex').slice(0, 24)}`,
    );
    expect(decision.caseRef).toBe(context.references.caseRef);
    expect(evidence).toHaveLength(2);
    expect(
      evidence.every(
        (entry) =>
          entry.evidence.runId === id(5) &&
          entry.evidence.sourceUpdatedAt === null,
      ),
    ).toBe(true);
    expect(evidence[0].evidence.projection.status).toBe('ERROR');
    expect(f.runs.failClaim).not.toHaveBeenCalled();
  });
  it('preserves trusted source timestamps and returns SIMULATION_MISSING when investigation is complete', async () => {
    const f = runtime(),
      root = '2026-10-13T00:00:00.000Z';
    const row = (n: number, data: unknown) => ({
      availability: 'AVAILABLE',
      readId: id(n),
      observedAt: now,
      sourceUpdatedAt: root,
      complete: true,
      data,
    });
    (f.ports.reads.read as jest.Mock).mockResolvedValueOnce({
      manifest: row(20, {
        id: id(2),
        status: 'REJECTED',
        serviceType: 'STANDARD',
        offerResolution: 'RETRY_EXHAUSTED',
        offerAttempt: 4,
        driverId: id(31),
        vehicleId: id(32),
        excludedDriverIds: [],
        excludedVehicleIds: [],
        stops: [
          {
            parentOrderId: id(3),
            shipmentUnitIds: [id(8)],
            stopType: 'PICKUP',
            status: 'CANCELED',
          },
        ],
      }),
      order: row(21, {
        id: id(3),
        status: 'CREATED',
        serviceType: 'STANDARD',
        paymentStatus: null,
        shipmentUnits: [
          {
            id: id(8),
            status: 'CREATED',
            pickupProgress: 'NOT_STARTED',
            driverId: null,
            updatedAt: root,
          },
        ],
      }),
      localOrder: row(22, {
        orderId: id(3),
        dispatchStatus: 'WAITING_FOR_DRIVER',
        handoffLat: null,
        handoffLng: null,
      }),
      reservations: row(23, { manifests: [], addons: [] }),
      driver: {
        ...row(24, {
          id: id(9),
          status: 'AVAILABLE',
          verifyStatus: 'APPROVED',
          accountLocked: false,
          currentVehicleId: id(10),
        }),
        sourceUpdatedAt: null,
      },
      vehicle: {
        ...row(25, { id: id(10), status: 'ACTIVE', currentDriverId: id(9) }),
        sourceUpdatedAt: null,
      },
      exhaustion: row(26, { ...event(), occurredAt: root }),
    });
    const result = await f.orchestrator.tick();
    expect(result).toMatchObject({
      decision: {
        kind: 'ADVISORY',
        reason: 'SIMULATION_MISSING',
        actionable: false,
        evidenceRefs: ['evidence_case', 'evidence_order'],
      },
      evidence: [
        { evidence: { sourceUpdatedAt: root } },
        { evidence: { sourceUpdatedAt: root } },
      ],
    });
    expect(f.runs.failClaim).not.toHaveBeenCalled();
  });
  it('records worker failure on selection scope mismatch and never persists decision', async () => {
    const f = runtime();
    (f.ports.select as jest.Mock).mockResolvedValueOnce({});
    await expect(f.orchestrator.tick()).rejects.toThrow();
    expect(f.runs.failClaim).toHaveBeenCalledWith(id(5), id(7), '1');
    expect(f.decisions.completeWithDecision).not.toHaveBeenCalled();
  });
  it('does not dispatch and does not register startup migrations', () => {
    const app = readFileSync(join(__dirname, '../../app.module.ts'), 'utf8');
    expect(app).not.toMatch(
      /AgentDecision|AgentRunRepository|AgentEventConsumer|AgentDecisionStorage/,
    );
    const runtimeCode = readFileSync(
      join(__dirname, 'agent-advisory.orchestrator.ts'),
      'utf8',
    );
    expect(runtimeCode).not.toMatch(
      /import[^\n]+(?:DispatchService|AppModule|dotenv)|offer\.created/,
    );
  });
});
describe('broker admission and DLQ offline', () => {
  function fixture() {
    const channel = {
      assertExchange: jest.fn(async () => undefined),
      assertQueue: jest.fn((name: string, options: unknown) => {
        void name;
        void options;
        return Promise.resolve(undefined);
      }),
      bindQueue: jest.fn(async () => undefined),
      prefetch: jest.fn(async () => undefined),
      consume: jest.fn(async () => ({ consumerTag: 'agent-test' })),
      cancel: jest.fn(async () => undefined),
      ack: jest.fn(),
      nack: jest.fn(),
    };
    const orchestrator = { admit: jest.fn(async () => undefined) };
    const report = jest.fn();
    return {
      channel,
      orchestrator,
      report,
      consumer: new AgentEventConsumer(
        channel as unknown as Channel,
        orchestrator as unknown as AgentAdvisoryOrchestrator,
        report,
      ),
    };
  }
  const message = (text: string) =>
    ({ content: Buffer.from(text) }) as ConsumeMessage;
  it('installs bounded quorum retry and dedicated dead-letter routing only on explicit start', async () => {
    const f = fixture();
    expect(f.channel.assertQueue).not.toHaveBeenCalled();
    await f.consumer.start();
    expect(
      f.channel.assertQueue.mock.calls.find(
        ([name]) => name === AGENT_EVENT_QUEUE,
      )?.[1],
    ).toMatchObject({
      arguments: {
        'x-delivery-limit': 3,
        'x-dead-letter-routing-key': AGENT_DLQ,
        'x-dead-letter-strategy': 'at-least-once',
      },
    });
    expect(f.channel.prefetch).toHaveBeenCalledWith(1);
    await f.consumer.stop();
    expect(f.channel.cancel).toHaveBeenCalledWith('agent-test');
  });
  it('ACKs only after durable admission and requeues a transient admission failure', async () => {
    const f = fixture(),
      msg = message(JSON.stringify(event()));
    await f.consumer.handle(msg);
    expect(f.orchestrator.admit.mock.invocationCallOrder[0]).toBeLessThan(
      f.channel.ack.mock.invocationCallOrder[0],
    );
    f.orchestrator.admit.mockRejectedValueOnce(new Error('DB unavailable'));
    await f.consumer.handle(msg);
    expect(f.channel.nack).toHaveBeenCalledWith(msg, false, true);
    expect(f.channel.ack).toHaveBeenCalledTimes(1);
  });
  it.each(['invalid JSON', 'x'.repeat(49153)])(
    'dead-letters invalid/oversized input',
    async (text) => {
      const f = fixture(),
        msg = message(text);
      await f.consumer.handle(msg);
      expect(f.channel.nack).toHaveBeenCalledWith(msg, false, false);
      expect(f.orchestrator.admit).not.toHaveBeenCalled();
    },
  );
});
