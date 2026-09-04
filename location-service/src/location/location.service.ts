import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LocationHistory } from './schemas/location-history.schema';
import Redis from 'ioredis';

@Injectable()
export class LocationService {
  private readonly logger = new Logger(LocationService.name);
  private readonly DRIVERS_LOCATION_KEY = 'drivers:locations';
  private readonly DRIVERS_LAST_SEEN_KEY = 'drivers:last_seen';

  constructor(
    @InjectModel(LocationHistory.name) private locationHistoryModel: Model<LocationHistory>,
    @Inject('REDIS_CLIENT') private readonly redisClient: Redis,
  ) {}

  async updateLocation(driverId: string, longitude: number, latitude: number): Promise<void> {
    try {
      // 1. Update real-time location in Redis
      await this.redisClient.geoadd(this.DRIVERS_LOCATION_KEY, longitude, latitude, driverId);

      // 1b. Update last_seen timestamp in Redis Hash
      await this.redisClient.hset(this.DRIVERS_LAST_SEEN_KEY, driverId, Date.now().toString());

      // 2. Save history in MongoDB (can be optimized by batching later)
      const history = new this.locationHistoryModel({
        driverId,
        location: {
          type: 'Point',
          coordinates: [longitude, latitude],
        },
        timestamp: new Date(),
      });
      await history.save();
    } catch (error) {
      this.logger.error(`Failed to update location for driver ${driverId}`, error);
      throw error;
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
      const freshnessWindowMs = 60 * 1000;
      const nearestDrivers = [];

      for (const result of results as any[]) {
        const driverId = result[0] as string;
        const lastSeenRaw = await this.redisClient.hget(this.DRIVERS_LAST_SEEN_KEY, driverId);
        const lastSeenAt = lastSeenRaw ? Number.parseInt(lastSeenRaw, 10) : Number.NaN;

        if (!Number.isFinite(lastSeenAt) || now - lastSeenAt > freshnessWindowMs) {
          // A stale GEO member would otherwise look close forever after the
          // device disconnects. Remove both pieces of the transient state.
          await this.removeDriverCurrentLocation(driverId);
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

  async getDriverCurrentLocation(driverId: string): Promise<{
    driverId: string;
    longitude: number;
    latitude: number;
    lastSeenAt: string;
    ageSeconds: number;
  } | null> {
    const [positions, lastSeenRaw] = await Promise.all([
      this.redisClient.geopos(this.DRIVERS_LOCATION_KEY, driverId),
      this.redisClient.hget(this.DRIVERS_LAST_SEEN_KEY, driverId),
    ]);
    const coordinates = (positions as Array<[string, string] | null>)[0];
    const lastSeenAt = lastSeenRaw ? Number.parseInt(lastSeenRaw, 10) : Number.NaN;
    const now = Date.now();

    if (!coordinates || !Number.isFinite(lastSeenAt) || now - lastSeenAt > 60_000) {
      await this.removeDriverCurrentLocation(driverId);
      return null;
    }

    return {
      driverId,
      longitude: Number.parseFloat(coordinates[0]),
      latitude: Number.parseFloat(coordinates[1]),
      lastSeenAt: new Date(lastSeenAt).toISOString(),
      ageSeconds: Math.floor((now - lastSeenAt) / 1000),
    };
  }

  /**
   * Vi tri hien tai cua nhieu tai xe cung luc (dung cho ban do dispatcher —
   * can nap toan bo doi xe dang active ngay khi mo trang, khong the cho tung
   * lan cap nhat qua socket). Cung logic loc tuoi (60s) va don dep vi tri cu
   * nhu getDriverCurrentLocation, chi khac o cho goi Redis theo lo.
   */
  async getDriversCurrentLocations(driverIds: string[]): Promise<
    Array<{
      driverId: string;
      longitude: number;
      latitude: number;
      lastSeenAt: string;
      ageSeconds: number;
    }>
  > {
    if (driverIds.length === 0) return [];

    const [positions, lastSeenValues] = await Promise.all([
      this.redisClient.geopos(this.DRIVERS_LOCATION_KEY, ...driverIds),
      this.redisClient.hmget(this.DRIVERS_LAST_SEEN_KEY, ...driverIds),
    ]);

    const now = Date.now();
    const results: Array<{
      driverId: string;
      longitude: number;
      latitude: number;
      lastSeenAt: string;
      ageSeconds: number;
    }> = [];
    const staleDriverIds: string[] = [];

    driverIds.forEach((driverId, index) => {
      const coordinates = (positions as Array<[string, string] | null>)[index];
      const lastSeenRaw = lastSeenValues[index];
      const lastSeenAt = lastSeenRaw ? Number.parseInt(lastSeenRaw, 10) : Number.NaN;

      if (!coordinates || !Number.isFinite(lastSeenAt) || now - lastSeenAt > 60_000) {
        if (coordinates || lastSeenRaw) staleDriverIds.push(driverId);
        return;
      }

      results.push({
        driverId,
        longitude: Number.parseFloat(coordinates[0]),
        latitude: Number.parseFloat(coordinates[1]),
        lastSeenAt: new Date(lastSeenAt).toISOString(),
        ageSeconds: Math.floor((now - lastSeenAt) / 1000),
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

  async removeDriverCurrentLocation(driverId: string): Promise<void> {
    const pipeline = this.redisClient.multi();
    pipeline.zrem(this.DRIVERS_LOCATION_KEY, driverId);
    pipeline.hdel(this.DRIVERS_LAST_SEEN_KEY, driverId);
    await pipeline.exec();
  }
}
