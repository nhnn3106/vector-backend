import { Logger } from '@nestjs/common';
import { NotificationConsumer } from './notification.consumer';
import { DriverDirectory } from './driver-directory.service';
import { DriverNotifier } from './handlers/driver-notifier.service';
import { OfferCreatedHandler } from './handlers/offer-created.handler';
import { IgnoredEventsHandler } from './handlers/ignored-events.handler';
import { ManifestCompletedHandler } from './handlers/manifest-completed.handler';
import { OrderStatusChangedHandler } from './handlers/order-status-changed.handler';
import { ChatMessageHandler } from './handlers/chat-message.handler';
import { MissedCallHandler } from './handlers/missed-call.handler';
import { WalletTransactionHandler } from './handlers/wallet-transaction.handler';
import { KycReviewedHandler } from './handlers/kyc-reviewed.handler';
import { LoyaltyVoucherHandler } from './handlers/loyalty-voucher.handler';
import { BroadcastHandler } from './handlers/broadcast.handler';

/**
 * Test bắt hành vi dispatch() — dùng chung trước và sau khi tách handler.
 * Chỉ hàm buildConsumer() đổi theo cách dựng consumer; kỳ vọng giữ nguyên.
 */
function buildConsumer() {
  const notification = { id: 'n1' };
  const service = { createAndNotify: jest.fn().mockResolvedValue(notification) };
  const gateway = { notifyUser: jest.fn() };
  const s = service as any;
  const g = gateway as any;
  const driverNotifier = new DriverNotifier(s, g, new DriverDirectory());
  const consumer = new NotificationConsumer([
    new OfferCreatedHandler(driverNotifier),
    new IgnoredEventsHandler(),
    new ManifestCompletedHandler(driverNotifier),
    new OrderStatusChangedHandler(s, g),
    new ChatMessageHandler(s, g),
    new MissedCallHandler(s, g),
    new WalletTransactionHandler(s, g),
    new KycReviewedHandler(s, g),
    new LoyaltyVoucherHandler(s, g),
    new BroadcastHandler(s, g),
  ]);
  return { consumer, service, gateway, notification };
}

const dispatch = (consumer: NotificationConsumer, key: string, payload: any) =>
  (consumer as any).dispatch(key, payload) as Promise<void>;

