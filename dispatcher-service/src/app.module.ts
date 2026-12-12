import { APP_INTERCEPTOR } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { DataSourceOptions } from 'typeorm';
import { bootstrapDataSource } from './database/fresh-db-bootstrap';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { Merchant } from './entities/merchant.entity';
import { DispatcherOrder } from './entities/dispatcher-order.entity';
import { ExternalHub } from './entities/external-hub.entity';
import { Zone } from './entities/zone.entity';
import { Manifest } from './entities/manifest.entity';
import { ManifestStop } from './entities/manifest-stop.entity';
import { ManifestAddonOffer } from './entities/manifest-addon-offer.entity';
import { ArrivalExceptionRequest } from './entities/arrival-exception-request.entity';
import { ManifestStopPackageNamesSubscriber } from './entities/manifest-stop-package-names.subscriber';
import { ManifestStopCodAmountSubscriber } from './entities/manifest-stop-cod-amount.subscriber';
import { ManifestStopCodAmount1760000000008 } from './migrations/1760000000008-ManifestStopCodAmount';
import { ManifestStopMissingUnits1760000000009 } from './migrations/1760000000009-ManifestStopMissingUnits';
import { DispatchController } from './dispatch/dispatch.controller';
import { DispatchService } from './dispatch/dispatch.service';
import { AgentApprovalService } from './dispatch/agent-approval.service';
import { AgentMultiVehicleApprovalService } from './dispatch/agent-multi-vehicle-approval.service';
import { DispatchGateway } from './dispatch/dispatch.gateway';
import { DriverAuthGuard } from './dispatch/driver-auth.guard';
import { ManifestListAuthGuard } from './dispatch/manifest-list-auth.guard';
import { DriverManifestListCache } from './dispatch/driver-manifest-list.cache';
import { DriverManifestListInvalidationInterceptor } from './dispatch/driver-manifest-list-invalidation.interceptor';
import { ManifestEtaService } from './dispatch/manifest-eta.service';
import { ManifestViewerAuthGuard } from './dispatch/manifest-viewer-auth.guard';
import { ArrivalGeofenceService } from './dispatch/arrival-geofence.service';
import { StopStatusEventOutboxService } from './dispatch/stop-status-event-outbox.service';
import { StopStatusEventPublisher } from './dispatch/stop-status-event-publisher.service';
import { StopStatusEventOutbox1760000000000 } from './migrations/1760000000000-StopStatusEventOutbox';
import { ArrivalExceptionRequest1760000000001 } from './migrations/1760000000001-ArrivalExceptionRequest';
import { EscrowAcceptanceOperation } from './entities/escrow-acceptance-operation.entity';
import { EscrowAcceptanceOperations1760000000002 } from './migrations/1760000000002-EscrowAcceptanceOperations';
import { AssignmentEventPublisher } from './dispatch/assignment-event-publisher.service';
import { AssignmentEventOutbox1760000000003 } from './migrations/1760000000003-AssignmentEventOutbox';
import { AgentApprovalReceipts1760000000004 } from './migrations/1760000000004-AgentApprovalReceipts';
import { RejectionWarningController } from './dispatch/cascading-rejection/rejection-warning.controller';
import { DispatchOfferOutcomes1760000000005 } from './migrations/1760000000005-DispatchOfferOutcomes';
import { DispatchRejectionWarnings1760000000006 } from './migrations/1760000000006-DispatchRejectionWarnings';
import { AgentApprovalReceiptParts1760000000007 } from './migrations/1760000000007-AgentApprovalReceiptParts';
import { RabbitPublisher } from './messaging/rabbit-publisher.service';
import { RedisModule } from './redis/redis.module';
import { DemandModule } from './demand/demand.module';
import { AgentModule } from './agent/host/agent.module';
import * as dotenv from 'dotenv';
dotenv.config();

