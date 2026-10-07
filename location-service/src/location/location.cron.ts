import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LocationService } from './location.service';
import { connect, ChannelModel, Channel } from 'amqplib';

const DRIVER_LOST_QUEUE = 'location_driver_lost_queue';
const DRIVER_LOST_CRITICAL_QUEUE = 'location_driver_lost_critical_queue';

function readMsEnv(name: string, defaultMs: number): number {
  const raw = process.env[name];
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultMs;
}

@Injectable()
export class LocationCron implements OnModuleDestroy {
  private readonly logger = new Logger(LocationCron.name);

  // Timeout threshold: 60 seconds by default. Overridable via env for local
  // testing (DRIVER_SOFT_TIMEOUT_MS) — never change the production default
  // here, set the env var in your local .env instead.
  private readonly TIMEOUT_MS = readMsEnv('DRIVER_SOFT_TIMEOUT_MS', 60 * 1000);
  // Suspected-accident threshold while BUSY: 5 minutes of total silence by
  // default. Independent of TIMEOUT_MS above — see
  // LocationService.DRIVERS_SILENCE_STARTED_KEY for why this can't just
  // reuse drivers:last_seen past the 60s mark. Overridable via
  // DRIVER_CRITICAL_TIMEOUT_MS for local testing, same caveat as above.
  private readonly CRITICAL_TIMEOUT_MS = readMsEnv('DRIVER_CRITICAL_TIMEOUT_MS', 5 * 60 * 1000);
  private readonly dispatcherUrl = process.env.DISPATCHER_SERVICE_URL || 'http://localhost:8086';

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

          // Stash lastSeen before it's wiped below — the hard timeout check
          // still needs it to measure total silence past this point.
          await this.locationService.markSilenceStarted(driverId, lastSeen);

          // Same idea for the last good fix: if this driver goes on to trip the
          // 5-minute hard timeout below, fleet-service needs a real pickup point
          // for the suspected-accident incident, not "no GPS was captured" —
          // capture it now, one query before removeDriverCurrentLocation wipes it.
          const lastKnown = await this.locationService.getRawCoordinates(driverId);
          if (lastKnown) {
            await this.locationService.markSilenceLocation(driverId, lastKnown.lat, lastKnown.lng);
          }

          // Remove both the heartbeat and GEO point. Keeping only the GEO
          // member would make an offline driver appear dispatchable forever.
          await this.locationService.removeDriverCurrentLocation(driverId);
        }
      }

      await this.handleCriticalDriverTimeout(now);
    } catch (error) {
      this.logger.error('Error checking driver timeouts', error);
    }
  }

  /**
   * Separate 5-minute tier on top of the 60s soft timeout above: if a driver
   * is still silent this long while BUSY, fleet-service should stop treating
   * it as "probably just a network blip" and open a suspected-accident
   * confirmation window. Reads its own silence-started tracker (not
   * drivers:last_seen, which the soft timeout already deleted by this point)
   * and is deduped so it fires once per silence episode.
   */
  private async handleCriticalDriverTimeout(now: number) {
    const silenceStartedAt = await this.locationService.getAllSilenceStartedAt();

    for (const [driverId, timestampStr] of Object.entries(silenceStartedAt)) {
      const silentSince = parseInt(timestampStr, 10);
      if (now - silentSince <= this.CRITICAL_TIMEOUT_MS) {
        continue;
      }
      const alreadyReported = await this.locationService.hasReportedAccidentSuspicion(driverId);
      if (alreadyReported) {
        continue;
      }

      // Đang ARRIVED ở điểm dừng = đang chờ/giao hàng (vd. chờ người nhận đủ
      // 5 phút trước khi báo giao thất bại), máy đứng yên nên GPS nền không
      // gửi — không phải tai nạn. Tài xế tự cập nhật điểm dừng sau lúc mất
      // GPS cũng là bằng chứng còn hoạt động: tính im lặng lại từ mốc đó.
      const activity = await this.fetchStopActivity(driverId);
      if (activity?.atStop) {
        this.logger.log(`Driver ${driverId} im lặng GPS nhưng đang ở điểm dừng — bỏ qua cảnh báo nghi tai nạn.`);
        continue;
      }
      const lastStopActionAt = activity?.lastStopActionAt ? Date.parse(activity.lastStopActionAt) : NaN;
      if (Number.isFinite(lastStopActionAt) && lastStopActionAt > silentSince) {
        await this.locationService.markSilenceStarted(driverId, lastStopActionAt);
        if (now - lastStopActionAt <= this.CRITICAL_TIMEOUT_MS) {
          continue;
        }
      }

      this.logger.warn(`Driver ${driverId} silent for over 5 minutes. Raising suspected-accident check.`);
      const lastKnown = await this.locationService.getSilenceLocation(driverId);
      await this.publishDriverConnectionLostCritical(driverId, lastKnown);
      await this.locationService.markAccidentSuspicionReported(driverId);
    }
  }

  /**
   * Hỏi dispatcher tài xế có đang ở điểm dừng không. Lỗi/không trả lời thì
   * trả null để vẫn mở cảnh báo nghi tai nạn như cũ (an toàn hơn bỏ sót).
   */
  private async fetchStopActivity(
    driverId: string,
  ): Promise<{ atStop: boolean; lastStopActionAt: string | null } | null> {
    try {
      const internalApiKey = process.env.INTERNAL_API_KEY;
      const response = await fetch(
        `${this.dispatcherUrl}/api/v1/internal/drivers/${encodeURIComponent(driverId)}/stop-activity`,
        {
          headers: internalApiKey ? { 'X-Internal-Api-Key': internalApiKey } : {},
          signal: AbortSignal.timeout(3_000),
        },
      );
      if (!response.ok) {
        this.logger.warn(`Không lấy được trạng thái điểm dừng của ${driverId} (HTTP ${response.status}).`);
        return null;
      }
      return (await response.json()) as { atStop: boolean; lastStopActionAt: string | null };
    } catch (error: any) {
      this.logger.warn(`Không lấy được trạng thái điểm dừng của ${driverId}: ${error.message}`);
      return null;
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

  /**
   * Same direct-queue convention as publishDriverConnectionLost above, separate
   * queue for the 5-minute tier. `lastKnown` is the driver's last good fix
   * before it went silent (see getRawCoordinates/markSilenceLocation above) —
   * null when this driver never sent one. fleet-service attaches it to the
   * suspected-accident incident it opens, so a confirmed accident can hand a
   * replacement driver a real pickup point instead of requiring manual
   * handoff every time (matches what a manual "Bao cao su co" report already
   * gets from the driver's live GPS).
   */
  private async publishDriverConnectionLostCritical(
    driverId: string,
    lastKnown: { lat: number; lng: number } | null,
  ): Promise<void> {
    const channel = await this.ensurePublisherChannel();
    if (!channel) {
      this.logger.warn(`Không publish được driver.connection.lost.critical cho ${driverId}: RabbitMQ publisher chưa sẵn sàng.`);
      return;
    }
    channel.sendToQueue(
      DRIVER_LOST_CRITICAL_QUEUE,
      Buffer.from(
        JSON.stringify({
          driverId,
          timestamp: new Date().toISOString(),
          lat: lastKnown?.lat ?? null,
          lng: lastKnown?.lng ?? null,
        }),
      ),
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
      await channel.assertQueue(DRIVER_LOST_CRITICAL_QUEUE, { durable: true });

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