describe('NotificationConsumer.dispatch', () => {
  let fetchMock: jest.Mock;
  let warn: jest.SpyInstance;
  const originalFetch = global.fetch;

  beforeEach(() => {
    fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { userId: 'user-of-driver' } }),
    });
    (global as any).fetch = fetchMock;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    (global as any).fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('dispatch.offer.created (chuyến mới) báo tài xế với push ưu tiên cao', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    await dispatch(consumer, 'dispatch.offer.created', {
      driverId: 'd1', kind: 'MANIFEST', manifestId: 'm1', offerId: 'o1', manifestCode: 'MF-1',
      totalOrders: 3, totalDistanceKm: 12.34, expiresAt,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/v1\/drivers\/d1$/);
    const arg = service.createAndNotify.mock.calls[0][0];
    expect(arg.userId).toBe('user-of-driver');
    expect(arg.title).toBe('Có đơn mới cho bạn');
    expect(arg.body).toMatch(/^Chuyến MF-1: 3 đơn, 12\.3 km\. Nhận trong \d+ giây\.$/);
    expect(arg.type).toBe('DISPATCH_OFFER');
    expect(arg.data).toEqual({ kind: 'MANIFEST', manifestId: 'm1', offerId: 'o1', expiresAt });
    expect(arg.push.priority).toBe('high');
    expect(arg.push.channelId).toBe('dispatch-offers');
    expect(arg.push.ttl).toBeGreaterThan(0);
    expect(gateway.notifyUser).toHaveBeenCalledWith('user-of-driver', notification);
  });

  it('dispatch.offer.created (đơn ghép) có câu chữ riêng', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'dispatch.offer.created', {
      driverId: 'd1', kind: 'ADDON', newOrderCount: 2, additionalMinutes: 7.6, firstStopChanged: true,
    });
    const arg = service.createAndNotify.mock.calls[0][0];
    expect(arg.title).toBe('Đơn ghép mới trên lộ trình');
    expect(arg.body).toBe('2 đơn ghép, thêm khoảng 8 phút. Điểm đang đi tới sẽ đổi.');
    expect(arg.push.ttl).toBeUndefined();
  });

  it('dispatch.offer.created đã hết hạn thì không làm gì', async () => {
    const { consumer, service, gateway } = buildConsumer();
    await dispatch(consumer, 'dispatch.offer.created', {
      driverId: 'd1', expiresAt: new Date(Date.now() - 5_000).toISOString(),
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.createAndNotify).not.toHaveBeenCalled();
    expect(gateway.notifyUser).not.toHaveBeenCalled();
  });

  it('driver.assigned và manifest.created không gọi gì', async () => {
    const { consumer, service, gateway } = buildConsumer();
    await dispatch(consumer, 'driver.assigned', { driverId: 'd1' });
    await dispatch(consumer, 'manifest.created', { driverId: 'd1' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.createAndNotify).not.toHaveBeenCalled();
    expect(gateway.notifyUser).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('manifest.completed báo tài xế đã tra userId', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    await dispatch(consumer, 'manifest.completed', { driverId: 'd2', manifestId: 'm9' });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'user-of-driver',
      title: 'Chuyến hàng hoàn thành',
      body: 'Chuyến hàng của bạn đã hoàn thành.',
      type: 'MANIFEST_COMPLETED',
      data: { manifestId: 'm9' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('user-of-driver', notification);
  });

  it('manifest.completed thiếu driverId thì không gọi', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'manifest.completed', { manifestId: 'm9' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.createAndNotify).not.toHaveBeenCalled();
  });

  it('không tra được userId tài xế (fleet lỗi) thì warn và không gửi', async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const { consumer, service, gateway } = buildConsumer();
    await dispatch(consumer, 'manifest.completed', { driverId: 'd3', manifestId: 'm9' });
    expect(service.createAndNotify).not.toHaveBeenCalled();
    expect(gateway.notifyUser).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('Could not resolve userId for driver d3.');
  });

  it('userId tài xế được cache, chỉ gọi fleet một lần', async () => {
    const { consumer } = buildConsumer();
    await dispatch(consumer, 'manifest.completed', { driverId: 'd4', manifestId: 'a' });
    await dispatch(consumer, 'manifest.completed', { driverId: 'd4', manifestId: 'b' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('order.status.changed dùng description nếu có', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    await dispatch(consumer, 'order.status.changed', {
      customerId: 'c1', orderId: 'o1', orderCode: 'ORD-1', status: 'DELIVERED', description: 'Đã giao xong',
    });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'c1',
      title: 'Cập nhật đơn hàng',
      body: 'Đã giao xong',
      type: 'ORDER_STATUS_CHANGED',
      data: { orderId: 'o1', orderCode: 'ORD-1', status: 'DELIVERED' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('c1', notification);
  });

  it('order.status.changed không có description thì dùng câu mặc định (orderCode rồi orderId)', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'order.status.changed', { customerId: 'c1', orderId: 'o1', orderCode: 'ORD-1' });
    await dispatch(consumer, 'order.status.changed', { customerId: 'c1', orderId: 'o2' });
    expect(service.createAndNotify.mock.calls[0][0].body).toBe('Đơn hàng ORD-1 có cập nhật mới.');
    expect(service.createAndNotify.mock.calls[1][0].body).toBe('Đơn hàng o2 có cập nhật mới.');
  });

  it('order.status.changed thiếu customerId thì không gọi', async () => {
    const { consumer, service, gateway } = buildConsumer();
    await dispatch(consumer, 'order.status.changed', { orderId: 'o1' });
    expect(service.createAndNotify).not.toHaveBeenCalled();
    expect(gateway.notifyUser).not.toHaveBeenCalled();
  });

  it('chat.message.created (đơn hàng thường)', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    await dispatch(consumer, 'chat.message.created', {
      recipientId: 'r1', content: 'Xin chào', orderId: 'o1', senderId: 's1',
    });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'r1',
      title: 'Tin nhắn mới',
      body: 'Xin chào',
      type: 'CHAT_MESSAGE',
      data: { orderId: 'o1', senderId: 's1' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('r1', notification);
  });

  it('chat.message.created (hội thoại sự cố)', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'chat.message.created', {
      recipientId: 'r1', content: 'Alo', incidentId: 'i1', threadCode: 'SC-7', senderId: 's1', orderId: 'o1',
    });
    const arg = service.createAndNotify.mock.calls[0][0];
    expect(arg.title).toBe('Quản trị viên · Sự cố SC-7');
    expect(arg.data).toEqual({ incidentId: 'i1', incidentCode: 'SC-7', senderId: 's1' });
  });

  it('chat.call.missed (đơn hàng) với callerName', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    await dispatch(consumer, 'chat.call.missed', {
      recipientId: 'r1', callerName: 'Anh Nam', callerId: 'c9', orderId: 'o1', orderCode: 'ORD-5',
    });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'r1',
      title: 'Cuộc gọi nhỡ',
      body: 'Anh Nam đã gọi cho bạn về đơn ORD-5.',
      type: 'MISSED_CALL',
      data: { kind: 'MISSED_CALL', orderId: 'o1', orderCode: 'ORD-5', callerId: 'c9' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('r1', notification);
  });

  it('chat.call.missed (sự cố) suy tên người gọi theo vai trò', async () => {
    const { consumer, service } = buildConsumer();
    const base = { recipientId: 'r1', incidentId: 'i1', threadCode: 'SC-2', callerId: 'c9' };
    await dispatch(consumer, 'chat.call.missed', { ...base, callerRole: 'ROLE_DRIVER' });
    await dispatch(consumer, 'chat.call.missed', { ...base, callerRole: 'SUPER_ADMIN' });
    await dispatch(consumer, 'chat.call.missed', { ...base, callerRole: 'BUSINESS' });
    const calls = service.createAndNotify.mock.calls.map((c) => c[0]);
    expect(calls[0].body).toBe('Tài xế đã gọi cho bạn về sự cố SC-2.');
    expect(calls[1].body).toBe('Quản trị viên đã gọi cho bạn về sự cố SC-2.');
    expect(calls[2].body).toBe('Doanh nghiệp đã gọi cho bạn về sự cố SC-2.');
    expect(calls[0].data).toEqual({ kind: 'MISSED_CALL', incidentId: 'i1', incidentCode: 'SC-2', callerId: 'c9' });
  });

  it('wallet.transaction.recorded truyền thẳng title/body', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    await dispatch(consumer, 'wallet.transaction.recorded', {
      userId: 'u1', title: 'Nạp tiền', body: '+100.000đ', transactionId: 't1',
      transactionType: 'TOPUP', amount: 100000, isCredit: true,
    });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'u1',
      title: 'Nạp tiền',
      body: '+100.000đ',
      type: 'WALLET_TRANSACTION',
      data: { transactionId: 't1', transactionType: 'TOPUP', amount: 100000, isCredit: true },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('u1', notification);
  });

  it('wallet.transaction.recorded dùng mặc định khi thiếu title/body; thiếu userId thì bỏ qua', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'wallet.transaction.recorded', { userId: 'u1' });
    const arg = service.createAndNotify.mock.calls[0][0];
    expect(arg.title).toBe('Biến động số dư ví');
    expect(arg.body).toBe('');
    await dispatch(consumer, 'wallet.transaction.recorded', { title: 'x' });
    expect(service.createAndNotify).toHaveBeenCalledTimes(1);
  });

  it('user.kyc.reviewed: 4 tổ hợp duyệt/từ chối × tài xế/doanh nghiệp', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    const run = (p: any) => dispatch(consumer, 'user.kyc.reviewed', { userId: 'u1', ...p });
    await run({ subject: 'DRIVER', verifyStatus: 'APPROVED' });
    await run({ subject: 'BUSINESS', verifyStatus: 'APPROVED' });
    await run({ subject: 'DRIVER', verifyStatus: 'REJECTED', rejectReason: 'Ảnh mờ' });
    await run({ subject: 'BUSINESS', verifyStatus: 'REJECTED' });
    const c = service.createAndNotify.mock.calls.map((x) => x[0]);
    expect(c[0]).toMatchObject({ title: 'Hồ sơ tài xế đã được duyệt', body: 'Bạn đã có thể bật nhận chuyến.', type: 'KYC_REVIEWED', userId: 'u1' });
    expect(c[1]).toMatchObject({ title: 'Hồ sơ doanh nghiệp đã được duyệt', body: 'Bạn đã có thể tạo đơn hàng.' });
    expect(c[2]).toMatchObject({ title: 'Hồ sơ tài xế bị từ chối', body: 'Lý do: Ảnh mờ. Vui lòng cập nhật và nộp lại hồ sơ.' });
    expect(c[3]).toMatchObject({ title: 'Hồ sơ doanh nghiệp bị từ chối', body: 'Lý do: không rõ. Vui lòng cập nhật và nộp lại hồ sơ.' });
    expect(c[0].data).toEqual({ subject: 'DRIVER', verifyStatus: 'APPROVED' });
    expect(gateway.notifyUser).toHaveBeenCalledWith('u1', notification);
  });

  it('user.kyc.reviewed thiếu userId thì không gọi', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'user.kyc.reviewed', { subject: 'DRIVER', verifyStatus: 'APPROVED' });
    expect(service.createAndNotify).not.toHaveBeenCalled();
  });

  it('enterprise.loyalty.voucher.issued (có tên chương trình)', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    await dispatch(consumer, 'enterprise.loyalty.voucher.issued', {
      eventId: 'e1', ownerUserId: 'u1', voucherId: 'v1', voucherCode: 'VC1', voucherAmount: 50000,
      minimumEligibleBaseShippingFee: 100000, expiresAt: '2026-12-31', campaignName: 'Tri ân',
    });
    const arg = service.createAndNotify.mock.calls[0][0];
    expect(arg).toEqual({
      eventId: 'e1',
      userId: 'u1',
      title: 'Bạn có voucher mới',
      body: `Chương trình "Tri ân": voucher VC1 giảm tối đa ${(50000).toLocaleString('vi-VN')}đ đã được cấp.`,
      type: 'LOYALTY_VOUCHER_ISSUED',
      messageKey: 'notifications.loyaltyVoucherIssued',
      messageParams: { code: 'VC1', amount: 50000, minimum: 100000, expiresAt: '2026-12-31', campaignName: 'Tri ân' },
      data: { voucherId: 'v1', href: '/dashboard/vouchers' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('u1', notification);
  });

  it('enterprise.loyalty.voucher.issued (không tên chương trình) và thiếu trường bắt buộc', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'enterprise.loyalty.voucher.issued', {
      eventId: 'e1', ownerUserId: 'u1', voucherId: 'v1', voucherCode: 'VC1', voucherAmount: 1000,
    });
    const arg = service.createAndNotify.mock.calls[0][0];
    expect(arg.body).toBe(`Voucher VC1 trị giá ${(1000).toLocaleString('vi-VN')}đ đã được cấp.`);
    expect(arg.messageParams.campaignName).toBeNull();
    expect(arg.messageParams.minimum).toBe(0);
    await dispatch(consumer, 'enterprise.loyalty.voucher.issued', { ownerUserId: 'u1', voucherId: 'v1' });
    await dispatch(consumer, 'enterprise.loyalty.voucher.issued', { eventId: 'e', voucherId: 'v1' });
    await dispatch(consumer, 'enterprise.loyalty.voucher.issued', { eventId: 'e', ownerUserId: 'u1' });
    expect(service.createAndNotify).toHaveBeenCalledTimes(1);
  });

  it('notification.broadcast khử trùng userIds, bỏ id không phải chuỗi, eventId = broadcastId:userId', async () => {
    const { consumer, service, gateway, notification } = buildConsumer();
    await dispatch(consumer, 'notification.broadcast', {
      broadcastId: 'b1', title: 'T', body: 'B', detail: 'D', type: 'PRICING', data: { x: 1 },
      userIds: ['u1', 'u2', 'u1', 5, '', null, 'u3'],
    });
    expect(service.createAndNotify).toHaveBeenCalledTimes(3);
    const calls = service.createAndNotify.mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.userId)).toEqual(['u1', 'u2', 'u3']);
    expect(calls[0]).toEqual({
      eventId: 'b1:u1', userId: 'u1', title: 'T', body: 'B', detail: 'D', type: 'PRICING', data: { x: 1 },
    });
    expect(gateway.notifyUser).toHaveBeenCalledTimes(3);
    expect(gateway.notifyUser).toHaveBeenCalledWith('u2', notification);
  });

  it('notification.broadcast dùng mặc định type=BROADCAST, data={}, detail không phải chuỗi thì bỏ', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'notification.broadcast', {
      broadcastId: 'b1', title: 'T', body: 'B', detail: 42, userIds: ['u1'],
    });
    const arg = service.createAndNotify.mock.calls[0][0];
    expect(arg.type).toBe('BROADCAST');
    expect(arg.data).toEqual({});
    expect(arg.detail).toBeUndefined();
  });

  it('notification.broadcast thiếu trường bắt buộc thì warn và không gửi', async () => {
    const { consumer, service } = buildConsumer();
    await dispatch(consumer, 'notification.broadcast', { title: 'T', body: 'B', userIds: ['u1'] });
    await dispatch(consumer, 'notification.broadcast', { broadcastId: 'b', title: 'T', body: 'B', userIds: [1, 2] });
    await dispatch(consumer, 'notification.broadcast', { broadcastId: 'b', title: 'T', body: 'B', userIds: 'u1' });
    expect(service.createAndNotify).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('notification.broadcast xử lý theo lô 10 và ném lỗi (để vào DLQ) khi có người nhận lỗi', async () => {
    const { consumer, service } = buildConsumer();
    const userIds = Array.from({ length: 25 }, (_, i) => `u${i}`);
    let inFlight = 0;
    let maxInFlight = 0;
    service.createAndNotify.mockImplementation(async (input: any) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      if (input.userId === 'u3') throw new Error('mongo down');
      return {};
    });
    await expect(
      dispatch(consumer, 'notification.broadcast', { broadcastId: 'b1', title: 'T', body: 'B', userIds }),
    ).rejects.toThrow('Broadcast b1: 1 người nhận lỗi.');
    expect(service.createAndNotify).toHaveBeenCalledTimes(25);
    expect(maxInFlight).toBe(10);
  });

  it('routing key lạ chỉ warn', async () => {
    const { consumer, service, gateway } = buildConsumer();
    await dispatch(consumer, 'something.unknown', {});
    expect(warn).toHaveBeenCalledWith('No handler for routing key "something.unknown".');
    expect(service.createAndNotify).not.toHaveBeenCalled();
    expect(gateway.notifyUser).not.toHaveBeenCalled();
  });

  it('registry suy ra đúng 11 routing key và ném lỗi khi trùng key', () => {
    const { consumer } = buildConsumer();
    expect([...(consumer as any).routingKeys].sort()).toEqual([
      'chat.call.missed', 'chat.message.created', 'dispatch.offer.created', 'driver.assigned',
      'enterprise.loyalty.voucher.issued', 'manifest.completed', 'manifest.created',
      'notification.broadcast', 'order.status.changed', 'user.kyc.reviewed', 'wallet.transaction.recorded',
    ]);
    expect(() => new NotificationConsumer([new IgnoredEventsHandler(), new IgnoredEventsHandler()]))
      .toThrow('Routing key "driver.assigned"');
  });
});
