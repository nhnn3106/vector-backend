import { Injectable, Logger } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { NotificationHandler } from './notification-handler';

/** Số người gửi song song trong một lô broadcast — đủ nhanh mà không dồn Mongo/Expo. */
export const BROADCAST_CONCURRENCY = 10;

/**
 * Một lô thông báo giống nhau cho nhiều người (vd. báo đổi bảng giá). Bên
 * phát đã chọn người nhận và soạn nội dung; ở đây chỉ lưu + socket + push.
 * eventId = broadcastId:userId nên lô bị giao lại (RabbitMQ redeliver, bên
 * phát gửi lại) không tạo thông báo thứ hai cho cùng một người.
 */
@Injectable()
export class BroadcastHandler implements NotificationHandler {
  readonly routingKeys = ['notification.broadcast'] as const;
  private readonly logger = new Logger(BroadcastHandler.name);

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async handle(payload: any): Promise<void> {
    const userIds: string[] = Array.isArray(payload?.userIds)
      ? [...new Set<string>(payload.userIds.filter((id: unknown) => typeof id === 'string' && id))]
      : [];
    if (!payload?.broadcastId || !payload?.title || !payload?.body || userIds.length === 0) {
      this.logger.warn('notification.broadcast thiếu broadcastId/title/body/userIds, bỏ qua.');
      return;
    }
    let failed = 0;
    for (let start = 0; start < userIds.length; start += BROADCAST_CONCURRENCY) {
      const chunk = userIds.slice(start, start + BROADCAST_CONCURRENCY);
      const results = await Promise.allSettled(
        chunk.map(async (userId) => {
          const notification = await this.notificationService.createAndNotify({
            eventId: `${payload.broadcastId}:${userId}`,
            userId,
            title: payload.title,
            body: payload.body,
            detail: typeof payload.detail === 'string' ? payload.detail : undefined,
            type: payload.type || 'BROADCAST',
            data: payload.data ?? {},
          });
          this.notificationGateway.notifyUser(userId, notification);
        }),
      );
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          failed += 1;
          this.logger.warn(`Broadcast ${payload.broadcastId} → ${chunk[index]} lỗi: ${result.reason?.message ?? result.reason}`);
        }
      });
    }
    this.logger.log(`Broadcast ${payload.broadcastId}: ${userIds.length - failed}/${userIds.length} người nhận.`);
    if (failed > 0) {
      // Ném lỗi để lô vào DLQ; gửi lại an toàn vì eventId chống trùng.
      throw new Error(`Broadcast ${payload.broadcastId}: ${failed} người nhận lỗi.`);
    }
  }
}
