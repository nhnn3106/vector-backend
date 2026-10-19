import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LocationHistory } from './schemas/location-history.schema';
import Redis from 'ioredis';
import { connect, ChannelModel, Channel } from 'amqplib';

const DRIVER_LOCATION_RECOVERED_QUEUE = 'dispatcher.driver_location_recovered.queue';
/** fleet-service uses this same recovery signal to auto-clear NETWORK_ISSUE incidents. */
const FLEET_DRIVER_LOCATION_RECOVERED_QUEUE = 'fleet.driver_location_recovered.queue';

type DriverLocationSnapshot = {
  driverId: string;
  longitude: number;
  latitude: number;
  lastSeenAt: string;
  ageSeconds: number;
  isStale: boolean;
};

/** Nguồn của vị trí cuối: điểm GEO còn trong Redis, điểm cất lúc mất tín hiệu, hay lịch sử Mongo. */
export type LastKnownSource = 'LIVE' | 'SILENCE' | 'HISTORY';

export type LastKnownLocation = {
  driverId: string;
  latitude: number;
  longitude: number;
  recordedAt: string;
  ageSeconds: number;
  source: LastKnownSource;
};

@Injectable()
export class LocationService implements OnModuleDestroy {
  private readonly logger = new Logger(LocationService.name);
  private readonly DRIVERS_LOCATION_KEY = 'drivers:locations';
  private readonly DRIVERS_LAST_SEEN_KEY = 'drivers:last_seen';
  /**
   * The soft (60s) timeout wipes DRIVERS_LAST_SEEN_KEY for a driver so the
   * 30s cron doesn't keep re-publishing the same driver.connection.lost.
   * That means it can't be reused to measure the 5-minute hard timeout — this
   * hash stashes the lastSeen value at the moment the soft timeout fires, and
   * survives until the driver pings again or the hard timeout fires.
   */
  private readonly DRIVERS_SILENCE_STARTED_KEY = 'drivers:silence_started_at';
  /** Dedup set so the 5-minute hard timeout is only published once per silence episode. */
  private readonly DRIVERS_ACCIDENT_SUSPECTED_KEY = 'drivers:accident_suspected_reported';
  /**
   * The driver's last good fix, stashed at the same moment as
   * DRIVERS_SILENCE_STARTED_KEY (right before removeDriverCurrentLocation wipes
   * the live GEO point) so the 5-minute hard timeout can still hand a real
   * pickup point to the suspected-accident incident instead of none at all.
   */
  private readonly DRIVERS_SILENCE_LOCATION_KEY = 'drivers:silence_last_location';
  /** Only fresh positions may be used to select a driver for a new order. */
  private readonly dispatchFreshnessMs = 60_000;
  /** Retain the last successful GPS fix for tracking during a temporary outage. */
  private readonly lastKnownRetentionMs = 24 * 60 * 60 * 1000;

  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private publisherConnectionInFlight: Promise<Channel | null> | null = null;
  private isShuttingDown = false;

  constructor(
    @InjectModel(LocationHistory.name) private locationHistoryModel: Model<LocationHistory>,
    @Inject('REDIS_CLIENT') private readonly redisClient: Redis,
  ) {}

