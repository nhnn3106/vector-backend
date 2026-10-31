import type { Channel, ConsumeMessage } from 'amqplib';
import { AgentAdvisoryOrchestrator } from './agent-advisory.orchestrator';

export const AGENT_EVENT_QUEUE = 'dispatcher.agent.redispatch_exhausted.v1';
export const AGENT_DLQ = `${AGENT_EVENT_QUEUE}.dead`;
/** Both keys share the existing queue, delivery limit and DLQ; routing is by eventType. */
export const AGENT_EVENT_ROUTING_KEYS = [
  'dispatch.redispatch_exhausted.v1',
  'dispatch.cascading_rejection.v1',
  'dispatch.no_single_vehicle_capacity.v1',
] as const;
/** Explicit installation only. No connection, environment or AppModule import.
 * The broker delivers bounded retries on the quorum queue and dead-letters poison
 * input; successful durable admission is ACKed independently of investigation. */
export class AgentEventConsumer {
  private consumerTag?: string;
  private readonly pending = new Set<Promise<void>>();
  constructor(
    private readonly channel: Channel,
    private readonly orchestrator: AgentAdvisoryOrchestrator,
    private readonly reportFailure: (code: string) => void,
  ) {}
  async start() {
    if (this.consumerTag) throw new Error('AGENT_CONSUMER_ALREADY_STARTED');
    await this.channel.assertExchange('vector.events', 'topic', {
      durable: true,
    });
    await this.channel.assertExchange('dispatcher.agent.dead', 'direct', {
      durable: true,
    });
    await this.channel.assertQueue(AGENT_DLQ, {
      durable: true,
      arguments: { 'x-queue-type': 'quorum' },
    });
    await this.channel.bindQueue(AGENT_DLQ, 'dispatcher.agent.dead', AGENT_DLQ);
    await this.channel.assertQueue(AGENT_EVENT_QUEUE, {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-delivery-limit': 3,
        'x-dead-letter-exchange': 'dispatcher.agent.dead',
        'x-dead-letter-routing-key': AGENT_DLQ,
        'x-dead-letter-strategy': 'at-least-once',
        'x-overflow': 'reject-publish',
      },
    });
    for (const key of AGENT_EVENT_ROUTING_KEYS)
      await this.channel.bindQueue(AGENT_EVENT_QUEUE, 'vector.events', key);
    await this.channel.prefetch(1);
    const consumer = await this.channel.consume(
      AGENT_EVENT_QUEUE,
      (message) => {
        if (message) {
          const pending = this.handle(message).catch(() =>
            this.reportFailure('AGENT_CHANNEL_UNAVAILABLE'),
          );
          this.pending.add(pending);
          void pending.finally(() => this.pending.delete(pending));
        } else this.reportFailure('AGENT_CONSUMER_CANCELLED');
      },
      { noAck: false },
    );
    this.consumerTag = consumer.consumerTag;
  }
  async stop() {
    try {
      if (this.consumerTag) {
        await this.channel.cancel(this.consumerTag);
        this.consumerTag = undefined;
      }
    } finally {
      await Promise.allSettled([...this.pending]);
    }
  }
  async handle(message: ConsumeMessage) {
    let input: unknown;
    try {
      if (message.content.length > 49152)
        throw new Error('AGENT_EVENT_TOO_LARGE');
      input = JSON.parse(message.content.toString('utf8'));
    } catch {
      this.reportFailure('AGENT_EVENT_INVALID');
      this.channel.nack(message, false, false);
      return;
    }
    try {
      const result = await this.orchestrator.admit(input);
      if (
        typeof result === 'object' &&
        result !== null &&
        'disposition' in result &&
        result.disposition === 'DISABLED'
      )
        this.reportFailure('AGENT_CASCADING_DISABLED_ACK');
      this.channel.ack(message);
    } catch {
      this.reportFailure('AGENT_ADMISSION_FAILED');
      this.channel.nack(message, false, true);
    }
  }
}
