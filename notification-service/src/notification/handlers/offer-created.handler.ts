import { Injectable } from '@nestjs/common';
import { NotificationHandler } from './notification-handler';
import { DriverNotifier } from './driver-notifier.service';

/**
 * Báo tài xế có offer mới (chuyến mới hoặc đơn ghép) ngay khi offer được
 * tạo — kênh này còn đến được khi app ở nền/đã tắt, khác với socket. Push
 * ưu tiên cao và hết hạn cùng lúc với offer để không giao một offer đã hết
 * hiệu lực.
 */
@Injectable()
export class OfferCreatedHandler implements NotificationHandler {
  readonly routingKeys = ['dispatch.offer.created'] as const;

  constructor(private readonly driverNotifier: DriverNotifier) {}

  async handle(payload: any): Promise<void> {
    const expiresAt = payload.expiresAt ? new Date(payload.expiresAt).getTime() : NaN;
    const secondsLeft = Number.isFinite(expiresAt)
      ? Math.max(0, Math.round((expiresAt - Date.now()) / 1000))
      : undefined;
    if (secondsLeft === 0) {
      return;
    }
    const hurry = secondsLeft !== undefined ? ` Nhận trong ${secondsLeft} giây.` : '';

    const isAddon = payload.kind === 'ADDON';
    const title = isAddon ? 'Đơn ghép mới trên lộ trình' : 'Có đơn mới cho bạn';
    let body: string;
    if (isAddon) {
      const minutes = Number.isFinite(payload.additionalMinutes) ? `, thêm khoảng ${Math.round(payload.additionalMinutes)} phút` : '';
      const target = payload.firstStopChanged ? ' Điểm đang đi tới sẽ đổi.' : '';
      body = `${payload.newOrderCount ?? 1} đơn ghép${minutes}.${target}${hurry}`;
    } else {
      const distance = Number.isFinite(payload.totalDistanceKm) ? `, ${Number(payload.totalDistanceKm).toFixed(1)} km` : '';
      body = `Chuyến ${payload.manifestCode || ''}: ${payload.totalOrders ?? ''} đơn${distance}.${hurry}`;
    }

    await this.driverNotifier.notifyDriver(payload.driverId, {
      title,
      body,
      type: 'DISPATCH_OFFER',
      data: {
        kind: payload.kind,
        manifestId: payload.manifestId,
        offerId: payload.offerId,
        expiresAt: payload.expiresAt,
      },
      push: {
        priority: 'high',
        ttl: secondsLeft,
        channelId: 'dispatch-offers',
      },
    });
  }
}
