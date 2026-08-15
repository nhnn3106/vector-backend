import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LocationHistory } from './schemas/location-history.schema';
import Redis from 'ioredis';

@Injectable()
export class LocationService {
  private readonly logger = new Logger(LocationService.name);
  private readonly DRIVERS_LOCATION_KEY = 'drivers:locations';

  constructor(
    @InjectModel(LocationHistory.name) private locationHistoryModel: Model<LocationHistory>,
    @Inject('REDIS_CLIENT') private readonly redisClient: Redis,
  ) {}

  async updateLocation(driverId: number, longitude: number, latitude: number): Promise<void> {
    try {
      // 1. Update real-time location in Redis
      await this.redisClient.geoadd(this.DRIVERS_LOCATION_KEY, longitude, latitude, driverId.toString());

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
      // Return driver IDs and their coordinates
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

      return results.map((result: any) => ({
        driverId: parseInt(result[0]),
        distanceKm: parseFloat(result[1]),
        longitude: parseFloat(result[2][0]),
        latitude: parseFloat(result[2][1]),
      }));
    } catch (error) {
      this.logger.error(`Failed to find nearest drivers`, error);
      throw error;
    }
  }
}
