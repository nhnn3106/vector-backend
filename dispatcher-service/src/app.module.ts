import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { Merchant } from './entities/merchant.entity';
import { DispatcherOrder } from './entities/dispatcher-order.entity';
import { ExternalHub } from './entities/external-hub.entity';
import { Zone } from './entities/zone.entity';
import { Manifest } from './entities/manifest.entity';
import { ManifestStop } from './entities/manifest-stop.entity';
import { ManifestAddonOffer } from './entities/manifest-addon-offer.entity';
import { DispatchController } from './dispatch/dispatch.controller';
import { DispatchService } from './dispatch/dispatch.service';
import { DispatchGateway } from './dispatch/dispatch.gateway';
import * as dotenv from 'dotenv';
dotenv.config();

const dbHost = process.env.DB_HOST || 'ep-quiet-resonance-azf0tqzl-pooler.c-3.ap-southeast-1.aws.neon.tech';
const dbPort = parseInt(process.env.DB_PORT || '5432', 10);
const dbUser = process.env.DB_USER || 'neondb_owner';
const dbPassword = process.env.DB_PASSWORD || 'npg_Ocum4YpVeP8o';
const dbName = process.env.DB_NAME || 'vector-fleet';
const isSsl = process.env.DB_SSL === 'true' || dbHost.includes('neon.tech');

import { ScheduleModule } from '@nestjs/schedule';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: dbHost,
      port: dbPort,
      username: dbUser,
      password: dbPassword,
      database: dbName,
      ssl: isSsl ? { rejectUnauthorized: false } : false,
      entities: [Merchant, DispatcherOrder, ExternalHub, Zone, Manifest, ManifestStop, ManifestAddonOffer],
      synchronize: true,
    }),
    TypeOrmModule.forFeature([Merchant, DispatcherOrder, ExternalHub, Zone, Manifest, ManifestStop, ManifestAddonOffer]),
  ],
  controllers: [AppController, DispatchController],
  providers: [AppService, DispatchService, DispatchGateway],
})
export class AppModule {}
