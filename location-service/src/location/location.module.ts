import { Module } from '@nestjs/common';
import { LocationService } from './location.service';
import { LocationController } from './location.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { LocationHistory, LocationHistorySchema } from './schemas/location-history.schema';
import { RedisModule } from '../redis/redis.module';
import { LocationGateway } from './location.gateway';
import { LocationCron } from './location.cron';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: LocationHistory.name, schema: LocationHistorySchema }]),
    RedisModule,
  ],
  controllers: [LocationController],
  providers: [LocationService, LocationGateway, LocationCron],
  exports: [LocationService],
})
export class LocationModule {}
