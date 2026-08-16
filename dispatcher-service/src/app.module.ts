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
import { DispatchController } from './dispatch/dispatch.controller';
import { DispatchService } from './dispatch/dispatch.service';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT || '5432'),
      username: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
      entities: [Merchant, DispatcherOrder, ExternalHub, Zone, Manifest, ManifestStop],
      synchronize: true, // Auto-create tables for dev
    }),
    TypeOrmModule.forFeature([Merchant, DispatcherOrder, ExternalHub, Zone, Manifest, ManifestStop]),
  ],
  controllers: [AppController, DispatchController],
  providers: [AppService, DispatchService],
})
export class AppModule {}
