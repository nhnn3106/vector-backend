import { Injectable } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { NotificationHandler } from './notification-handler';

@Injectable()
export class OrderStatusChangedHandler implements NotificationHandler {
  readonly routingKeys = ['order.status.changed'] as const;

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async handle(payload: any): Promise<void> {
    // order-service dùng thẳng UUID người dùng IAM làm customerId, nên
    // không cần tra cứu chéo service nào khác như driver.assigned.
    if (!payload.customerId) {
      return;
    }
    await this.notificationService.createAndNotify({
      userId: payload.customerId,
      title: 'Cập nhật đơn hàng',
      body: payload.description || `Đơn hàng ${payload.orderCode || payload.orderId} có cập nhật mới.`,
      type: 'ORDER_STATUS_CHANGED',
      data: { orderId: payload.orderId, orderCode: payload.orderCode, status: payload.status },
    }).then((notification) => this.notificationGateway.notifyUser(payload.customerId, notification));
  }
}