  async updateLocation(driverId: string, longitude: number, latitude: number): Promise<void> {
    try {
      // Read the previous fix BEFORE overwriting it, so we can tell whether
      // this ping is the moment the driver's location becomes dispatchable
      // again (was missing/stale, is now fresh) - Dispatcher's
      // WAITING_FOR_DRIVER queue only needs to hear about that transition,
      // not every single ping.
      const previousLastSeenRaw = await this.redisClient.hget(this.DRIVERS_LAST_SEEN_KEY, driverId);
      const previousLastSeenAt = previousLastSeenRaw ? Number.parseInt(previousLastSeenRaw, 10) : Number.NaN;
      const now = Date.now();
      const wasFresh =
        Number.isFinite(previousLastSeenAt) && now - previousLastSeenAt <= this.dispatchFreshnessMs;

      // 1. Update real-time location in Redis
      await this.redisClient.geoadd(this.DRIVERS_LOCATION_KEY, longitude, latitude, driverId);

      // 1b. Update last_seen timestamp in Redis Hash
      await this.redisClient.hset(this.DRIVERS_LAST_SEEN_KEY, driverId, now.toString());

      // The driver is pinging again — any silence episode being tracked for
      // the soft/hard timeouts is over. Fire-and-forget: must never delay
      // the location-ping response.
      this.redisClient
        .multi()
        .hdel(this.DRIVERS_SILENCE_STARTED_KEY, driverId)
        .hdel(this.DRIVERS_SILENCE_LOCATION_KEY, driverId)
        .srem(this.DRIVERS_ACCIDENT_SUSPECTED_KEY, driverId)
        .exec()
        .catch((error: any) =>
          this.logger.warn(`Could not clear silence tracking for ${driverId}: ${error.message}`),
        );

      // 2. Save history in MongoDB (can be optimized by batching later).
      // Fire-and-forget: a slow/unreachable MongoDB must never block the
      // real-time path — the gateway broadcasts driverLocation:${driverId}
      // right after updateLocation() resolves, so an awaited save() here
      // would silently swallow that broadcast (via the try/catch below)
      // every time Mongo has a hiccup, even though Redis already has the
      // fresh position. History is best-effort audit data, not part of the
      // real-time contract — same reasoning as the RabbitMQ publish below.
      const history = new this.locationHistoryModel({
        driverId,
        location: {
          type: 'Point',
          coordinates: [longitude, latitude],
        },
        timestamp: new Date(),
      });
      history.save().catch((error: any) =>
        this.logger.warn(`Could not persist location history for ${driverId}: ${error.message}`),
      );

      if (!wasFresh) {
        // Fire-and-forget: a slow/unavailable RabbitMQ must never delay the
        // location-ping response. Dispatcher's own 20s recovery tick is the
        // safety net if this publish is lost.
        this.publishDriverLocationRecovered(driverId).catch((error: any) =>
          this.logger.warn(
            `Could not publish driver.location.recovered for ${driverId}: ${error.message}`,
          ),
        );
      }
    } catch (error) {
      this.logger.error(`Failed to update location for driver ${driverId}`, error);
      throw error;
    }
  }

  private async publishDriverLocationRecovered(driverId: string): Promise<void> {
    const channel = await this.ensurePublisherChannel();
    if (!channel) {
      this.logger.warn(`Không publish được driver.location.recovered cho ${driverId}: RabbitMQ publisher chưa sẵn sàng.`);
      return;
    }
    const payload = Buffer.from(JSON.stringify({ driverId, timestamp: new Date().toISOString() }));
    // Two consumers, two direct queues (same convention as the driver-lost
    // signal): dispatcher-service retries WAITING_FOR_DRIVER orders,
    // fleet-service clears the NETWORK_ISSUE incident this driver's outage
    // may have opened.
    channel.sendToQueue(DRIVER_LOCATION_RECOVERED_QUEUE, payload, { persistent: true });
    channel.sendToQueue(FLEET_DRIVER_LOCATION_RECOVERED_QUEUE, payload, { persistent: true });
  }

