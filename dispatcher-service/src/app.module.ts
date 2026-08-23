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
import { DriverAuthGuard } from './dispatch/driver-auth.guard';
import * as dotenv from 'dotenv';
dotenv.config();

const dbHost = process.env.DB_HOST;
const dbPort = parseInt(process.env.DB_PORT || '5432', 10);
const dbUser = process.env.DB_USER;
const dbPassword = process.env.DB_PASSWORD;
const dbName = process.env.DB_NAME;
if (!dbHost || !dbUser || !dbPassword || !dbName) {
  throw new Error('DB_HOST, DB_USER, DB_PASSWORD and DB_NAME are required for dispatcher-service.');
}
const isSsl = process.env.DB_SSL === 'true' || dbHost.includes('neon.tech');
const synchronizeSchema = process.env.TYPEORM_SYNCHRONIZE !== 'false';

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
      synchronize: synchronizeSchema,
    }),
    TypeOrmModule.forFeature([Merchant, DispatcherOrder, ExternalHub, Zone, Manifest, ManifestStop, ManifestAddonOffer]),
  ],
  controllers: [AppController, DispatchController],
  providers: [AppService, DispatchService, DispatchGateway, DriverAuthGuard],
})
export class AppModule {}
