import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CallLogStatus, ChatMessage } from './schemas/chat-message.schema';
import { OrderParticipantsService } from './order-participants.service';
import { RabbitmqPublisherService } from './rabbitmq-publisher.service';

export type ChatMessageInput = {
  orderId: string;
  senderId: string;
  senderRole: string;
  content: string;
};

export type CallLogInput = {
  orderId: string;
  orderCode?: string;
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

@Injectable()
export class ChatService {
  constructor(
    @InjectModel(ChatMessage.name) private readonly chatMessageModel: Model<ChatMessage>,
    private readonly orderParticipants: OrderParticipantsService,
    private readonly rabbitmq: RabbitmqPublisherService,
  ) {}

  async saveMessage(input: ChatMessageInput): Promise<ChatMessage> {
    const message = await this.chatMessageModel.create({
      orderId: input.orderId,
      senderId: input.senderId,
      senderRole: input.senderRole,
      content: input.content,
      readBy: [input.senderId],
    });

    const participants = await this.orderParticipants.resolveParticipants(input.orderId);
    const recipientIds = await this.orderParticipants.otherParticipants(participants, input.senderId);
    for (const recipientId of recipientIds) {
      await this.rabbitmq.publish('chat.message.created', {
        messageId: message.id,
        orderId: input.orderId,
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
   * Ghi một dòng nhật ký cuộc gọi thoại vào hội thoại của đơn để hai bên thấy
   * lịch sử gọi ngay trong khung chat. Không phát chat.message.created (tránh
   * push "Tin nhắn mới" sau mỗi cuộc gọi); chỉ cuộc gọi nhỡ mới báo người nhận.
   */
  async saveCallLog(input: CallLogInput): Promise<ChatMessage> {
    const content =
      input.status === 'COMPLETED'
        ? `Cuộc gọi thoại · ${formatDuration(input.durationSec ?? 0)}`
        : input.status === 'REJECTED'
          ? 'Cuộc gọi bị từ chối'
          : 'Cuộc gọi nhỡ';
    const message = await this.chatMessageModel.create({
      orderId: input.orderId,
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
          orderId: input.orderId,
          orderCode: input.orderCode,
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

  async getMessagesForOrder(
    orderId: string,
    { page = 1, limit = 50 }: { page?: number; limit?: number } = {},
  ): Promise<{ items: ChatMessage[]; page: number; limit: number; total: number }> {
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.chatMessageModel.find({ orderId }).sort({ createdAt: 1 }).skip(skip).limit(limit).exec(),
      this.chatMessageModel.countDocuments({ orderId }).exec(),
    ]);
    return { items, page, limit, total };
  }

  async markRead(orderId: string, userId: string): Promise<void> {
    await this.chatMessageModel
      .updateMany({ orderId, readBy: { $ne: userId } }, { $addToSet: { readBy: userId } })
      .exec();
  }
}
