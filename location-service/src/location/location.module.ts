import { Module } from '@nestjs/common';
import { LocationService } from './location.service';
import { LocationController } from './location.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { LocationHistory, LocationHistorySchema } from './schemas/location-history.schema';
import { RedisModule } from '../redis/redis.module';
import { LocationGateway } from './location.gateway';
import { LocationCron } from './location.cron';
import { ClientsModule, Transport } from '@nestjs/microservices';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: LocationHistory.name, schema: LocationHistorySchema }]),
    RedisModule,
    ClientsModule.register([
      {
        name: 'RABBITMQ_SERVICE',
        transport: Transport.RMQ,
        options: {
          urls: [process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672'],
          queue: 'location_driver_lost_queue',
          queueOptions: {
            durable: true,
          },
        },
      },
    ]),
  ],
  controllers: [LocationController],
  providers: [LocationService, LocationGateway, LocationCron],
  exports: [LocationService],
})
export class LocationModule {}
