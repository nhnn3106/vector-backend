import { Injectable } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { NotificationHandler } from './notification-handler';

@Injectable()
export class LoyaltyVoucherHandler implements NotificationHandler {
  readonly routingKeys = ['enterprise.loyalty.voucher.issued'] as const;

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async handle(payload: any): Promise<void> {
    if (!payload?.eventId || !payload?.ownerUserId || !payload?.voucherId) return;
    const amount = Number(payload.voucherAmount ?? 0);
    const minimum = Number(payload.minimumEligibleBaseShippingFee ?? 0);
    const notification = await this.notificationService.createAndNotify({
      eventId: payload.eventId,
      userId: payload.ownerUserId,
      title: 'Bạn có voucher mới',
      body: payload.campaignName
        ? `Chương trình "${payload.campaignName}": voucher ${payload.voucherCode} giảm tối đa ${amount.toLocaleString('vi-VN')}đ đã được cấp.`
        : `Voucher ${payload.voucherCode} trị giá ${amount.toLocaleString('vi-VN')}đ đã được cấp.`,
      type: 'LOYALTY_VOUCHER_ISSUED',
      messageKey: 'notifications.loyaltyVoucherIssued',
      messageParams: {
        code: payload.voucherCode,
        amount,
        minimum,
        expiresAt: payload.expiresAt,
        campaignName: payload.campaignName ?? null,
      },
      data: { voucherId: payload.voucherId, href: '/dashboard/vouchers' },
    });
    this.notificationGateway.notifyUser(payload.ownerUserId, notification);
  }
}
