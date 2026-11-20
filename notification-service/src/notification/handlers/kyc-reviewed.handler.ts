import { Injectable } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { NotificationHandler } from './notification-handler';

/**
 * iam-service vừa duyệt/từ chối hồ sơ KYC. userId là UUID người dùng IAM (chủ hồ
 * sơ), nên gửi thẳng — tài xế nhận push trên app, doanh nghiệp thấy ở chuông web.
 */
@Injectable()
export class KycReviewedHandler implements NotificationHandler {
  readonly routingKeys = ['user.kyc.reviewed'] as const;

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async handle(payload: any): Promise<void> {
    if (!payload?.userId) {
      return;
    }
    const isDriver = payload.subject === 'DRIVER';
    const approved = payload.verifyStatus === 'APPROVED';
    const title = approved
      ? isDriver ? 'Hồ sơ tài xế đã được duyệt' : 'Hồ sơ doanh nghiệp đã được duyệt'
      : isDriver ? 'Hồ sơ tài xế bị từ chối' : 'Hồ sơ doanh nghiệp bị từ chối';
    const body = approved
      ? isDriver ? 'Bạn đã có thể bật nhận chuyến.' : 'Bạn đã có thể tạo đơn hàng.'
      : `Lý do: ${payload.rejectReason || 'không rõ'}. Vui lòng cập nhật và nộp lại hồ sơ.`;
    const notification = await this.notificationService.createAndNotify({
      userId: payload.userId,
      title,
      body,
      type: 'KYC_REVIEWED',
      data: { subject: payload.subject, verifyStatus: payload.verifyStatus },
    });
    this.notificationGateway.notifyUser(payload.userId, notification);
  }
}
