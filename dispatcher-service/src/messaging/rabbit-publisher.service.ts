import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { connect, ChannelModel, Channel, Options } from 'amqplib';

const EXCHANGE = 'vector.events';
const RECONNECT_DELAY_MS = 5_000;

/**
 * Cổng phát event RabbitMQ duy nhất của dispatcher-service (Adapter).
 * Trước đây DispatchService, các publisher outbox và AppService mỗi nơi tự mở
 * kết nối; giờ cùng dùng một provider singleton.
 */
@Injectable()
export class RabbitPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitPublisher.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private connectionInFlight: Promise<Channel | null> | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;

  async onModuleInit(): Promise<void> {
    await this.ensureChannel();
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const channel = this.channel;
    const connection = this.connection;
    this.channel = null;
    this.connection = null;

    try {
      if (channel) await channel.close();
      if (connection) await (connection as any).close();
    } catch {
      // ignore shutdown errors
    }
  }

  /**
   * Phát lên exchange `vector.events` qua kênh thường (không confirm).
   * Trả false khi chưa có kênh hoặc publish ném lỗi; không bao giờ ném.
   */
  async publish(
    routingKey: string,
    payload: unknown,
    options?: Options.Publish,
  ): Promise<boolean> {
    const channel = await this.ensureChannel();
    if (!channel) return false;
    try {
      const content = Buffer.from(JSON.stringify(payload));
      if (options) {
        channel.publish(EXCHANGE, routingKey, content, options);
      } else {
        channel.publish(EXCHANGE, routingKey, content);
      }
      return true;
    } catch (error: any) {
      this.logger.error(
        `Failed to publish ${routingKey}: ${error?.message ?? error}`,
      );
      return false;
    }
  }

  private async ensureChannel(): Promise<Channel | null> {
    if (this.channel) {
      return this.channel;
    }
    if (this.isShuttingDown) {
      return null;
    }

    const connectionAttempt =
      this.connectionInFlight ?? (this.connectionInFlight = this.connectChannel());

    try {
      return await connectionAttempt;
    } finally {
      if (this.connectionInFlight === connectionAttempt) {
        this.connectionInFlight = null;
      }
    }
  }

  private async connectChannel(): Promise<Channel | null> {
    try {
      const host = process.env.RABBITMQ_HOST || 'localhost';
      const port = process.env.RABBITMQ_PORT || '5672';
      const user = process.env.RABBITMQ_USERNAME || 'admin';
      const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
      const rmqUrl = `amqp://${user}:${pass}@${host}:${port}`;
      const connection = await connect(rmqUrl);
      const channel = await connection.createChannel();

      if (this.isShuttingDown) {
        await channel.close();
        await (connection as any).close();
        return null;
      }

      connection.on('error', (error) => {
        this.logger.warn(
          `[DispatchService] RabbitMQ publisher connection error: ${error.message}`,
        );
      });
      connection.on('close', () => this.invalidate(connection));
      channel.on('error', (error) => {
        this.logger.warn(
          `[DispatchService] RabbitMQ publisher channel error: ${error.message}`,
        );
      });
      channel.on('close', () => this.invalidate(connection, channel));

      this.connection = connection;
      this.channel = channel;
      this.logger.log(
        '[DispatchService] RabbitMQ publisher channel connected successfully.',
      );
      return channel;
    } catch (error: any) {
      this.logger.warn(
        `[DispatchService] Could not connect to RabbitMQ broker: ${error.message}`,
      );
      this.scheduleReconnect();
      return null;
    }
  }

  private invalidate(connection: ChannelModel, channel?: Channel): void {
    if (
      this.connection !== connection ||
      (channel && this.channel !== channel)
    ) {
      return;
    }

    this.connection = null;
    this.channel = null;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.channel || this.reconnectTimer) {
      return;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureChannel();
    }, RECONNECT_DELAY_MS);
    // Không giữ tiến trình sống chỉ vì timer thử lại (vd. Jest không thoát được khi không có RabbitMQ).
    this.reconnectTimer.unref?.();
  }
}
