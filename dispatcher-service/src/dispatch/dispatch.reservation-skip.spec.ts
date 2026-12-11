jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));
jest.mock('amqplib', () => ({
  connect: jest.fn().mockRejectedValue(new Error('Offline test: broker disabled')),
}));

import { ConflictException } from '@nestjs/common';
import { DispatchService } from './dispatch.service';

/**
 * Kiểm thử tải 26/11/2026: vòng điều phối lại và luồng đơn mới giải VRP trùng kiện;
 * lượt ghi sau đụng SHIPMENT_UNIT_ALREADY_RESERVED và ném lỗi làm hỏng cả lượt.
 */
function build(transactionError: unknown) {
  const manifestRepo = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((value: any) => value),
    manager: { transaction: jest.fn().mockRejectedValue(transactionError) },
  };
  const orderRepo = { count: jest.fn().mockResolvedValue(0) };
  const service = new DispatchService(
    manifestRepo as any, {} as any, orderRepo as any, {} as any, {} as any, {} as any, {} as any, {} as any,
  ) as any;
  jest.spyOn(service, 'withManifestPersistLock').mockImplementation((fn: any) => fn());
  jest.spyOn(service, 'findOpenManifestForUnits').mockResolvedValue(null);
  jest.spyOn(service, 'findRecentlyDeclinedOffers').mockResolvedValue(new Map());
  jest.spyOn(service, 'buildStopSnapshots').mockReturnValue([{ orderId: 'p-1', type: 'PICKUP', sequence: 1 }]);
  return service;
}

const plan = { vehicleId: 'v1', driverId: 'drv-1', orderIds: ['u1'], stops: [] };
const orders = [{ orderId: 'u1', parentOrderId: 'p-1' }] as any[];
const retry = { attempt: 1, excludedVehicleIds: [], excludedDriverIds: [] } as any;
const persist = (service: any) => service.persistNewManifest(plan, orders, [], {} as any, retry);

describe('persistNewManifest — kiện bị lượt khác giữ trong lúc giải VRP', () => {
  it('bỏ riêng chuyến đó (trả null) thay vì làm hỏng cả lượt', async () => {
    const service = build(new ConflictException('SHIPMENT_UNIT_ALREADY_RESERVED'));
    await expect(persist(service)).resolves.toBeNull();
  });

  it('đơn đã huỷ trong lúc giải cũng chỉ bỏ chuyến đó', async () => {
    const service = build(new ConflictException('ORDER_NOT_ELIGIBLE'));
    await expect(persist(service)).resolves.toBeNull();
  });

  it('lỗi khác vẫn ném ra như cũ', async () => {
    const service = build(new ConflictException('UNIT_RESERVATION_TRANSACTION_REQUIRED'));
    await expect(persist(service)).rejects.toThrow('UNIT_RESERVATION_TRANSACTION_REQUIRED');
  });
});

describe('queuedNewOrderUnitIds — vòng điều phối lại nhường kiện cho luồng đơn mới', () => {
  it('gồm kiện còn trong hàng và kiện của lô đang giải', () => {
    const service = build(null);
    service.pendingNewOrders.push({ orders: [{ orderId: 'q1' }, { orderId: 'q2' }], resolve: jest.fn(), reject: jest.fn() });
    service.newOrderBatchInFlight = [{ orderId: 'f1' }];
    expect([...service.queuedNewOrderUnitIds()].sort()).toEqual(['f1', 'q1', 'q2']);
  });
});
