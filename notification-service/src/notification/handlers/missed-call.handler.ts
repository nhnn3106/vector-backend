import { Injectable } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { NotificationHandler } from './notification-handler';

@Injectable()
export class MissedCallHandler implements NotificationHandler {
  readonly routingKeys = ['chat.call.missed'] as const;

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async handle(payload: any): Promise<void> {
    // Cuộc gọi thoại trong app không đổ chuông được khi app/trang đã đóng
    // (chỉ có socket), nên báo nhỡ qua push để người nhận gọi lại.
    const callerRole = String(payload.callerRole ?? '').replace(/^ROLE_/, '');
    const caller =
      payload.callerName ||
      (callerRole === 'DRIVER' ? 'Tài xế' : callerRole === 'SUPER_ADMIN' ? 'Quản trị viên' : 'Doanh nghiệp');
    const subject = payload.incidentId
      ? `sự cố ${payload.threadCode || payload.incidentId}`
      : `đơn ${payload.orderCode || payload.orderId}`;
    await this.notificationService.createAndNotify({
      userId: payload.recipientId,
      title: 'Cuộc gọi nhỡ',
      body: `${caller} đã gọi cho bạn về ${subject}.`,
      type: 'MISSED_CALL',
      data: payload.incidentId
        ? { kind: 'MISSED_CALL', incidentId: payload.incidentId, incidentCode: payload.threadCode, callerId: payload.callerId }
        : { kind: 'MISSED_CALL', orderId: payload.orderId, orderCode: payload.orderCode, callerId: payload.callerId },
    }).then((notification) => this.notificationGateway.notifyUser(payload.recipientId, notification));
  }
}
