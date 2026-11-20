import { Injectable } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { NotificationHandler } from './notification-handler';

@Injectable()
export class ChatMessageHandler implements NotificationHandler {
  readonly routingKeys = ['chat.message.created'] as const;

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async handle(payload: any): Promise<void> {
    // incidentId = hội thoại sự cố (chỉ admin nhắn tài xế mới tới đây).
    await this.notificationService.createAndNotify({
      userId: payload.recipientId,
      title: payload.incidentId ? `Quản trị viên · Sự cố ${payload.threadCode ?? ''}`.trim() : 'Tin nhắn mới',
      body: payload.content,
      type: 'CHAT_MESSAGE',
      data: payload.incidentId
        ? { incidentId: payload.incidentId, incidentCode: payload.threadCode, senderId: payload.senderId }
        : { orderId: payload.orderId, senderId: payload.senderId },
    }).then((notification) => this.notificationGateway.notifyUser(payload.recipientId, notification));
  }
}