const dbHost = process.env.DB_HOST;
const dbPort = parseInt(process.env.DB_PORT || '5432', 10);
const dbUser = process.env.DB_USER;
const dbPassword = process.env.DB_PASSWORD;
const dbName = process.env.DB_NAME;
if (!dbHost || !dbUser || !dbPassword || !dbName) {
  throw new Error(
    'DB_HOST, DB_USER, DB_PASSWORD and DB_NAME are required for dispatcher-service.',
  );
}
const isSsl = process.env.DB_SSL === 'true' || dbHost.includes('neon.tech');
const synchronizeSchema = process.env.TYPEORM_SYNCHRONIZE !== 'false';
const readPositiveIntegerEnv = (name: string, fallback: number): number => {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const dbConnectTimeoutMs = readPositiveIntegerEnv(
  'DB_CONNECT_TIMEOUT_MS',
  10_000,
);
const dbPoolSize = readPositiveIntegerEnv('DB_POOL_SIZE', 10);
const dbIdleTimeoutMs = readPositiveIntegerEnv('DB_IDLE_TIMEOUT_MS', 30_000);
const dbRetryAttempts = readPositiveIntegerEnv('DB_RETRY_ATTEMPTS', 20);
const dbRetryDelayMs = readPositiveIntegerEnv('DB_RETRY_DELAY_MS', 5_000);

import { ScheduleModule } from '@nestjs/schedule';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        host: dbHost,
        port: dbPort,
        username: dbUser,
        password: dbPassword,
        database: dbName,
        ssl: isSsl ? { rejectUnauthorized: false } : false,
        entities: [
          Merchant,
          DispatcherOrder,
          ExternalHub,
          Zone,
          Manifest,
          ManifestStop,
          ManifestAddonOffer,
          ArrivalExceptionRequest,
          EscrowAcceptanceOperation,
        ],
        subscribers: [ManifestStopPackageNamesSubscriber, ManifestStopCodAmountSubscriber],
        synchronize: synchronizeSchema,
        migrations: [
          StopStatusEventOutbox1760000000000,
          ArrivalExceptionRequest1760000000001,
          EscrowAcceptanceOperations1760000000002,
          AssignmentEventOutbox1760000000003,
          AgentApprovalReceipts1760000000004,
          // Ledger tables are migration-only (like agent_approval_receipts):
          // synchronize must not create them before their triggers exist.
          DispatchOfferOutcomes1760000000005,
          DispatchRejectionWarnings1760000000006,
          AgentApprovalReceiptParts1760000000007,
          ManifestStopCodAmount1760000000008,
          ManifestStopMissingUnits1760000000009,
        ],
        // Ordering (synchronize, then migrations) is handled by dataSourceFactory.
        migrationsRun: false,
        // Neon can briefly fail DNS/TLS or terminate an idle pooled socket. Bound
        // each attempt, reuse healthy connections and let Nest retry startup long
        // enough for transient provider/network recovery without retrying writes.
        connectTimeoutMS: dbConnectTimeoutMs,
        retryAttempts: dbRetryAttempts,
        retryDelay: dbRetryDelayMs,
        verboseRetryLog: true,
        extra: {
          max: dbPoolSize,
          idleTimeoutMillis: dbIdleTimeoutMs,
          connectionTimeoutMillis: dbConnectTimeoutMs,
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
          maxUses: 7_500,
        },
      }),
      dataSourceFactory: (options) =>
        bootstrapDataSource(options as DataSourceOptions, synchronizeSchema),
    }),
    TypeOrmModule.forFeature([
      Merchant,
      DispatcherOrder,
      ExternalHub,
      Zone,
      Manifest,
      ManifestStop,
      ManifestAddonOffer,
      ArrivalExceptionRequest,
      EscrowAcceptanceOperation,
    ]),
    RedisModule,
    DemandModule,
    AgentModule,
  ],
  controllers: [AppController, DispatchController, RejectionWarningController],
  providers: [
    AgentApprovalService,
    AgentMultiVehicleApprovalService,
    AppService,
    RabbitPublisher,
    DispatchService,
    DispatchGateway,
    DriverAuthGuard,
    ManifestListAuthGuard,
    DriverManifestListCache,
    { provide: APP_INTERCEPTOR, useClass: DriverManifestListInvalidationInterceptor },
    ManifestEtaService,
    ManifestViewerAuthGuard,
    ArrivalGeofenceService,
    StopStatusEventOutboxService,
    StopStatusEventPublisher,
    AssignmentEventPublisher,
  ],
})
export class AppModule {}
