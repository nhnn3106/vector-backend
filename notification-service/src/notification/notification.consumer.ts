import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { connect, ChannelModel, Channel, ConsumeMessage } from 'amqplib';
import { NotificationService } from './notification.service';
import { NotificationGateway } from './notification.gateway';
import type { PushOptions } from '../push/expo-push.service';

const EXCHANGE = 'vector.events';
const QUEUE = 'notification.events.queue';
const DEAD_LETTER_EXCHANGE = 'notification.events.dlx';
const DEAD_LETTER_QUEUE = 'notification.events.dlq';
const ROUTING_KEYS = [
  'dispatch.offer.created',
  'driver.assigned',
  'manifest.created',
  'manifest.completed',
  'chat.message.created',
  'chat.call.missed',
  'order.status.changed',
  'wallet.transaction.recorded',
  'user.kyc.reviewed',
  'enterprise.loyalty.voucher.issued',
  'notification.broadcast',
];
/** Số người gửi song song trong một lô broadcast — đủ nhanh mà không dồn Mongo/Expo. */
const BROADCAST_CONCURRENCY = 10;

/**
 * Consumer thu cong qua amqplib: tu khai bao exchange topic va bind nhieu
 * routing key, thay vi dung Transport.RMQ (chi phu hop voi 1 hang doi rieng).
 */
