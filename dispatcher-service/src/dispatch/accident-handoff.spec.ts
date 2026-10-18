import { BadRequestException, ConflictException } from '@nestjs/common';
import { Manifest } from '../entities/manifest.entity';
import { DispatchService } from './dispatch.service';

jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));
jest.mock('amqplib', () => ({
  connect: jest.fn().mockRejectedValue(new Error('Offline test: broker disabled')),
}));

/**
 * Tai nạn / hỏng xe khi hàng đã lấy mà không có vị trí GPS: giữ đơn chờ điều
 * phối viên nhập điểm bàn giao thay vì tự điều về điểm lấy gốc; xoá toạ độ
 * bàn giao khi tài xế thay đã lấy hàng.
 */
type AnyRepo = Record<string, jest.Mock> & { manager?: any };

function makeRepo(): AnyRepo {
  return {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    create: jest.fn((value: any) => value),
    save: jest.fn(async (value: any) => value),
    update: jest.fn(async () => ({ affected: 1 })),
    count: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
}

function makeQueryBuilder(result: any = null) {
  const qb: Record<string, jest.Mock> = {};
  for (const method of ['update', 'set', 'where', 'andWhere', 'innerJoinAndSelect', 'orderBy']) {
    qb[method] = jest.fn(() => qb);
  }
  qb.execute = jest.fn(async () => ({ affected: 1 }));
  qb.getOne = jest.fn(async () => result);
  return qb;
}

function buildService() {
  const manifestRepo = makeRepo();
  const stopRepo = makeRepo();
  const orderRepo = makeRepo();
  const addonOfferRepo = makeRepo();
  const arrivalExceptionRepo = makeRepo();
  const gateway = {
    emitManifestUpdated: jest.fn(),
    emitManifestUpdatedToStaff: jest.fn(),
    emitManualInterventionRequired: jest.fn(),
  };
  const stopStatusEventOutbox = { transition: jest.fn() };
  manifestRepo.manager = {
    transaction: jest.fn(async (work: any) =>
      work({ getRepository: (entity: any) => (entity === Manifest ? manifestRepo : stopRepo) }),
    ),
  };
  const service = new DispatchService(
    manifestRepo as any,
    stopRepo as any,
    orderRepo as any,
    addonOfferRepo as any,
    arrivalExceptionRepo as any,
    gateway as any,
    { verifyArrival: jest.fn(), getCurrentDistanceInfo: jest.fn(), exceptionMaxDistance: 300 } as any,
    stopStatusEventOutbox as any,
  );
  const channel = { publish: jest.fn() };
  jest.spyOn(service as any, 'ensureRabbitPublisherChannel').mockResolvedValue(channel);
  return { service, manifestRepo, stopRepo, orderRepo, addonOfferRepo, gateway, stopStatusEventOutbox, channel };
}

const MERCHANT = { lat: 10.7725, lng: 106.698 };
const CUSTOMER = { lat: 10.795, lng: 106.7218 };

const stop = (id: string, stopType: string, status: string, at: { lat: number; lng: number }) => ({
  id,
  manifestId: 'manifest-1',
  orderId: 'order-1',
  orderCode: 'ORD-1',
  shipmentUnitIds: ['unit-1'],
  stopType,
  status,
  lat: at.lat,
  lng: at.lng,
  address: stopType,
  weightKg: 5,
  volumeCbm: 0.03,
  shippingFee: 30000,
  paymentMethod: 'PREPAID',
  declaredValue: 300000,
  businessUserId: 'biz-1',
});

describe('Accident / breakdown without any GPS', () => {
  afterEach(() => jest.restoreAllMocks());

  it('holds picked-up goods for a manual handoff instead of redispatching them to the merchant', async () => {
    const { service, manifestRepo, orderRepo, gateway } = buildService();
    manifestRepo.findOne.mockResolvedValue({
      id: 'manifest-1',
      manifestCode: 'MNF-1',
      driverId: 'driver-A',
      vehicleId: 'vehicle-A',
      zoneId: 'HCM-ALL',
      serviceType: 'STANDARD',
      status: 'IN_PROGRESS',
      stops: [stop('p', 'PICKUP', 'COMPLETED', MERCHANT), stop('d', 'DELIVERY', 'IN_PROGRESS', CUSTOMER)],
    });
    const qb = makeQueryBuilder();
    orderRepo.createQueryBuilder.mockReturnValue(qb);
    const plan = jest.spyOn(service as any, 'planAutoDispatch').mockResolvedValue(undefined);

    await service.abortManifestForAccident(
      'driver-A',
      'vehicle-A',
      ['order-1'],
      null,
      null,
      { driverName: 'Nguyễn Văn A', driverPhone: '0900111222', vehiclePlateNumber: '51D-DEMO-02' },
      'BREAKDOWN',
    );

    expect(qb.set).toHaveBeenCalledWith(
      expect.objectContaining({
        dispatchStatus: 'AWAITING_HANDOFF',
        waitingReason: 'NO_HANDOFF_LOCATION',
        handoffLat: null,
        handoffLng: null,
        handoffContactName: 'Tài xế cũ: Nguyễn Văn A — Xe 51D-DEMO-02',
        handoffContactPhone: '0900111222',
      }),
    );
    expect(qb.where).toHaveBeenCalledWith('order_id IN (:...ids)', { ids: ['order-1'] });
    expect(plan).not.toHaveBeenCalled();
    expect(gateway.emitManualInterventionRequired).toHaveBeenCalledWith(
      expect.objectContaining({ orderIds: ['order-1'], reason: expect.stringContaining('hỏng xe') }),
      expect.anything(),
    );
  });

  it('the 20s recovery skips picked-up units awaiting a handoff point but still dispatches CREATED units', async () => {
    const { service, manifestRepo, addonOfferRepo, orderRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([
      { orderId: 'order-6', dispatchStatus: 'AWAITING_HANDOFF', handoffLat: null, handoffLng: null },
    ]);
    const delayedOrder = {
      status: 'DELAYED',
      id: 'order-6',
      orderCode: 'ORD-6',
      customerId: 'cust-1',
      contact: {
        senderLat: MERCHANT.lat,
        senderLng: MERCHANT.lng,
        receiverLat: CUSTOMER.lat,
        receiverLng: CUSTOMER.lng,
        senderAddress: 'Merchant',
      },
      items: [
        { id: 'item-a', weight: 5, length: 30, width: 30, height: 30, quantity: 1, declaredValue: 30000 },
        { id: 'item-b', weight: 5, length: 30, width: 30, height: 30, quantity: 1, declaredValue: 30000 },
      ],
      shipmentUnits: [
        { id: 'unit-a', orderItemId: 'item-a', status: 'PICKED_UP', unitCode: 'ORD-6-P001' },
        { id: 'unit-b', orderItemId: 'item-b', status: 'CREATED', unitCode: 'ORD-6-P002' },
      ],
    };
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({ data: { content: url.includes('status=DELAYED') ? [delayedOrder] : [] } }),
      })) as any);

    const candidates = await (service as any).gatherCandidateOrders({});

    expect(candidates.map((c: any) => c.shipmentUnitIds ?? c.shipmentUnitId ?? c.orderCode)).toHaveLength(1);
    expect(JSON.stringify(candidates)).not.toContain('unit-a');
    expect(JSON.stringify(candidates)).toContain('unit-b');
    expect(candidates[0].pickup).toMatchObject({ lat: MERCHANT.lat, lng: MERCHANT.lng });
  });
});

