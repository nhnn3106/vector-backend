import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { connect, ChannelModel, Channel } from 'amqplib';

const EXCHANGE = 'vector.events';

/** Publisher toi thieu cho exchange topic dung chung, cung ket noi lazy nhu dispatcher-service. */
@Injectable()
export class RabbitmqPublisherService implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitmqPublisherService.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private connecting: Promise<Channel | null> | null = null;

  async publish(routingKey: string, payload: unknown): Promise<void> {
    const channel = await this.ensureChannel();
    if (!channel) {
      this.logger.warn(`Skipped publishing ${routingKey}: RabbitMQ is unavailable.`);
      return;
    }
    try {
      channel.publish(EXCHANGE, routingKey, Buffer.from(JSON.stringify(payload)));
    } catch (error: any) {
      this.logger.warn(`Failed to publish ${routingKey}: ${error.message}`);
    }
  }

  private async ensureChannel(): Promise<Channel | null> {
    if (this.channel) {
      return this.channel;
    }
    if (!this.connecting) {
      this.connecting = this.connectAndAssert().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  private async connectAndAssert(): Promise<Channel | null> {
    try {
      const url = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
      const connection = await connect(url);
      const channel = await connection.createChannel();
      await channel.assertExchange(EXCHANGE, 'topic', { durable: true });

      connection.on('error', (error) => this.logger.warn(`RabbitMQ connection error: ${error.message}`));
      connection.on('close', () => this.invalidate(connection));
      channel.on('error', (error) => this.logger.warn(`RabbitMQ channel error: ${error.message}`));
      channel.on('close', () => this.invalidate(connection, channel));

      this.connection = connection;
      this.channel = channel;
      return channel;
    } catch (error: any) {
      this.logger.warn(`Could not connect to RabbitMQ: ${error.message}`);
      return null;
    }
  }

  private invalidate(connection: ChannelModel, channel?: Channel): void {
    if (this.connection === connection) {
      this.connection = null;
    }
    if (!channel || this.channel === channel) {
      this.channel = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }
}
