import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { Notification } from './schemas/notification.schema';
import { DeviceToken } from './schemas/device-token.schema';
import { ExpoPushService, PushOptions } from '../push/expo-push.service';

export type CreateNotificationInput = {
  eventId?: string;
  userId: string;
  title: string;
  body: string;
  detail?: string;
  type: string;
  messageKey?: string;
  messageParams?: Record<string, string | number>;
  data?: Record<string, unknown>;
  push?: PushOptions;
};

@Injectable()
export class NotificationService {
  constructor(
    @InjectModel(Notification.name) private readonly notificationModel: Model<Notification>,
    @InjectModel(DeviceToken.name) private readonly deviceTokenModel: Model<DeviceToken>,
    private readonly expoPush: ExpoPushService,
  ) {}

  async registerDeviceToken(userId: string, expoPushToken: string, platform: string): Promise<void> {
    await this.deviceTokenModel
      .findOneAndUpdate(
        { expoPushToken },
        { userId, expoPushToken, platform },
        { upsert: true, new: true },
      )
      .exec();
  }

  /**
   * Xoa token luc dang xuat de thiet bi khong tiep tuc nhan push cho tai
   * khoan da roi. Chi xoa neu token con thuoc dung nguoi dang goi, tranh 1
   * request gia mao xoa token cua nguoi khac.
   */
  async unregisterDeviceToken(userId: string, expoPushToken: string): Promise<void> {
    await this.deviceTokenModel.deleteOne({ userId, expoPushToken }).exec();
  }

  /** Luu thong bao va gui push toi moi thiet bi da dang ky cua nguoi dung. */
  async createAndNotify(input: CreateNotificationInput): Promise<Notification> {
    let notification: Notification;
    try {
      notification = await this.notificationModel.create({
        eventId: input.eventId,
        userId: input.userId,
        title: input.title,
        body: input.body,
        detail: input.detail,
        type: input.type,
        messageKey: input.messageKey,
        messageParams: input.messageParams ?? {},
        data: input.data ?? {},
      });
    } catch (error: any) {
      if (input.eventId && error?.code === 11000) {
        const existing = await this.notificationModel.findOne({ eventId: input.eventId }).exec();
        if (existing) return existing;
      }
      throw error;
    }

    const tokens = await this.deviceTokenModel.find({ userId: input.userId }).exec();
    await Promise.all(
      tokens.map((device) =>
        // notificationId để app mở đúng màn chi tiết khi bấm vào push.
        this.expoPush.send(
          device.expoPushToken,
          input.title,
          input.body,
          { ...(input.data ?? {}), notificationId: String(notification._id) },
          input.push,
        ),
      ),
    );

    return notification;
  }

  async listForUser(
    userId: string,
    { page = 1, limit = 20 }: { page?: number; limit?: number } = {},
  ): Promise<{ items: Notification[]; page: number; limit: number; total: number }> {
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.notificationModel.find({ userId }).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
      this.notificationModel.countDocuments({ userId }).exec(),
    ]);
    return { items, page, limit, total };
  }

  /** Một thông báo của chính người gọi (màn chi tiết). */
  async findForUser(id: string, userId: string): Promise<Notification> {
    const notification = isValidObjectId(id) ? await this.notificationModel.findById(id).exec() : null;
    if (!notification) {
      throw new NotFoundException('Notification not found.');
    }
    if (notification.userId !== userId) {
      throw new ForbiddenException('This notification does not belong to you.');
    }
    return notification;
  }

  async unreadCount(userId: string): Promise<number> {
    return this.notificationModel.countDocuments({ userId, read: false }).exec();
  }

  async markAsRead(id: string, userId: string): Promise<Notification> {
    const notification = await this.findForUser(id, userId);
    notification.read = true;
    await notification.save();
    return notification;
  }

  async markAllAsRead(userId: string): Promise<void> {
    await this.notificationModel.updateMany({ userId, read: false }, { read: true }).exec();
  }
}
