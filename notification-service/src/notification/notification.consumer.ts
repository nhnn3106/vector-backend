import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { connect, ChannelModel, Channel, ConsumeMessage } from 'amqplib';
import { NOTIFICATION_HANDLERS, NotificationHandler } from './handlers/notification-handler';

const EXCHANGE = 'vector.events';
const QUEUE = 'notification.events.queue';
const DEAD_LETTER_EXCHANGE = 'notification.events.dlx';
const DEAD_LETTER_QUEUE = 'notification.events.dlq';

/**
 * Consumer thu cong qua amqplib: tu khai bao exchange topic va bind nhieu
 * routing key, thay vi dung Transport.RMQ (chi phu hop voi 1 hang doi rieng).
 * Nghiệp vụ từng sự kiện nằm ở các NotificationHandler; consumer chỉ tra bảng
 * routingKey → handler và danh sách routing key để bind lấy từ chính bảng đó.
 */
@Injectable()
export class NotificationConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationConsumer.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private readonly handlersByKey = new Map<string, NotificationHandler>();

  constructor(@Inject(NOTIFICATION_HANDLERS) handlers: NotificationHandler[]) {
    for (const handler of handlers) {
      for (const key of handler.routingKeys) {
        if (this.handlersByKey.has(key)) {
          throw new Error(`Routing key "${key}" được đăng ký cho nhiều hơn một NotificationHandler.`);
        }
        this.handlersByKey.set(key, handler);
      }
    }
  }

  private get routingKeys(): string[] {
    return [...this.handlersByKey.keys()];
  }

  async onModuleInit(): Promise<void> {
    await this.connectAndConsume();
  }

  private async connectAndConsume(): Promise<void> {
    try {
      const url = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
      const connection = await connect(url);
      const channel = await connection.createChannel();
      await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
      await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'direct', { durable: true });
      await channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
      await channel.bindQueue(DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, DEAD_LETTER_QUEUE);
      // Keep the existing durable queue declaration compatible with deployed
      // environments. Failed messages are republished to the DLQ explicitly.
      await channel.assertQueue(QUEUE, { durable: true });
      await Promise.all(this.routingKeys.map((key) => channel.bindQueue(QUEUE, EXCHANGE, key)));

      connection.on('error', (error) => this.logger.warn(`RabbitMQ connection error: ${error.message}`));
      connection.on('close', () => {
        this.connection = null;
        this.channel = null;
        this.logger.warn('RabbitMQ connection closed, retrying in 5s.');
        setTimeout(() => this.connectAndConsume(), 5_000);
      });

      this.connection = connection;
      this.channel = channel;

      await channel.consume(QUEUE, (message) => this.handleMessage(channel, message), { noAck: false });
      this.logger.log(`Listening on "${QUEUE}" for [${this.routingKeys.join(', ')}]`);
    } catch (error: any) {
      this.logger.warn(`Could not connect to RabbitMQ: ${error.message}. Retrying in 5s.`);
      setTimeout(() => this.connectAndConsume(), 5_000);
    }
  }

  private async handleMessage(channel: Channel, message: ConsumeMessage | null): Promise<void> {
    if (!message) {
      return;
    }
    try {
      const routingKey = message.fields.routingKey;
      const payload = JSON.parse(message.content.toString('utf8'));
      await this.dispatch(routingKey, payload);
      channel.ack(message);
    } catch (error: any) {
      this.logger.warn(`Failed to process event: ${error.message}`);
      channel.publish(DEAD_LETTER_EXCHANGE, DEAD_LETTER_QUEUE, message.content, {
        persistent: true,
        contentType: message.properties.contentType || 'application/json',
        headers: {
          ...message.properties.headers,
          'x-original-routing-key': message.fields.routingKey,
          'x-error-message': error.message,
        },
      });
      channel.ack(message);
    }
  }

  private async dispatch(routingKey: string, payload: any): Promise<void> {
    const handler = this.handlersByKey.get(routingKey);
    if (!handler) {
      this.logger.warn(`No handler for routing key "${routingKey}".`);
      return;
    }
    await handler.handle(payload);
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }
}
