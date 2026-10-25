import type { Channel, ConsumeMessage } from 'amqplib';
import { AgentAdvisoryOrchestrator } from './agent-advisory.orchestrator';
import {
  AGENT_DLQ,
  AGENT_EVENT_QUEUE,
  AgentEventConsumer,
} from './agent-event.consumer';
import type { AgentRunRepository } from '../persistence/agent-run.repository';
import type { AgentDecisionRepository } from '../persistence/agent-decision.repository';

const id = (n: number) =>
  `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const event = () => ({
  eventId: id(8),
  eventVersion: 1,
  eventType: 'dispatch.cascading_rejection.v1',
  aggregateType: 'RejectionWarning',
  warningId: id(1),
  manifestId: id(2),
  parentOrderId: id(3),
  shipmentUnitIds: [id(4)],
  scopeFingerprint: 'a'.repeat(64),
  streakStartOutcomeId: id(5),
  thresholdOutcomeIds: [id(5), id(6)],
  rejectionCount: 2,
  distinctDriverCount: 2,
  windowSeconds: 900,
  offerAttempt: 2,
  maxRedispatchAttempts: 3,
  occurredAt: '2026-10-25T00:00:00.000Z',
  correlationId: id(8),
  causationId: null,
});

function orchestrator(enabled: boolean) {
  const runs = {
    readTimeoutMs: 3000,
    cascadingRejectionEnabled: enabled,
    admit: jest.fn(),
    admitCascading: jest.fn(() =>
      Promise.resolve({ replayed: false, run: { runId: id(9) } }),
    ),
  };
  const cascading = {
    attestCascadingEvent: jest.fn(() => Promise.resolve()),
    cascadingEvidence: jest.fn(),
    orderFacts: jest.fn(),
  };
  const ports = {
    attestEvent: jest.fn(),
    select: jest.fn(),
    reads: { read: jest.fn() },
    cascading,
  };
  const subject = new AgentAdvisoryOrchestrator(
    runs as unknown as AgentRunRepository,
    {} as AgentDecisionRepository,
    ports,
    id(7),
  );
  return { subject, runs, ports, cascading };
}

describe('cascading admission (spec T11/T12, Correction C1)', () => {
  it('attests before admitting a cascading case when the child flag is on', async () => {
    const f = orchestrator(true);
    await expect(f.subject.admit(event())).resolves.toMatchObject({
      disposition: 'ADMITTED',
      replayed: false,
    });
    expect(
      f.cascading.attestCascadingEvent.mock.invocationCallOrder[0],
    ).toBeLessThan(f.runs.admitCascading.mock.invocationCallOrder[0]);
    expect(f.runs.admit).not.toHaveBeenCalled();
    expect(f.ports.attestEvent).not.toHaveBeenCalled();
  });

  it('returns DISABLED without attestation or a case when the child flag is off', async () => {
    const f = orchestrator(false);
    await expect(f.subject.admit(event())).resolves.toEqual({
      disposition: 'DISABLED',
    });
    expect(f.cascading.attestCascadingEvent).not.toHaveBeenCalled();
    expect(f.runs.admitCascading).not.toHaveBeenCalled();
  });

  it('propagates an attestation mismatch so the broker retries then dead-letters', async () => {
    const f = orchestrator(true);
    f.cascading.attestCascadingEvent.mockRejectedValueOnce(
      new Error('AGENT_PRODUCER_EVENT_MISMATCH'),
    );
    await expect(f.subject.admit(event())).rejects.toThrow(
      'AGENT_PRODUCER_EVENT_MISMATCH',
    );
    expect(f.runs.admitCascading).not.toHaveBeenCalled();
  });

  it('rejects a malformed cascading event before any read', async () => {
    const f = orchestrator(true);
    await expect(
      f.subject.admit({ ...event(), distinctDriverCount: 1 }),
    ).rejects.toThrow();
    expect(f.cascading.attestCascadingEvent).not.toHaveBeenCalled();
  });
});

describe('agent consumer binding for dispatch.cascading_rejection.v1', () => {
  function consumer(result: unknown) {
    const channel = {
      assertExchange: jest.fn(() => Promise.resolve()),
      assertQueue: jest.fn(() => Promise.resolve()),
      bindQueue: jest.fn(() => Promise.resolve()),
      prefetch: jest.fn(() => Promise.resolve()),
      consume: jest.fn(() => Promise.resolve({ consumerTag: 't' })),
      cancel: jest.fn(() => Promise.resolve()),
      ack: jest.fn(),
      nack: jest.fn(),
    };
    const admit = jest.fn(() =>
      result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result),
    );
    const reports: string[] = [];
    const subject = new AgentEventConsumer(
      channel as unknown as Channel,
      { admit } as unknown as AgentAdvisoryOrchestrator,
      (code) => reports.push(code),
    );
    const message = {
      content: Buffer.from(JSON.stringify(event())),
    } as ConsumeMessage;
    return { subject, channel, message, reports };
  }

  it('binds the new key on the existing queue with its delivery limit and DLQ', async () => {
    const f = consumer({ disposition: 'DISABLED' });
    await f.subject.start();
    expect(f.channel.bindQueue).toHaveBeenCalledWith(
      AGENT_EVENT_QUEUE,
      'vector.events',
      'dispatch.cascading_rejection.v1',
    );
    expect(f.channel.bindQueue).toHaveBeenCalledWith(
      AGENT_EVENT_QUEUE,
      'vector.events',
      'dispatch.redispatch_exhausted.v1',
    );
    expect(
      f.channel.assertQueue.mock.calls.filter(
        (call: unknown[]) => call[0] === AGENT_EVENT_QUEUE,
      ),
    ).toHaveLength(1);
    expect(AGENT_EVENT_QUEUE).toBe('dispatcher.agent.redispatch_exhausted.v1');
    expect(AGENT_DLQ).toBe('dispatcher.agent.redispatch_exhausted.v1.dead');
  });

  it('ACKs a DISABLED disposition and records it', async () => {
    const f = consumer({ disposition: 'DISABLED' });
    await f.subject.handle(f.message);
    expect(f.channel.ack).toHaveBeenCalledWith(f.message);
    expect(f.reports).toEqual(['AGENT_CASCADING_DISABLED_ACK']);
  });

  it('ACKs a duplicate admission replay', async () => {
    const f = consumer({ disposition: 'ADMITTED', replayed: true });
    await f.subject.handle(f.message);
    expect(f.channel.ack).toHaveBeenCalledTimes(1);
    expect(f.reports).toEqual([]);
  });

  it('requeues a forged event so delivery limit three dead-letters it', async () => {
    const f = consumer(new Error('AGENT_PRODUCER_EVENT_MISMATCH'));
    await f.subject.handle(f.message);
    expect(f.channel.nack).toHaveBeenCalledWith(f.message, false, true);
    expect(f.channel.ack).not.toHaveBeenCalled();
  });
});