  private async ensurePublisherChannel(): Promise<Channel | null> {
    if (this.channel) {
      return this.channel;
    }
    if (this.isShuttingDown) {
      return null;
    }

    const connectionAttempt =
      this.publisherConnectionInFlight ?? (this.publisherConnectionInFlight = this.connectRabbitPublisher());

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
      // Both consuming services declare these queues too (durable: true);
      // assert them here as well in case location-service starts first.
      await channel.assertQueue(DRIVER_LOCATION_RECOVERED_QUEUE, { durable: true });
      await channel.assertQueue(FLEET_DRIVER_LOCATION_RECOVERED_QUEUE, { durable: true });

      if (this.isShuttingDown) {
        await channel.close();
        await (connection as any).close();
        return null;
      }

      connection.on('error', (error) => {
        this.logger.warn(`[LocationService] RabbitMQ publisher connection error: ${error.message}`);
      });
      connection.on('close', () => this.invalidateRabbitPublisher(connection));
      channel.on('error', (error) => {
        this.logger.warn(`[LocationService] RabbitMQ publisher channel error: ${error.message}`);
      });
      channel.on('close', () => this.invalidateRabbitPublisher(connection, channel));

      this.connection = connection;
      this.channel = channel;
      this.logger.log('[LocationService] RabbitMQ publisher channel connected successfully.');
      return channel;
    } catch (error: any) {
      this.logger.warn(`[LocationService] Could not connect to RabbitMQ broker: ${error.message}`);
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

  async findNearestDrivers(longitude: number, latitude: number, radiusKm: number, count: number = 5): Promise<any[]> {
    try {
      // Redis GEO is the source of the current candidate set. A coordinate
      // without a recent heartbeat must never be returned as dispatchable.
      const results = await this.redisClient.georadius(
        this.DRIVERS_LOCATION_KEY,
        longitude,
        latitude,
        radiusKm,
        'km',
        'WITHCOORD',
        'WITHDIST',
        'ASC',
        'COUNT',
        count
      );

      const now = Date.now();
      const nearestDrivers = [];

      for (const result of results as any[]) {
        const driverId = result[0] as string;
        const lastSeenRaw = await this.redisClient.hget(this.DRIVERS_LAST_SEEN_KEY, driverId);
        const lastSeenAt = lastSeenRaw ? Number.parseInt(lastSeenRaw, 10) : Number.NaN;

        if (
          !Number.isFinite(lastSeenAt) ||
          now - lastSeenAt > this.dispatchFreshnessMs
        ) {
          // A stale coordinate must never be dispatchable, but it remains a
          // useful last-known point for the enterprise tracking screen. Only
          // discard it after the longer tracking-retention period.
          if (
            !Number.isFinite(lastSeenAt) ||
            now - lastSeenAt > this.lastKnownRetentionMs
          ) {
            await this.removeDriverCurrentLocation(driverId);
          }
          continue;
        }

        nearestDrivers.push({
          driverId,
          distanceKm: parseFloat(result[1]),
          longitude: parseFloat(result[2][0]),
          latitude: parseFloat(result[2][1]),
          lastSeenAt: new Date(lastSeenAt).toISOString(),
          ageSeconds: Math.floor((now - lastSeenAt) / 1000),
        });
      }

      return nearestDrivers;
    } catch (error) {
      this.logger.error(`Failed to find nearest drivers`, error);
      throw error;
    }
  }

  async getDriverCurrentLocation(
    driverId: string,
  ): Promise<DriverLocationSnapshot | null> {
    const [positions, lastSeenRaw] = await Promise.all([
      this.redisClient.geopos(this.DRIVERS_LOCATION_KEY, driverId),
      this.redisClient.hget(this.DRIVERS_LAST_SEEN_KEY, driverId),
    ]);
    const coordinates = (positions as Array<[string, string] | null>)[0];
    const lastSeenAt = lastSeenRaw ? Number.parseInt(lastSeenRaw, 10) : Number.NaN;
    const now = Date.now();

    if (!coordinates || !Number.isFinite(lastSeenAt)) {
      return null;
    }
    if (now - lastSeenAt > this.lastKnownRetentionMs) {
      await this.removeDriverCurrentLocation(driverId);
      return null;
    }

    return {
      driverId,
      longitude: Number.parseFloat(coordinates[0]),
      latitude: Number.parseFloat(coordinates[1]),
      lastSeenAt: new Date(lastSeenAt).toISOString(),
      ageSeconds: Math.floor((now - lastSeenAt) / 1000),
      isStale: now - lastSeenAt > this.dispatchFreshnessMs,
    };
  }

  /**
   * Vi tri hien tai cua nhieu tai xe cung luc (dung cho ban do dispatcher —
   * can nap toan bo doi xe dang active ngay khi mo trang, khong the cho tung
   * lan cap nhat qua socket). Du lieu qua 60 giay duoc tra ve dang stale de
   * theo doi last-known location, va chi bi don sau thoi han luu tru.
   */
  async getDriversCurrentLocations(
    driverIds: string[],
  ): Promise<DriverLocationSnapshot[]> {
    if (driverIds.length === 0) return [];

    const [positions, lastSeenValues] = await Promise.all([
      this.redisClient.geopos(this.DRIVERS_LOCATION_KEY, ...driverIds),
      this.redisClient.hmget(this.DRIVERS_LAST_SEEN_KEY, ...driverIds),
    ]);

    const now = Date.now();
    const results: DriverLocationSnapshot[] = [];
    const staleDriverIds: string[] = [];

    driverIds.forEach((driverId, index) => {
      const coordinates = (positions as Array<[string, string] | null>)[index];
      const lastSeenRaw = lastSeenValues[index];
      const lastSeenAt = lastSeenRaw ? Number.parseInt(lastSeenRaw, 10) : Number.NaN;

      if (!coordinates || !Number.isFinite(lastSeenAt)) {
        if (coordinates || lastSeenRaw) staleDriverIds.push(driverId);
        return;
      }
      if (now - lastSeenAt > this.lastKnownRetentionMs) {
        staleDriverIds.push(driverId);
        return;
      }

      results.push({
        driverId,
        longitude: Number.parseFloat(coordinates[0]),
        latitude: Number.parseFloat(coordinates[1]),
        lastSeenAt: new Date(lastSeenAt).toISOString(),
        ageSeconds: Math.floor((now - lastSeenAt) / 1000),
        isStale: now - lastSeenAt > this.dispatchFreshnessMs,
      });
    });

    if (staleDriverIds.length > 0) {
      await Promise.all(staleDriverIds.map((driverId) => this.removeDriverCurrentLocation(driverId)));
    }

    return results;
  }

  async getAllDriversLastSeen(): Promise<Record<string, string>> {
    return this.redisClient.hgetall(this.DRIVERS_LAST_SEEN_KEY);
  }

  /** Stash the lastSeen value the soft timeout is about to wipe, so the hard timeout can still measure total silence. */
  async markSilenceStarted(driverId: string, lastSeenAt: number): Promise<void> {
    await this.redisClient.hset(this.DRIVERS_SILENCE_STARTED_KEY, driverId, lastSeenAt.toString());
  }

  async getAllSilenceStartedAt(): Promise<Record<string, string>> {
    return this.redisClient.hgetall(this.DRIVERS_SILENCE_STARTED_KEY);
  }

  /** The driver's live GEO point right now, with no freshness check — call this only right before it gets wiped. */
  async getRawCoordinates(driverId: string): Promise<{ lat: number; lng: number } | null> {
    const positions = await this.redisClient.geopos(this.DRIVERS_LOCATION_KEY, driverId);
    const coordinates = (positions as Array<[string, string] | null>)[0];
    if (!coordinates) return null;
    return { lng: Number.parseFloat(coordinates[0]), lat: Number.parseFloat(coordinates[1]) };
  }

  /** Stash the last good fix alongside markSilenceStarted (see DRIVERS_SILENCE_LOCATION_KEY); skipped when no fix was ever recorded. */
  async markSilenceLocation(driverId: string, lat: number, lng: number): Promise<void> {
    await this.redisClient.hset(this.DRIVERS_SILENCE_LOCATION_KEY, driverId, JSON.stringify({ lat, lng }));
  }

  async getSilenceLocation(driverId: string): Promise<{ lat: number; lng: number } | null> {
    const raw = await this.redisClient.hget(this.DRIVERS_SILENCE_LOCATION_KEY, driverId);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return Number.isFinite(parsed?.lat) && Number.isFinite(parsed?.lng) ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Vị trí cuối cùng còn biết của tài xế, kể cả đã cũ — dùng khi tài xế báo
   * tai nạn / hỏng xe mà app không gửi kèm toạ độ, để tài xế thay vẫn biết
   * chỗ tới lấy hàng. Không dùng để chọn tài xế (đã có findNearestDrivers với
   * hạn 60 giây). Thứ tự: điểm GEO còn trong Redis → điểm cất lúc mất tín hiệu
   * (soft timeout đã xoá GEO) → bản ghi lịch sử mới nhất trong Mongo.
   * `maxAgeSeconds` loại vị trí quá cũ; trả null nếu không có gì dùng được.
   */
  async getLastKnownLocation(driverId: string, maxAgeSeconds?: number): Promise<LastKnownLocation | null> {
    const now = Date.now();
    const build = (lat: number, lng: number, recordedAtMs: number, source: LastKnownSource) => {
      const ageSeconds = Math.max(0, Math.floor((now - recordedAtMs) / 1000));
      if (maxAgeSeconds != null && ageSeconds > maxAgeSeconds) return null;
      return {
        driverId,
        latitude: lat,
        longitude: lng,
        recordedAt: new Date(recordedAtMs).toISOString(),
        ageSeconds,
        source,
      };
    };

    const [live, lastSeenRaw] = await Promise.all([
      this.getRawCoordinates(driverId),
      this.redisClient.hget(this.DRIVERS_LAST_SEEN_KEY, driverId),
    ]);
    const lastSeenAt = lastSeenRaw ? Number.parseInt(lastSeenRaw, 10) : Number.NaN;
    if (live && Number.isFinite(lastSeenAt)) {
      return build(live.lat, live.lng, lastSeenAt, 'LIVE');
    }

    const [silence, silenceStartedRaw] = await Promise.all([
      this.getSilenceLocation(driverId),
      this.redisClient.hget(this.DRIVERS_SILENCE_STARTED_KEY, driverId),
    ]);
    const silenceStartedAt = silenceStartedRaw ? Number.parseInt(silenceStartedRaw, 10) : Number.NaN;
    if (silence && Number.isFinite(silenceStartedAt)) {
      return build(silence.lat, silence.lng, silenceStartedAt, 'SILENCE');
    }

    try {
      const latest: any = await this.locationHistoryModel
        .findOne({ driverId })
        .sort({ timestamp: -1 })
        .lean()
        .exec();
      const coordinates = latest?.location?.coordinates;
      const recordedAt = latest?.timestamp ? new Date(latest.timestamp).getTime() : Number.NaN;
      if (Array.isArray(coordinates) && coordinates.length === 2 && Number.isFinite(recordedAt)) {
        return build(Number(coordinates[1]), Number(coordinates[0]), recordedAt, 'HISTORY');
      }
    } catch (error: any) {
      this.logger.warn(`Could not read location history for ${driverId}: ${error.message}`);
    }
    return null;
  }

  async hasReportedAccidentSuspicion(driverId: string): Promise<boolean> {
    const result = await this.redisClient.sismember(this.DRIVERS_ACCIDENT_SUSPECTED_KEY, driverId);
    return result === 1;
  }

  async markAccidentSuspicionReported(driverId: string): Promise<void> {
    await this.redisClient.sadd(this.DRIVERS_ACCIDENT_SUSPECTED_KEY, driverId);
  }

  async removeDriverCurrentLocation(driverId: string): Promise<void> {
    const pipeline = this.redisClient.multi();
    pipeline.zrem(this.DRIVERS_LOCATION_KEY, driverId);
    pipeline.hdel(this.DRIVERS_LAST_SEEN_KEY, driverId);
    await pipeline.exec();
  }
}