describe('Dispatcher enters the handoff point', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects an order that is not waiting for a handoff point', async () => {
    const { service, orderRepo } = buildService();
    orderRepo.findOne.mockResolvedValue({ orderId: 'order-1', dispatchStatus: 'DISPATCHED' });

    await expect(service.setHandoffLocation('order-1', 10.78, 106.705)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects coordinates outside the valid range', async () => {
    const { service } = buildService();

    await expect(service.setHandoffLocation('order-1', 200, 106.705)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('saves the point, reopens auto-dispatch and tells order-service who handed over the goods', async () => {
    const { service, orderRepo, stopRepo, channel } = buildService();
    orderRepo.findOne.mockResolvedValue({ orderId: 'order-1', dispatchStatus: 'AWAITING_HANDOFF' });
    const qb = makeQueryBuilder();
    orderRepo.createQueryBuilder.mockReturnValue(qb);
    stopRepo.createQueryBuilder.mockReturnValue(
      makeQueryBuilder({ orderCode: 'ORD-1', manifest: { driverId: 'driver-A', manifestCode: 'MNF-1' } }),
    );
    const recovery = jest.spyOn(service, 'triggerFastRecoveryCheck').mockImplementation(() => undefined);

    await service.setHandoffLocation('order-1', 10.78, 106.705);

    expect(qb.set).toHaveBeenCalledWith(
      expect.objectContaining({
        handoffLat: 10.78,
        handoffLng: 106.705,
        dispatchStatus: 'WAITING_FOR_DRIVER',
        waitingReason: null,
      }),
    );
    expect(channel.publish).toHaveBeenCalledWith(
      'vector.events',
      'dispatch.handoff.located',
      expect.any(Buffer),
      expect.anything(),
    );
    const payload = JSON.parse(channel.publish.mock.calls[0][2].toString());
    expect(payload).toMatchObject({ orderId: 'order-1', fromDriverId: 'driver-A', lat: 10.78, lng: 106.705, source: 'MANUAL' });
    expect(recovery).toHaveBeenCalled();
  });
});

describe('Handoff point is cleared once the replacement driver collects the goods', () => {
  afterEach(() => jest.restoreAllMocks());

  it('clears the crash-site point when a PICKUP at that point completes', async () => {
    const { service, orderRepo, manifestRepo, stopStatusEventOutbox } = buildService();
    const crashPickup = { ...stop('p2', 'PICKUP', 'COMPLETED', { lat: 10.78, lng: 106.705 }), manifestId: 'manifest-2' };
    stopStatusEventOutbox.transition.mockResolvedValue({ stop: crashPickup, changed: true, previousStatus: 'ARRIVED' });
    manifestRepo.findOne.mockResolvedValue(null);
    const qb = makeQueryBuilder();
    orderRepo.createQueryBuilder.mockReturnValue(qb);

    await service.updateStopStatus('p2', 'COMPLETED');

    expect(qb.set).toHaveBeenCalledWith({
      handoffLat: null,
      handoffLng: null,
      handoffContactName: null,
      handoffContactPhone: null,
    });
    expect(qb.where).toHaveBeenCalledWith('order_id = :orderId', { orderId: 'order-1' });
    expect(qb.andWhere).toHaveBeenCalledWith('ABS(handoff_lat - :lat) < 0.000001', { lat: 10.78 });
  });
});
