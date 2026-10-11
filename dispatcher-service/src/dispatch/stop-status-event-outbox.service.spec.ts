import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { StopStatusEventOutboxService } from './stop-status-event-outbox.service';

/**
 * In-memory EntityManager double — just enough of TypeORM for the outbox
 * transaction, so the failed-delivery RETURN insertion is covered without
 * Postgres (the integration spec covers locking/rollback against a real DB).
 */
function fakeDatabase(stops: any[], manifests: any[] = [{ id: 'manifest-1', driverId: 'driver-1' }]) {
  const events: any[] = [];
  const matches = (row: any, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => row[key] === value);
  let nextId = 1;
  const manager = {
    query: jest.fn(async (sql: string, params: any[]) => {
      if (sql.startsWith('SELECT')) return [];
      events.push(JSON.parse(params[2]));
      return [];
    }),
    findOne: jest.fn(async (entity: any, options: any) => {
      const rows = entity === Manifest ? manifests : stops;
      return rows.find((row) => matches(row, options.where)) ?? null;
    }),
    find: jest.fn(async (_entity: any, options: any) =>
      stops.filter((row) => matches(row, options.where)),
    ),
    create: jest.fn((_entity: any, value: any) => ({ ...value })),
    save: jest.fn(async (_entity: any, value: any) => {
      if (!value.id) {
        value.id = `new-${nextId++}`;
        stops.push(value);
      }
      return value;
    }),
  };
  const dataSource = { transaction: async (work: any) => work(manager) };
  return { service: new StopStatusEventOutboxService(dataSource as any), events, stops };
}

const PICKUP = {
  id: 'pickup-1', manifestId: 'manifest-1', orderId: 'order-1', orderCode: 'ORD-1',
  stopType: 'PICKUP', sequenceOrder: 1, status: 'SUCCESS', shipmentUnitIds: ['u1', 'u2'],
  address: '12 Nguyễn Huệ', lat: 10.77, lng: 106.70, customerName: 'Shop A', customerPhone: '0901',
};
const deliveryStop = (over: Partial<ManifestStop> = {}) => ({
  id: 'delivery-1', manifestId: 'manifest-1', orderId: 'order-1', orderCode: 'ORD-1',
  stopType: 'DELIVERY', sequenceOrder: 2, status: 'ARRIVED', shipmentUnitIds: ['u1', 'u2'],
  address: '99 Lê Lợi', lat: 10.78, lng: 106.69, weightKg: 4, volumeCbm: 0.02,
  customerName: 'Khách B', customerPhone: '0902', packageNames: ['Áo'],
  // Đã chờ đủ lâu theo mặc định; test thời gian chờ ghi đè mốc này.
  actualArrivalAt: new Date(Date.now() - 10 * 60_000),
  ...over,
});

