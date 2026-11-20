import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  connect,
  ChannelModel,
  Channel,
  ConfirmChannel,
  Options,
} from 'amqplib';

const EXCHANGE = 'vector.events';
const RECONNECT_DELAY_MS = 5_000;
const DEFAULT_CONFIRM_TIMEOUT_MS = 10_000;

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
  /** Confirm channel dùng chung cho outbox, mở lười trên cùng kết nối với kênh thường. */
  private confirmChannel: ConfirmChannel | null = null;
  private confirmChannelInFlight: Promise<ConfirmChannel> | null = null;
  /** messageId đang chờ confirm → cờ "bị trả về" (unroutable), tách theo từng lời gọi. */
  private readonly pendingConfirms = new Map<string, { returned: boolean }>();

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
    const confirmChannel = this.confirmChannel;
    this.channel = null;
    this.connection = null;
    this.confirmChannel = null;

    try {
      if (confirmChannel) await confirmChannel.close();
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

  /**
   * Phát có xác nhận (outbox): mandatory + chờ broker confirm + phát hiện unroutable
   * theo messageId. Nhiều lời gọi song song dùng chung một confirm channel.
   * Ném lỗi khi thất bại để outbox xếp lịch thử lại.
   */
  async publishConfirmed(
    routingKey: string,
    payload: unknown,
    messageId: string,
    timeoutMs: number = DEFAULT_CONFIRM_TIMEOUT_MS,
  ): Promise<void> {
    const channel = await this.ensureConfirmChannel();
    const pending = { returned: false };
    this.pendingConfirms.set(messageId, pending);
    let confirmTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        new Promise<void>((resolve, reject) => {
          channel.publish(
            EXCHANGE,
            routingKey,
            Buffer.from(JSON.stringify(payload)),
            {
              persistent: true,
              mandatory: true,
              contentType: 'application/json',
              messageId,
            },
            (error) => (error ? reject(error) : resolve()),
          );
        }),
        new Promise<never>(
          (_, reject) =>
            (confirmTimeout = setTimeout(
              () => reject(new Error('RabbitMQ confirm timeout')),
              timeoutMs,
            )),
        ),
      ]);
      if (pending.returned) {
        throw new Error(`RabbitMQ returned unroutable ${routingKey} event`);
      }
    } catch (error) {
      // Timeout hoặc publish ném lỗi: trạng thái kênh không chắc chắn, bỏ để lần sau mở lại.
      if (
        error instanceof Error &&
        error.message === 'RabbitMQ confirm timeout'
      ) {
        this.discardConfirmChannel(channel);
      }
      throw error;
    } finally {
      clearTimeout(confirmTimeout);
      if (this.pendingConfirms.get(messageId) === pending) {
        this.pendingConfirms.delete(messageId);
      }
    }
  }

  private discardConfirmChannel(channel: ConfirmChannel): void {
    if (this.confirmChannel === channel) this.confirmChannel = null;
    channel.close().catch(() => undefined);
  }

  private async ensureConfirmChannel(): Promise<ConfirmChannel> {
    if (this.confirmChannel) return this.confirmChannel;
    const base = await this.ensureChannel();
    const connection = this.connection;
    if (!base || !connection) {
      throw new Error('RabbitMQ publisher is not connected');
    }
    // Đợi lần mở đang chạy (nếu có) để các lời gọi song song không mở nhiều kênh.
    const attempt =
      this.confirmChannelInFlight ??
      (this.confirmChannelInFlight = this.openConfirmChannel(connection));
    try {
      return await attempt;
    } finally {
      if (this.confirmChannelInFlight === attempt) {
        this.confirmChannelInFlight = null;
      }
    }
  }

  private async openConfirmChannel(
    connection: ChannelModel,
  ): Promise<ConfirmChannel> {
    const channel = await connection.createConfirmChannel();
    try {
      await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
    } catch (error) {
      await channel.close().catch(() => undefined);
      throw error;
    }
    if (this.isShuttingDown || this.connection !== connection) {
      await channel.close().catch(() => undefined);
      throw new Error('RabbitMQ publisher is not connected');
    }

    // Listener đăng ký đúng một lần cho mỗi kênh.
    channel.on('return', (message) => {
      const id = message.properties.messageId;
      const pending = typeof id === 'string' ? this.pendingConfirms.get(id) : undefined;
      if (pending) pending.returned = true;
    });
    channel.on('error', (error) => {
      this.logger.warn(
        `[DispatchService] RabbitMQ confirm channel error: ${error.message}`,
      );
    });
    channel.on('close', () => {
      if (this.confirmChannel === channel) this.confirmChannel = null;
    });

    this.confirmChannel = channel;
    return channel;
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
      // Giữ mốc 5s của outbox cũ: broker không trả lời thì không treo vòng xả.
      const connection = await connect(rmqUrl, { timeout: 5000 });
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

    const staleConfirmChannel = this.confirmChannel;
    this.connection = null;
    this.channel = null;
    this.confirmChannel = null;
    staleConfirmChannel?.close().catch(() => undefined);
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
