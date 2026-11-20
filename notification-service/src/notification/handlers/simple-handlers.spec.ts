import { Logger } from '@nestjs/common';
import { DriverDirectory } from '../driver-directory.service';
import { DriverNotifier } from './driver-notifier.service';
import { ManifestCompletedHandler } from './manifest-completed.handler';
import { OrderStatusChangedHandler } from './order-status-changed.handler';
import { ChatMessageHandler } from './chat-message.handler';
import { WalletTransactionHandler } from './wallet-transaction.handler';

function mocks() {
  const notification = { id: 'n1' };
  const service: any = { createAndNotify: jest.fn().mockResolvedValue(notification) };
  const gateway: any = { notifyUser: jest.fn() };
  return { service, gateway, notification };
}

describe('handlers đơn giản', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('ManifestCompletedHandler: routing key và gọi theo tài xế', async () => {
    const { service, gateway, notification } = mocks();
    const directory = { resolveDriverUserId: jest.fn().mockResolvedValue('u-d') } as unknown as DriverDirectory;
    const handler = new ManifestCompletedHandler(new DriverNotifier(service, gateway, directory));
    expect(handler.routingKeys).toEqual(['manifest.completed']);
    await handler.handle({ driverId: 'd1', manifestId: 'm1' });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'u-d', title: 'Chuyến hàng hoàn thành', body: 'Chuyến hàng của bạn đã hoàn thành.',
      type: 'MANIFEST_COMPLETED', data: { manifestId: 'm1' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('u-d', notification);
  });

  it('ManifestCompletedHandler: không tra được userId thì không gửi', async () => {
    const { service, gateway } = mocks();
    const directory = { resolveDriverUserId: jest.fn().mockResolvedValue(undefined) } as unknown as DriverDirectory;
    const handler = new ManifestCompletedHandler(new DriverNotifier(service, gateway, directory));
    await handler.handle({ driverId: 'd1', manifestId: 'm1' });
    await handler.handle({ manifestId: 'm1' });
    expect(service.createAndNotify).not.toHaveBeenCalled();
  });

  it('OrderStatusChangedHandler', async () => {
    const { service, gateway, notification } = mocks();
    const handler = new OrderStatusChangedHandler(service, gateway);
    expect(handler.routingKeys).toEqual(['order.status.changed']);
    await handler.handle({ customerId: 'c1', orderId: 'o1', orderCode: 'ORD-1', status: 'X' });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'c1', title: 'Cập nhật đơn hàng', body: 'Đơn hàng ORD-1 có cập nhật mới.',
      type: 'ORDER_STATUS_CHANGED', data: { orderId: 'o1', orderCode: 'ORD-1', status: 'X' },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('c1', notification);
    service.createAndNotify.mockClear();
    await handler.handle({ orderId: 'o1' });
    expect(service.createAndNotify).not.toHaveBeenCalled();
  });

  it('ChatMessageHandler', async () => {
    const { service, gateway } = mocks();
    const handler = new ChatMessageHandler(service, gateway);
    expect(handler.routingKeys).toEqual(['chat.message.created']);
    await handler.handle({ recipientId: 'r1', content: 'hi', orderId: 'o1', senderId: 's1' });
    await handler.handle({ recipientId: 'r1', content: 'hi', incidentId: 'i1', threadCode: 'SC-1', senderId: 's1' });
    expect(service.createAndNotify.mock.calls[0][0]).toEqual({
      userId: 'r1', title: 'Tin nhắn mới', body: 'hi', type: 'CHAT_MESSAGE', data: { orderId: 'o1', senderId: 's1' },
    });
    expect(service.createAndNotify.mock.calls[1][0].title).toBe('Quản trị viên · Sự cố SC-1');
    expect(gateway.notifyUser).toHaveBeenCalledTimes(2);
  });

  it('WalletTransactionHandler', async () => {
    const { service, gateway, notification } = mocks();
    const handler = new WalletTransactionHandler(service, gateway);
    expect(handler.routingKeys).toEqual(['wallet.transaction.recorded']);
    await handler.handle({ userId: 'u1', transactionId: 't', transactionType: 'TOPUP', amount: 5, isCredit: true });
    expect(service.createAndNotify).toHaveBeenCalledWith({
      userId: 'u1', title: 'Biến động số dư ví', body: '', type: 'WALLET_TRANSACTION',
      data: { transactionId: 't', transactionType: 'TOPUP', amount: 5, isCredit: true },
    });
    expect(gateway.notifyUser).toHaveBeenCalledWith('u1', notification);
    service.createAndNotify.mockClear();
    await handler.handle({});
    expect(service.createAndNotify).not.toHaveBeenCalled();
  });
});