describe('StopStatusEventOutboxService — failed delivery', () => {
  it('appends a RETURN stop to the pickup address at the end of the route, in the same transaction', async () => {
    const other = { id: 'delivery-2', manifestId: 'manifest-1', orderId: 'order-2', stopType: 'DELIVERY', sequenceOrder: 3, status: 'PENDING' };
    const { service, events, stops } = fakeDatabase([{ ...PICKUP }, deliveryStop(), other]);

    const result = await service.transition({
      stopId: 'delivery-1', status: 'FAILED', failureReason: 'RECIPIENT_UNREACHABLE',
      evidenceImageUrl: 'https://example.test/door.jpg',
    });

    expect(result.changed).toBe(true);
    expect(result.stop.failureReason).toBe('RECIPIENT_UNREACHABLE');
    expect(result.returnStop).toMatchObject({
      stopType: 'RETURN', status: 'PENDING', orderId: 'order-1', sequenceOrder: 4,
      shipmentUnitIds: ['u1', 'u2'], address: '12 Nguyễn Huệ', lat: 10.77, lng: 106.70,
      customerName: 'Shop A', customerPhone: '0901', weightKg: 4, volumeCbm: 0.02,
    });
    expect(stops.filter((stop) => stop.stopType === 'RETURN')).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ taskType: 'DELIVERY', newStatus: 'FAILED', failureReason: 'RECIPIENT_UNREACHABLE' });
  });

  it('rejects a failed delivery before the driver confirmed arrival', async () => {
    const { service, events } = fakeDatabase([{ ...PICKUP }, deliveryStop({ status: 'IN_PROGRESS' })]);

    await expect(service.transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'WRONG_ADDRESS' }))
      .rejects.toBeInstanceOf(ConflictException);
    expect(events).toHaveLength(0);
  });

  it('does not add a second RETURN stop when one already covers the units (e.g. enterprise cancelled first)', async () => {
    const existing = { id: 'ret-1', manifestId: 'manifest-1', orderId: 'order-1', stopType: 'RETURN', sequenceOrder: 3, status: 'PENDING', shipmentUnitIds: ['u1', 'u2'] };
    const { service, stops } = fakeDatabase([{ ...PICKUP }, deliveryStop(), existing]);

    const result = await service.transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'RECIPIENT_REFUSED' });

    expect(result.returnStop).toBeUndefined();
    expect(stops.filter((stop) => stop.stopType === 'RETURN')).toHaveLength(1);
  });

  it('takes the pickup address from the original manifest after an accident handoff', async () => {
    const oldPickup = { ...PICKUP, id: 'pickup-old', manifestId: 'manifest-old' };
    const { service } = fakeDatabase([oldPickup, deliveryStop({ sequenceOrder: 1 })]);

    const result = await service.transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'RECIPIENT_UNREACHABLE' });

    expect(result.returnStop).toMatchObject({ manifestId: 'manifest-1', address: '12 Nguyễn Huệ', sequenceOrder: 2 });
  });

  it('refuses to fail the delivery when no pickup address can be found, leaving the stop untouched', async () => {
    const stop = deliveryStop();
    const { service } = fakeDatabase([stop]);

    await expect(service.transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'OTHER' }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('does not append a RETURN stop for a non-delivery failure', async () => {
    const pickup = { ...PICKUP, status: 'ARRIVED' };
    const { service, stops } = fakeDatabase([pickup]);

    const result = await service.transition({ stopId: 'pickup-1', status: 'FAILED' });

    expect(result.returnStop).toBeUndefined();
    expect(stops).toHaveLength(1);
  });

  describe('minimum wait at the delivery point', () => {
    const originalEnv = process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS;
    afterEach(() => {
      if (originalEnv === undefined) delete process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS;
      else process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS = originalEnv;
    });

    it('rejects with 422 FAILED_DELIVERY_TOO_EARLY before 5 minutes, leaving the stop untouched', async () => {
      delete process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS;
      const stop = deliveryStop({ actualArrivalAt: new Date(Date.now() - 60_000) });
      const { service, events, stops } = fakeDatabase([{ ...PICKUP }, stop]);

      const error = await service
        .transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'RECIPIENT_UNREACHABLE' })
        .catch((e) => e);

      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect(error.getResponse()).toMatchObject({
        code: 'FAILED_DELIVERY_TOO_EARLY',
        details: { minWaitSeconds: 300 },
      });
      expect(error.getResponse().details.remainingSeconds).toBeGreaterThanOrEqual(238);
      expect(error.getResponse().details.remainingSeconds).toBeLessThanOrEqual(240);
      expect(error.getResponse().message).toMatch(/^Cần chờ người nhận tại điểm giao thêm \d phút \d+ giây nữa/);
      expect(stop.status).toBe('ARRIVED');
      expect(stop.failureReason).toBeUndefined();
      expect(stops.filter((s) => s.stopType === 'RETURN')).toHaveLength(0);
      expect(events).toHaveLength(0);
    });

    it('accepts the failure once the wait has elapsed', async () => {
      delete process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS;
      const { service } = fakeDatabase([{ ...PICKUP }, deliveryStop({ actualArrivalAt: new Date(Date.now() - 300_000) })]);

      const result = await service.transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'RECIPIENT_UNREACHABLE' });

      expect(result.changed).toBe(true);
    });

    it('honours FAILED_DELIVERY_MIN_WAIT_SECONDS, and 0 disables the check', async () => {
      process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS = '30';
      const short = fakeDatabase([{ ...PICKUP }, deliveryStop({ actualArrivalAt: new Date(Date.now() - 10_000) })]);
      await expect(short.service.transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'WRONG_ADDRESS' }))
        .rejects.toBeInstanceOf(UnprocessableEntityException);

      process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS = '0';
      const off = fakeDatabase([{ ...PICKUP }, deliveryStop({ actualArrivalAt: new Date() })]);
      await expect(off.service.transition({ stopId: 'delivery-1', status: 'FAILED', failureReason: 'WRONG_ADDRESS' }))
        .resolves.toMatchObject({ changed: true });
    });

    it('does not apply the wait to a delivery that is completed normally', async () => {
      delete process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS;
      const { service } = fakeDatabase([{ ...PICKUP }, deliveryStop({ actualArrivalAt: new Date() })]);

      await expect(service.transition({ stopId: 'delivery-1', status: 'COMPLETED', evidenceImageUrl: 'https://example.test/pod.jpg' }))
        .resolves.toMatchObject({ changed: true });
    });
  });
});
