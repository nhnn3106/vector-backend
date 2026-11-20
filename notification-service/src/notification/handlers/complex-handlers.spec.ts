import { Logger } from '@nestjs/common';
import { DriverDirectory } from '../driver-directory.service';
import { DriverNotifier } from './driver-notifier.service';
import { OfferCreatedHandler } from './offer-created.handler';
import { MissedCallHandler } from './missed-call.handler';
import { KycReviewedHandler } from './kyc-reviewed.handler';
import { LoyaltyVoucherHandler } from './loyalty-voucher.handler';
import { BROADCAST_CONCURRENCY, BroadcastHandler } from './broadcast.handler';

function mocks() {
  const notification = { id: 'n1' };
  const service: any = { createAndNotify: jest.fn().mockResolvedValue(notification) };
  const gateway: any = { notifyUser: jest.fn() };
  return { service, gateway, notification };
}

describe('handlers phức tạp', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('OfferCreatedHandler: chuyến mới, đơn ghép, hết hạn', async () => {
    const { service, gateway } = mocks();
    const directory = { resolveDriverUserId: jest.fn().mockResolvedValue('u-d') } as unknown as DriverDirectory;
    const handler = new OfferCreatedHandler(new DriverNotifier(service, gateway, directory));
    expect(handler.routingKeys).toEqual(['dispatch.offer.created']);
    await handler.handle({ driverId: 'd1', manifestCode: 'MF', totalOrders: 2, totalDistanceKm: 3 });
    expect(service.createAndNotify.mock.calls[0][0]).toMatchObject({
      userId: 'u-d', title: 'Có đơn mới cho bạn', body: 'Chuyến MF: 2 đơn, 3.0 km.', type: 'DISPATCH_OFFER',
      push: { priority: 'high', ttl: undefined, channelId: 'dispatch-offers' },
    });
    await handler.handle({ driverId: 'd1', kind: 'ADDON' });
    expect(service.createAndNotify.mock.calls[1][0]).toMatchObject({
      title: 'Đơn ghép mới trên lộ trình', body: '1 đơn ghép.',
    });
    await handler.handle({ driverId: 'd1', expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(service.createAndNotify).toHaveBeenCalledTimes(2);
    expect(gateway.notifyUser).toHaveBeenCalledTimes(2);
  });

  it('MissedCallHandler', async () => {
    const { service, gateway, notification } = mocks();
    const handler = new MissedCallHandler(service, gateway);
    expect(handler.routingKeys).toEqual(['chat.call.missed']);
    await handler.handle({ recipientId: 'r1', callerRole: 'ROLE_DRIVER', orderId: 'o1', callerId: 'c' });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'r1', title: 'Cuộc gọi nhỡ', body: 'Tài xế đã gọi cho bạn về đơn o1.', type: 'MISSED_CALL',
      data: { kind: 'MISSED_CALL', orderId: 'o1', orderCode: undefined, callerId: 'c' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('r1', notification);
  });

  it('KycReviewedHandler', async () => {
    const { service, gateway, notification } = mocks();
    const handler = new KycReviewedHandler(service, gateway);
    expect(handler.routingKeys).toEqual(['user.kyc.reviewed']);
    await handler.handle({ userId: 'u1', subject: 'BUSINESS', verifyStatus: 'REJECTED', rejectReason: 'sai' });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'u1', title: 'Hồ sơ doanh nghiệp bị từ chối',
      body: 'Lý do: sai. Vui lòng cập nhật và nộp lại hồ sơ.', type: 'KYC_REVIEWED',
      data: { subject: 'BUSINESS', verifyStatus: 'REJECTED' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('u1', notification);
    service.createAndNotify.mockClear();
    await handler.handle({ subject: 'DRIVER' });
    expect(service.createAndNotify).not.toHaveBeenCalled();
  });

  it('LoyaltyVoucherHandler', async () => {
    const { service, gateway } = mocks();
    const handler = new LoyaltyVoucherHandler(service, gateway);
    expect(handler.routingKeys).toEqual(['enterprise.loyalty.voucher.issued']);
    await handler.handle({ eventId: 'e', ownerUserId: 'u1', voucherId: 'v', voucherCode: 'C', voucherAmount: 1000 });
    expect(service.createAndNotify.mock.calls[0][0]).toMatchObject({
      eventId: 'e', userId: 'u1', type: 'LOYALTY_VOUCHER_ISSUED', messageKey: 'notifications.loyaltyVoucherIssued',
      data: { voucherId: 'v', href: '/dashboard/vouchers' },
    });
    await handler.handle({ eventId: 'e', ownerUserId: 'u1' });
    expect(service.createAndNotify).toHaveBeenCalledTimes(1);
    expect(gateway.notifyUser).toHaveBeenCalledTimes(1);
  });

  it('BroadcastHandler: khử trùng, lô BROADCAST_CONCURRENCY, ném lỗi khi có người lỗi', async () => {
    expect(BROADCAST_CONCURRENCY).toBe(10);
    const { service, gateway } = mocks();
    const handler = new BroadcastHandler(service, gateway);
    expect(handler.routingKeys).toEqual(['notification.broadcast']);
    await handler.handle({ broadcastId: 'b', title: 'T', body: 'B', userIds: ['a', 'a', 'b', 7] });
    expect(service.createAndNotify.mock.calls.map((c) => c[0].eventId)).toEqual(['b:a', 'b:b']);
    service.createAndNotify.mockRejectedValueOnce(new Error('x'));
    await expect(
      handler.handle({ broadcastId: 'b2', title: 'T', body: 'B', userIds: ['a', 'b'] }),
    ).rejects.toThrow('Broadcast b2: 1 người nhận lỗi.');
    service.createAndNotify.mockClear();
    await handler.handle({ broadcastId: 'b3', title: 'T', body: 'B', userIds: [] });
    expect(service.createAndNotify).not.toHaveBeenCalled();
  });
});
