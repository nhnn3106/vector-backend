import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { connect, ConfirmChannel } from 'amqplib';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';

type ClaimedEvent = {
  id: string;
  event_type?: string;
  payload: object;
  routing_key?: string;
  lease_token: string;
  attempt_count: number;
};

@Injectable()
export class StopStatusEventPublisher {
  private readonly logger = new Logger(this.constructor.name);
  protected readonly outboxTable: string = 'stop_status_event_outbox';
  protected readonly routingKeyProjection: string = "event.event_type AS routing_key";
  protected readonly supportedRoutingKeys: readonly string[] = [
    'task.status.changed',
    'dispatch.redispatch_exhausted.v1',
    'dispatch.cascading_rejection.v1',
    'dispatch.no_single_vehicle_capacity.v1',
  ];
  private running = false;

  constructor(private readonly dataSource: DataSource) {}

  @Interval(2000)
  async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let i = 0; i < 10; i++) {
        const event = await this.claimOne();
        if (!event) break;
        try {
          await this.publishConfirmed(event);
          await this.dataSource.query(
            `UPDATE ${this.outboxTable}
            SET status = 'PUBLISHED', published_at = now(), lease_token = NULL,
                lease_until = NULL, last_error = NULL
            WHERE id = $1 AND lease_token = $2`,
            [event.id, event.lease_token],
          );
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          const delaySeconds = Math.min(
            300,
            2 ** Math.min(event.attempt_count, 8),
          );
          await this.dataSource.query(
            `UPDATE ${this.outboxTable}
            SET status = 'RETRY_WAIT', next_attempt_at = now() + ($3 * interval '1 second'),
                lease_token = NULL, lease_until = NULL, last_error = $4
            WHERE id = $1 AND lease_token = $2`,
            [event.id, event.lease_token, delaySeconds, message.slice(0, 2000)],
          );
          this.logger.warn(`Event ${event.id} awaits retry: ${message}`);
          // A broker outage should not claim the entire backlog in one tick.
          break;
        }
      }
    } catch (error) {
      this.logger.error(
        `Outbox drain failed: ${error instanceof Error ? error.message : error}`,
      );
    } finally {
      this.running = false;
    }
  }

  private async claimOne(): Promise<ClaimedEvent | null> {
    const token = randomUUID();
    const rows: ClaimedEvent[] = await this.dataSource.query(
      `
      WITH due AS (
        SELECT id FROM ${this.outboxTable}
        WHERE ((status IN ('PENDING', 'RETRY_WAIT') AND next_attempt_at <= now())
          OR (status = 'PROCESSING' AND lease_until < now()))
        ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE ${this.outboxTable} event
      SET status = 'PROCESSING', attempt_count = attempt_count + 1,
          lease_token = $1, lease_until = now() + interval '30 seconds'
      FROM due WHERE event.id = due.id
      RETURNING event.id, event.payload, event.lease_token, event.attempt_count, ${this.routingKeyProjection}`,
      [token],
    );
    const records: ClaimedEvent[] =
      Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0] : rows;
    return records?.[0] ?? null;
  }

  private async publishConfirmed(event: ClaimedEvent): Promise<void> {
    const routingKey = event.routing_key ?? event.event_type;
    if (!routingKey || !this.supportedRoutingKeys.includes(routingKey)) {
      throw new Error('Unsupported outbox event type');
    }
    const host = process.env.RABBITMQ_HOST || 'localhost';
    const port = process.env.RABBITMQ_PORT || '5672';
    const user = process.env.RABBITMQ_USERNAME || 'admin';
    const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
    const connection = await connect(`amqp://${user}:${pass}@${host}:${port}`, {
      timeout: 5000,
    });
    let channel: ConfirmChannel | undefined;
    let confirmTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      channel = await connection.createConfirmChannel();
      await channel.assertExchange('vector.events', 'topic', { durable: true });
      let returned = false;
      channel.on('return', (message) => {
        if (message.properties.messageId === event.id) returned = true;
      });
      await Promise.race([
        new Promise<void>((resolve, reject) => {
          channel!.publish(
            'vector.events',
            routingKey,
            Buffer.from(JSON.stringify(event.payload)),
            {
              persistent: true,
              mandatory: true,
              contentType: 'application/json',
              messageId: event.id,
            },
            (error) => (error ? reject(error) : resolve()),
          );
        }),
        new Promise<never>((_, reject) =>
          confirmTimeout = setTimeout(
            () => reject(new Error('RabbitMQ confirm timeout')),
            10000,
          ),
        ),
      ]);
      if (returned)
        throw new Error(
          `RabbitMQ returned unroutable ${routingKey} event`,
        );
    } finally {
      clearTimeout(confirmTimeout);
      await channel?.close().catch(() => undefined);
      await connection.close().catch(() => undefined);
    }
  }
}
