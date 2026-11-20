import { Injectable } from '@nestjs/common';
import { NotificationHandler } from './notification-handler';

/**
 * Chủ đích không làm gì. Hai sự kiện này chỉ bắn SAU KHI tài xế đã nhận (kể cả
 * nhận đơn ghép, lúc đó manifest.created còn phát lại cho cả chuyến), nên push
 * "Đơn hàng mới" ở đây vừa muộn vừa gây nhầm. Việc báo có đơn cho tài xế do
 * dispatch.offer.created đảm nhiệm, gửi ngay lúc offer được tạo.
 * Vẫn khai báo để queue bind các key này và consumer không warn "no handler".
 */
@Injectable()
export class IgnoredEventsHandler implements NotificationHandler {
  readonly routingKeys = ['driver.assigned', 'manifest.created'] as const;

  async handle(_payload: any): Promise<void> {
    return;
  }
}
