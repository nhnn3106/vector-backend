import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CallLogStatus, ChatMessage } from './schemas/chat-message.schema';
import { OrderParticipantsService } from './order-participants.service';
import { IncidentParticipantsService } from './incident-participants.service';
import { RabbitmqPublisherService } from './rabbitmq-publisher.service';
import { ChatThread, isSupportUser, threadFilter } from './chat-thread';

export type ChatMessageInput = {
  thread: ChatThread;
  senderId: string;
  senderRole: string;
  content: string;
};

export type CallLogInput = {
  thread: ChatThread;
  /** Mã đơn hoặc mã sự cố (INC-xxxxxx) để ghi vào push cuộc gọi nhỡ. */
  threadCode?: string;
  callerId: string;
  callerRole: string;
  callerName?: string;
  status: CallLogStatus;
  durationSec?: number;
  /** Ai bị nhỡ — chỉ những người này nhận push "Cuộc gọi nhỡ". */
  missedUserIds?: string[];
};

const formatDuration = (seconds: number) =>
  `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

/** Khoá orderId / incidentId đưa vào payload RabbitMQ để notification-service mở đúng hội thoại. */
const threadPayload = (thread: ChatThread) =>
  thread.kind === 'ORDER' ? { orderId: thread.id } : { incidentId: thread.id };

@Injectable()
export class ChatService {
  constructor(
    @InjectModel(ChatMessage.name) private readonly chatMessageModel: Model<ChatMessage>,
    private readonly orderParticipants: OrderParticipantsService,
    private readonly incidentParticipants: IncidentParticipantsService,
    private readonly rabbitmq: RabbitmqPublisherService,
  ) {}

  async saveMessage(input: ChatMessageInput): Promise<ChatMessage> {
    const message = await this.chatMessageModel.create({
      ...threadFilter(input.thread),
      senderId: input.senderId,
      senderRole: input.senderRole,
      content: input.content,
      readBy: [input.senderId],
    });

    const { recipientIds, threadCode } = await this.pushRecipients(input.thread, input.senderId, [input.senderRole]);
    for (const recipientId of recipientIds) {
      await this.rabbitmq.publish('chat.message.created', {
        messageId: message.id,
        ...threadPayload(input.thread),
        threadCode,
        senderId: input.senderId,
        senderRole: input.senderRole,
        recipientId,
        content: input.content,
        createdAt: message.get('createdAt'),
      });
    }

    return message;
  }

  /**
   * Ghi một dòng nhật ký cuộc gọi thoại vào hội thoại để hai bên thấy lịch sử
   * gọi ngay trong khung chat. Không phát chat.message.created (tránh push
   * "Tin nhắn mới" sau mỗi cuộc gọi); chỉ cuộc gọi nhỡ mới báo người nhận.
   */
  async saveCallLog(input: CallLogInput): Promise<ChatMessage> {
    const content =
      input.status === 'COMPLETED'
        ? `Cuộc gọi thoại · ${formatDuration(input.durationSec ?? 0)}`
        : input.status === 'REJECTED'
          ? 'Cuộc gọi bị từ chối'
          : 'Cuộc gọi nhỡ';
    const message = await this.chatMessageModel.create({
      ...threadFilter(input.thread),
      senderId: input.callerId,
      senderRole: input.callerRole,
      content,
      kind: 'CALL',
      call: { status: input.status, durationSec: input.durationSec },
      readBy: [input.callerId],
    });

    if (input.status === 'MISSED') {
      for (const recipientId of input.missedUserIds ?? []) {
        await this.rabbitmq.publish('chat.call.missed', {
          messageId: message.id,
          ...threadPayload(input.thread),
          // Khoá cũ orderCode giữ cho notification-service bản trước.
          orderCode: input.thread.kind === 'ORDER' ? input.threadCode : undefined,
          threadCode: input.threadCode,
          callerId: input.callerId,
          callerRole: input.callerRole,
          callerName: input.callerName,
          recipientId,
          createdAt: message.get('createdAt'),
        });
      }
    }
    return message;
  }

  async getMessages(
    thread: ChatThread,
    { page = 1, limit = 50 }: { page?: number; limit?: number } = {},
  ): Promise<{ items: ChatMessage[]; page: number; limit: number; total: number }> {
    const skip = (page - 1) * limit;
    const filter = threadFilter(thread);
    const [items, total] = await Promise.all([
      this.chatMessageModel.find(filter).sort({ createdAt: 1 }).skip(skip).limit(limit).exec(),
      this.chatMessageModel.countDocuments(filter).exec(),
    ]);
    return { items, page, limit, total };
  }

  async markRead(thread: ChatThread, userId: string): Promise<void> {
    await this.chatMessageModel
      .updateMany({ ...threadFilter(thread), readBy: { $ne: userId } }, { $addToSet: { readBy: userId } })
      .exec();
  }

  /**
   * Số tin tài xế gửi mà admin này chưa đọc, theo từng sự cố — để trang sự cố
   * chấm "tin mới" ở từng dòng. Tin của admin (kể cả admin khác) không tính.
   */
  async unreadIncidentCounts(adminUserId: string): Promise<Record<string, number>> {
    const rows = await this.chatMessageModel
      .aggregate<{ _id: string; count: number }>([
        {
          $match: {
            incidentId: { $exists: true, $ne: null },
            readBy: { $ne: adminUserId },
            senderRole: { $nin: ['SUPER_ADMIN', 'ROLE_SUPER_ADMIN'] },
          },
        },
        { $group: { _id: '$incidentId', count: { $sum: 1 } } },
      ])
      .exec();
    return Object.fromEntries(rows.map((row) => [row._id, row.count]));
  }

  /**
   * Ai nhận push khi có tin mới. Hội thoại sự cố chỉ push cho tài xế (admin
   * nhắn); admin dùng web nên nhận qua socket phòng SUPPORT_ADMINS_ROOM.
   */
  private async pushRecipients(
    thread: ChatThread,
    senderId: string,
    senderRoles: string[],
  ): Promise<{ recipientIds: string[]; threadCode?: string }> {
    if (thread.kind === 'ORDER') {
      const participants = await this.orderParticipants.resolveParticipants(thread.id);
      return {
        recipientIds: await this.orderParticipants.otherParticipants(participants, senderId),
        threadCode: participants.orderCode,
      };
    }
    const participants = await this.incidentParticipants.resolve(thread.id);
    const toDriver = isSupportUser(senderRoles) && participants.driverUserId && participants.driverUserId !== senderId;
    return {
      recipientIds: toDriver ? [participants.driverUserId as string] : [],
      threadCode: participants.incidentCode,
    };
  }
}
