import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { connect, ChannelModel, Channel, ConsumeMessage } from 'amqplib';
import { NotificationService } from './notification.service';
import { NotificationGateway } from './notification.gateway';

const EXCHANGE = 'vector.events';
const QUEUE = 'notification.events.queue';
const ROUTING_KEYS = [
  'driver.assigned',
  'manifest.created',
  'manifest.completed',
  'chat.message.created',
  'order.status.changed',
  'wallet.transaction.recorded',
];

/**
 * Consumer thu cong qua amqplib: tu khai bao exchange topic va bind nhieu
 * routing key, thay vi dung Transport.RMQ (chi phu hop voi 1 hang doi rieng).
 */
@Injectable()
export class NotificationConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationConsumer.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private readonly driverUserIdCache = new Map<string, string>();

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.connectAndConsume();
  }

  private async connectAndConsume(): Promise<void> {
    try {
      const url = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
      const connection = await connect(url);
      const channel = await connection.createChannel();
      await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
      await channel.assertQueue(QUEUE, { durable: true });
      await Promise.all(ROUTING_KEYS.map((key) => channel.bindQueue(QUEUE, EXCHANGE, key)));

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
      this.logger.log(`Listening on "${QUEUE}" for [${ROUTING_KEYS.join(', ')}]`);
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
      channel.nack(message, false, false);
    }
  }

  private async dispatch(routingKey: string, payload: any): Promise<void> {
    switch (routingKey) {
      case 'driver.assigned':
        await this.notifyDriver(payload.driverId, {
          title: 'Đơn hàng mới',
          body: `Bạn vừa được gán đơn ${payload.orderCode || payload.orderId}.`,
          type: 'DRIVER_ASSIGNED',
          data: { orderId: payload.orderId, manifestId: payload.manifestId },
        });
        return;
      case 'manifest.created':
        await this.notifyDriver(payload.driverId, {
          title: 'Chuyến hàng mới',
          body: `Bạn có chuyến hàng mới với ${payload.totalOrders ?? ''} đơn.`,
          type: 'MANIFEST_CREATED',
          data: { manifestId: payload.manifestId },
        });
        return;
      case 'manifest.completed':
        await this.notifyDriver(payload.driverId, {
          title: 'Chuyến hàng hoàn thành',
          body: 'Chuyến hàng của bạn đã hoàn thành.',
          type: 'MANIFEST_COMPLETED',
          data: { manifestId: payload.manifestId },
        });
        return;
      case 'order.status.changed':
        // order-service dùng thẳng UUID người dùng IAM làm customerId, nên
        // không cần tra cứu chéo service nào khác như driver.assigned.
        if (!payload.customerId) {
          return;
        }
        await this.notificationService.createAndNotify({
          userId: payload.customerId,
          title: 'Cập nhật đơn hàng',
          body: payload.description || `Đơn hàng ${payload.orderCode || payload.orderId} có cập nhật mới.`,
          type: 'ORDER_STATUS_CHANGED',
          data: { orderId: payload.orderId, orderCode: payload.orderCode, status: payload.status },
        }).then((notification) => this.notificationGateway.notifyUser(payload.customerId, notification));
        return;
      case 'chat.message.created':
        await this.notificationService.createAndNotify({
          userId: payload.recipientId,
          title: 'Tin nhắn mới',
          body: payload.content,
          type: 'CHAT_MESSAGE',
          data: { orderId: payload.orderId, senderId: payload.senderId },
        }).then((notification) => this.notificationGateway.notifyUser(payload.recipientId, notification));
        return;
      case 'wallet.transaction.recorded':
        // payment-service da tu tinh san title/body (biet ro y nghia tung loai
        // but toan), o day chi truyen thang xuong, giong cach order-service lam
        // voi "description" o case order.status.changed.
        if (!payload.userId) {
          return;
        }
        await this.notificationService.createAndNotify({
          userId: payload.userId,
          title: payload.title || 'Biến động số dư ví',
          body: payload.body || '',
          type: 'WALLET_TRANSACTION',
          data: {
            transactionId: payload.transactionId,
            transactionType: payload.transactionType,
            amount: payload.amount,
            isCredit: payload.isCredit,
          },
        }).then((notification) => this.notificationGateway.notifyUser(payload.userId, notification));
        return;
      default:
        this.logger.warn(`No handler for routing key "${routingKey}".`);
    }
  }

  private async notifyDriver(
    driverId: string | undefined,
    content: { title: string; body: string; type: string; data?: Record<string, unknown> },
  ): Promise<void> {
    if (!driverId) {
      return;
    }
    const userId = await this.resolveDriverUserId(driverId);
    if (!userId) {
      this.logger.warn(`Could not resolve userId for driver ${driverId}.`);
      return;
    }
    const notification = await this.notificationService.createAndNotify({ userId, ...content });
    this.notificationGateway.notifyUser(userId, notification);
  }

  private async resolveDriverUserId(driverId: string): Promise<string | undefined> {
    const cached = this.driverUserIdCache.get(driverId);
    if (cached) {
      return cached;
    }
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    try {
      const response = await fetch(`${fleetUrl}/api/v1/drivers/${encodeURIComponent(driverId)}`, {
        headers: process.env.INTERNAL_API_KEY ? { 'X-Internal-Api-Key': process.env.INTERNAL_API_KEY } : {},
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return undefined;
      }
      const payload = (await response.json()) as { userId?: string; data?: { userId?: string } };
      const userId = payload.data?.userId ?? payload.userId;
      if (userId) {
        this.driverUserIdCache.set(driverId, userId);
      }
      return userId;
    } catch (error: any) {
      this.logger.warn(`Could not resolve driver ${driverId}: ${error.message}`);
      return undefined;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }
}
