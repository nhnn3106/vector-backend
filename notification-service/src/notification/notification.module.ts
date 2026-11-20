import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Notification, NotificationSchema } from './schemas/notification.schema';
import { DeviceToken, DeviceTokenSchema } from './schemas/device-token.schema';
import { NotificationController } from './notification.controller';
import { NotificationService } from './notification.service';
import { NotificationGateway } from './notification.gateway';
import { NotificationConsumer } from './notification.consumer';
import { DriverDirectory } from './driver-directory.service';
import { NOTIFICATION_HANDLERS, NotificationHandler } from './handlers/notification-handler';
import { DriverNotifier } from './handlers/driver-notifier.service';
import { OfferCreatedHandler } from './handlers/offer-created.handler';
import { IgnoredEventsHandler } from './handlers/ignored-events.handler';
import { ManifestCompletedHandler } from './handlers/manifest-completed.handler';
import { OrderStatusChangedHandler } from './handlers/order-status-changed.handler';
import { ChatMessageHandler } from './handlers/chat-message.handler';
import { MissedCallHandler } from './handlers/missed-call.handler';
import { WalletTransactionHandler } from './handlers/wallet-transaction.handler';
import { KycReviewedHandler } from './handlers/kyc-reviewed.handler';
import { LoyaltyVoucherHandler } from './handlers/loyalty-voucher.handler';
import { BroadcastHandler } from './handlers/broadcast.handler';
import { ExpoPushService } from '../push/expo-push.service';

/** Thêm sự kiện mới = thêm một handler vào danh sách này; routing key được bind theo handler. */
const HANDLER_CLASSES = [
  OfferCreatedHandler,
  IgnoredEventsHandler,
  ManifestCompletedHandler,
  OrderStatusChangedHandler,
  ChatMessageHandler,
  MissedCallHandler,
  WalletTransactionHandler,
  KycReviewedHandler,
  LoyaltyVoucherHandler,
  BroadcastHandler,
];

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
      { name: DeviceToken.name, schema: DeviceTokenSchema },
    ]),
  ],
  controllers: [NotificationController],
  providers: [
    NotificationService,
    NotificationGateway,
    NotificationConsumer,
    DriverDirectory,
    DriverNotifier,
    ExpoPushService,
    ...HANDLER_CLASSES,
    {
      provide: NOTIFICATION_HANDLERS,
      useFactory: (...handlers: NotificationHandler[]) => handlers,
      inject: HANDLER_CLASSES,
    },
  ],
})
export class NotificationModule {}