@Injectable()
export class NotificationConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationConsumer.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private readonly driverUserIdCache = new Map<string, string>();

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.connectAndConsume();
  }

  private async connectAndConsume(): Promise<void> {
    try {
      const url = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
      const connection = await connect(url);
      const channel = await connection.createChannel();
      await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
      await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'direct', { durable: true });
      await channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
      await channel.bindQueue(DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, DEAD_LETTER_QUEUE);
      // Keep the existing durable queue declaration compatible with deployed
      // environments. Failed messages are republished to the DLQ explicitly.
      await channel.assertQueue(QUEUE, { durable: true });
      await Promise.all(ROUTING_KEYS.map((key) => channel.bindQueue(QUEUE, EXCHANGE, key)));

      connection.on('error', (error) => this.logger.warn(`RabbitMQ connection error: ${error.message}`));
      connection.on('close', () => {
        this.connection = null;
        this.channel = null;
        this.logger.warn('RabbitMQ connection closed, retrying in 5s.');
        setTimeout(() => this.connectAndConsume(), 5_000);
      });

      this.connection = connection;
      this.channel = channel;

      await channel.consume(QUEUE, (message) => this.handleMessage(channel, message), { noAck: false });
      this.logger.log(`Listening on "${QUEUE}" for [${ROUTING_KEYS.join(', ')}]`);
    } catch (error: any) {
      this.logger.warn(`Could not connect to RabbitMQ: ${error.message}. Retrying in 5s.`);
      setTimeout(() => this.connectAndConsume(), 5_000);
    }
  }

  private async handleMessage(channel: Channel, message: ConsumeMessage | null): Promise<void> {
    if (!message) {
      return;
    }
    try {
      const routingKey = message.fields.routingKey;
      const payload = JSON.parse(message.content.toString('utf8'));
      await this.dispatch(routingKey, payload);
      channel.ack(message);
    } catch (error: any) {
      this.logger.warn(`Failed to process event: ${error.message}`);
      channel.publish(DEAD_LETTER_EXCHANGE, DEAD_LETTER_QUEUE, message.content, {
        persistent: true,
        contentType: message.properties.contentType || 'application/json',
        headers: {
          ...message.properties.headers,
          'x-original-routing-key': message.fields.routingKey,
          'x-error-message': error.message,
        },
      });
      channel.ack(message);
    }
  }

  private async dispatch(routingKey: string, payload: any): Promise<void> {
    switch (routingKey) {
      case 'dispatch.offer.created':
        await this.notifyOfferCreated(payload);
        return;
      case 'driver.assigned':
      case 'manifest.created':
        // Hai sự kiện này chỉ bắn SAU KHI tài xế đã nhận (kể cả nhận đơn ghép,
        // lúc đó manifest.created còn phát lại cho cả chuyến), nên push "Đơn
        // hàng mới" ở đây vừa muộn vừa gây nhầm. Việc báo có đơn cho tài xế do
        // dispatch.offer.created đảm nhiệm, gửi ngay lúc offer được tạo.
        return;
      case 'manifest.completed':
        await this.notifyDriver(payload.driverId, {
          title: 'Chuyến hàng hoàn thành',
          body: 'Chuyến hàng của bạn đã hoàn thành.',
          type: 'MANIFEST_COMPLETED',
          data: { manifestId: payload.manifestId },
        });
        return;
      case 'order.status.changed':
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
        return;
      case 'chat.message.created':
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
        return;
      case 'chat.call.missed': {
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
        return;
      }
      case 'wallet.transaction.recorded':
        // payment-service da tu tinh san title/body (biet ro y nghia tung loai
        // but toan), o day chi truyen thang xuong, giong cach order-service lam
        // voi "description" o case order.status.changed.
        if (!payload.userId) {
          return;
        }
        await this.notificationService.createAndNotify({
          userId: payload.userId,
          title: payload.title || 'Biến động số dư ví',
          body: payload.body || '',
          type: 'WALLET_TRANSACTION',
          data: {
            transactionId: payload.transactionId,
            transactionType: payload.transactionType,
            amount: payload.amount,
            isCredit: payload.isCredit,
          },
        }).then((notification) => this.notificationGateway.notifyUser(payload.userId, notification));
        return;
      case 'user.kyc.reviewed':
        await this.notifyKycReviewed(payload);
        return;
      case 'enterprise.loyalty.voucher.issued':
        await this.notifyLoyaltyVoucherIssued(payload);
        return;
      case 'notification.broadcast':
        await this.notifyBroadcast(payload);
        return;
      default:
        this.logger.warn(`No handler for routing key "${routingKey}".`);
    }
  }

  /**
   * Một lô thông báo giống nhau cho nhiều người (vd. báo đổi bảng giá). Bên
   * phát đã chọn người nhận và soạn nội dung; ở đây chỉ lưu + socket + push.
   * eventId = broadcastId:userId nên lô bị giao lại (RabbitMQ redeliver, bên
   * phát gửi lại) không tạo thông báo thứ hai cho cùng một người.
   */
  private async notifyBroadcast(payload: any): Promise<void> {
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

  private async notifyLoyaltyVoucherIssued(payload: any): Promise<void> {
    if (!payload?.eventId || !payload?.ownerUserId || !payload?.voucherId) return;
    const amount = Number(payload.voucherAmount ?? 0);
    const minimum = Number(payload.minimumEligibleBaseShippingFee ?? 0);
    const notification = await this.notificationService.createAndNotify({
      eventId: payload.eventId,
      userId: payload.ownerUserId,
      title: 'Bạn có voucher mới',
      body: payload.campaignName
        ? `Chương trình "${payload.campaignName}": voucher ${payload.voucherCode} giảm tối đa ${amount.toLocaleString('vi-VN')}đ đã được cấp.`
        : `Voucher ${payload.voucherCode} trị giá ${amount.toLocaleString('vi-VN')}đ đã được cấp.`,
      type: 'LOYALTY_VOUCHER_ISSUED',
      messageKey: 'notifications.loyaltyVoucherIssued',
      messageParams: {
        code: payload.voucherCode,
        amount,
        minimum,
        expiresAt: payload.expiresAt,
        campaignName: payload.campaignName ?? null,
      },
      data: { voucherId: payload.voucherId, href: '/dashboard/vouchers' },
    });
    this.notificationGateway.notifyUser(payload.ownerUserId, notification);
  }

  /**
   * Báo tài xế có offer mới (chuyến mới hoặc đơn ghép) ngay khi offer được
   * tạo — kênh này còn đến được khi app ở nền/đã tắt, khác với socket. Push
   * ưu tiên cao và hết hạn cùng lúc với offer để không giao một offer đã hết
   * hiệu lực.
   */
  private async notifyOfferCreated(payload: any): Promise<void> {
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

    await this.notifyDriver(payload.driverId, {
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

  /**
   * iam-service vừa duyệt/từ chối hồ sơ KYC. userId là UUID người dùng IAM (chủ hồ
   * sơ), nên gửi thẳng — tài xế nhận push trên app, doanh nghiệp thấy ở chuông web.
   */
  private async notifyKycReviewed(payload: any): Promise<void> {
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

  private async notifyDriver(
    driverId: string | undefined,
    content: {
      title: string;
      body: string;
      type: string;
      data?: Record<string, unknown>;
      push?: PushOptions;
    },
  ): Promise<void> {
    if (!driverId) {
      return;
    }
    const userId = await this.resolveDriverUserId(driverId);
    if (!userId) {
      this.logger.warn(`Could not resolve userId for driver ${driverId}.`);
      return;
    }
    const notification = await this.notificationService.createAndNotify({ userId, ...content });
    this.notificationGateway.notifyUser(userId, notification);
  }

  private async resolveDriverUserId(driverId: string): Promise<string | undefined> {
    const cached = this.driverUserIdCache.get(driverId);
    if (cached) {
      return cached;
    }
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    try {
      const response = await fetch(`${fleetUrl}/api/v1/drivers/${encodeURIComponent(driverId)}`, {
        headers: process.env.INTERNAL_API_KEY ? { 'X-Internal-Api-Key': process.env.INTERNAL_API_KEY } : {},
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return undefined;
      }
      const payload = (await response.json()) as { userId?: string; data?: { userId?: string } };
      const userId = payload.data?.userId ?? payload.userId;
      if (userId) {
        this.driverUserIdCache.set(driverId, userId);
      }
      return userId;
    } catch (error: any) {
      this.logger.warn(`Could not resolve driver ${driverId}: ${error.message}`);
      return undefined;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }
}
