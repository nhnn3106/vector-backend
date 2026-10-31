import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { RedisModule } from '../redis/redis.module';
import { DriverAuthGuard } from '../dispatch/driver-auth.guard';
import { DemandController } from './demand.controller';
import { DemandService } from './demand.service';
import { InternalApiKeyGuard } from './internal-api-key.guard';

@Module({
  imports: [TypeOrmModule.forFeature([DispatcherOrder]), RedisModule],
  controllers: [DemandController],
  providers: [DemandService, DriverAuthGuard, InternalApiKeyGuard],
  exports: [DemandService],
})
export class DemandModule {}
