import { Injectable } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { NotificationHandler } from './notification-handler';

@Injectable()
export class WalletTransactionHandler implements NotificationHandler {
  readonly routingKeys = ['wallet.transaction.recorded'] as const;

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async handle(payload: any): Promise<void> {
    // payment-service da tu tinh san title/body (biet ro y nghia tung loai
    // but toan), o day chi truyen thang xuong, giong cach order-service lam
    // voi "description" o case order.status.changed.
    if (!payload.userId) {
      return;
    }
    await this.notificationService.createAndNotify({
      userId: payload.userId,
      title: payload.title || 'Biến động số dư ví',
      body: payload.body || '',
      type: 'WALLET_TRANSACTION',
      data: {
        transactionId: payload.transactionId,
        transactionType: payload.transactionType,
        amount: payload.amount,
        isCredit: payload.isCredit,
      },
    }).then((notification) => this.notificationGateway.notifyUser(payload.userId, notification));
  }
}
