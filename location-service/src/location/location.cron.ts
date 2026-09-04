import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LocationService } from './location.service';
import { connect, ChannelModel, Channel } from 'amqplib';

const DRIVER_LOST_QUEUE = 'location_driver_lost_queue';

@Injectable()
export class LocationCron implements OnModuleDestroy {
  private readonly logger = new Logger(LocationCron.name);

  // Timeout threshold: 60 seconds (for testing, easily adjustable)
  private readonly TIMEOUT_MS = 60 * 1000;

  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private publisherConnectionInFlight: Promise<Channel | null> | null = null;
  private isShuttingDown = false;

  constructor(private readonly locationService: LocationService) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async handleDriverTimeout() {
    try {
      const driversLastSeen = await this.locationService.getAllDriversLastSeen();
      const now = Date.now();

      for (const [driverId, timestampStr] of Object.entries(driversLastSeen)) {
        const lastSeen = parseInt(timestampStr, 10);
        if (now - lastSeen > this.TIMEOUT_MS) {
          this.logger.warn(`Driver ${driverId} timed out. Last seen: ${new Date(lastSeen).toISOString()}`);

          await this.publishDriverConnectionLost(driverId);

          // Remove both the heartbeat and GEO point. Keeping only the GEO
          // member would make an offline driver appear dispatchable forever.
          await this.locationService.removeDriverCurrentLocation(driverId);
        }
      }
    } catch (error) {
      this.logger.error('Error checking driver timeouts', error);
    }
  }

  /**
   * fleet-service (Spring, Jackson) doc queue nay bang mot POJO phang
   * {driverId, timestamp}. KHONG dung ClientProxy.emit() cua
   * @nestjs/microservices - no boc payload trong envelope {pattern, data}
   * ma Jackson khong biet, khien moi message bi reject (Unrecognized field
   * "pattern"). Publish thang bang amqplib giong dispatch.service.ts.
   */
  private async publishDriverConnectionLost(driverId: string): Promise<void> {
    const channel = await this.ensurePublisherChannel();
    if (!channel) {
      this.logger.warn(`Không publish được driver.connection.lost cho ${driverId}: RabbitMQ publisher chưa sẵn sàng.`);
      return;
    }
    channel.sendToQueue(
      DRIVER_LOST_QUEUE,
      Buffer.from(JSON.stringify({ driverId, timestamp: new Date().toISOString() })),
      { persistent: true },
    );
  }

  private async ensurePublisherChannel(): Promise<Channel | null> {
    if (this.channel) {
      return this.channel;
    }
    if (this.isShuttingDown) {
      return null;
    }

    const connectionAttempt = this.publisherConnectionInFlight
      ?? (this.publisherConnectionInFlight = this.connectRabbitPublisher());

    try {
      return await connectionAttempt;
    } finally {
      if (this.publisherConnectionInFlight === connectionAttempt) {
        this.publisherConnectionInFlight = null;
      }
    }
  }

  private async connectRabbitPublisher(): Promise<Channel | null> {
    try {
      const host = process.env.RABBITMQ_HOST || 'localhost';
      const port = process.env.RABBITMQ_PORT || '5672';
      const user = process.env.RABBITMQ_USERNAME || 'admin';
      const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
      const rmqUrl = `amqp://${user}:${pass}@${host}:${port}`;
      const connection = await connect(rmqUrl);
      const channel = await connection.createChannel();
      // Idempotent: fleet-service da khai bao queue nay (durable: true), assert
      // lai o day chi de an toan neu location-service khoi dong truoc.
      await channel.assertQueue(DRIVER_LOST_QUEUE, { durable: true });

      if (this.isShuttingDown) {
        await channel.close();
        await (connection as any).close();
        return null;
      }

      connection.on('error', (error) => {
        this.logger.warn(`[LocationCron] RabbitMQ publisher connection error: ${error.message}`);
      });
      connection.on('close', () => this.invalidateRabbitPublisher(connection));
      channel.on('error', (error) => {
        this.logger.warn(`[LocationCron] RabbitMQ publisher channel error: ${error.message}`);
      });
      channel.on('close', () => this.invalidateRabbitPublisher(connection, channel));

      this.connection = connection;
      this.channel = channel;
      this.logger.log('[LocationCron] RabbitMQ publisher channel connected successfully.');
      return channel;
    } catch (error: any) {
      this.logger.warn(`[LocationCron] Could not connect to RabbitMQ broker: ${error.message}`);
      return null;
    }
  }

  private invalidateRabbitPublisher(connection: ChannelModel, channel?: Channel): void {
    if (this.connection !== connection || (channel && this.channel !== channel)) {
      return;
    }
    this.connection = null;
    this.channel = null;
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    try {
      await this.channel?.close();
      await (this.connection as any)?.close();
    } catch {
      // Best-effort cleanup on shutdown.
    }
  }
}
