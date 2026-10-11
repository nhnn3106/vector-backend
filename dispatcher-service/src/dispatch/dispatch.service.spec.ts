import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DispatchService } from './dispatch.service';

/**
 * First spec file for dispatcher-service (P1/P6 debt). Focuses on the manual
 * drag-and-drop paths added for flexible dispatching plus the re-dispatch
 * exhaustion contract, using in-memory repository/gateway doubles so no
 * Postgres/RabbitMQ is required.
 */

type AnyRepo = Record<string, jest.Mock>;

function makeRepo(): AnyRepo {
  return {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn((value: any) => value),
    save: jest.fn(async (value: any) => value),
    update: jest.fn(async () => ({ affected: 1 })),
    count: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
}

function makeGateway(): AnyRepo {
  return {
    emitManifestOffered: jest.fn(),
    emitManifestAccepted: jest.fn(),
    emitManifestRejected: jest.fn(),
    emitManifestAddonOffered: jest.fn(),
    emitManifestAddonResolved: jest.fn(),
    emitManifestUpdated: jest.fn(),
    broadcastManifestUpdated: jest.fn(),
    broadcastManualInterventionRequired: jest.fn(),
  };
}

function buildService() {
  const manifestRepo = makeRepo();
  const stopRepo = makeRepo();
  const orderRepo = makeRepo();
  const addonOfferRepo = makeRepo();
  const arrivalExceptionRepo = makeRepo();
  const gateway = makeGateway();
  const arrivalGeofenceService = {
    verifyArrival: jest.fn(),
    getCurrentDistanceInfo: jest.fn(),
    exceptionMaxDistance: 300,
  };
  const stopStatusEventOutbox = { transition: jest.fn() };
  const service = new DispatchService(
    manifestRepo as any,
    stopRepo as any,
    orderRepo as any,
    addonOfferRepo as any,
    arrivalExceptionRepo as any,
    gateway as any,
    arrivalGeofenceService as any,
    stopStatusEventOutbox as any,
  );
  return {
    service,
    manifestRepo,
    stopRepo,
    orderRepo,
    addonOfferRepo,
    arrivalExceptionRepo,
    gateway,
    arrivalGeofenceService,
    stopStatusEventOutbox,
  };
}

const ITEM = (over: Partial<any> = {}) => ({
  id: 'item-1',
  weight: 10,
  length: 20,
  width: 20,
  height: 20, // 0.008 m³
  quantity: 1,
  declaredValue: 100000,
  itemName: 'Hộp',
  ...over,
});

describe('DispatchService arrival concurrency', () => {
  afterEach(() => jest.restoreAllMocks());

  it('does not call geofence for a transition other than ARRIVED', async () => {
    const {
      service,
      manifestRepo,
      arrivalGeofenceService,
      stopStatusEventOutbox,
    } = buildService();
    const pendingStop = { id: 'stop-1', status: 'PENDING' };
    stopStatusEventOutbox.transition.mockResolvedValue({
      stop: { ...pendingStop, status: 'IN_PROGRESS' },
      changed: true,
      previousStatus: 'PENDING',
    });
    manifestRepo.findOne.mockResolvedValue(null);

    await service.updateStopStatus('stop-1', 'IN_PROGRESS');

    expect(arrivalGeofenceService.verifyArrival).not.toHaveBeenCalled();
    expect(stopStatusEventOutbox.transition).toHaveBeenCalledWith(
      expect.objectContaining({ stopId: 'stop-1', status: 'IN_PROGRESS' }),
    );
  });

  it('returns the winning POD stop without a second event when concurrent replay loses compare-and-set', async () => {
    const { service, manifestRepo, stopStatusEventOutbox } = buildService();
    const arrived = {
      id: 'stop-1',
      manifestId: 'manifest-1',
      status: 'ARRIVED',
      stopType: 'DELIVERY',
    };
    stopStatusEventOutbox.transition.mockResolvedValue({
      stop: {
        ...arrived,
        status: 'COMPLETED',
        evidenceImageUrl: 'https://example.test/evidence.jpg',
      },
      changed: false,
      previousStatus: 'COMPLETED',
    });
    const publish = jest
      .spyOn(service as any, 'ensureRabbitPublisherChannel')
      .mockResolvedValue(null);

    await expect(
      service.updateStopStatus('stop-1', 'COMPLETED', {
        evidenceImageUrl: 'https://example.test/evidence.jpg',
      }),
    ).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(manifestRepo.findOne).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('treats a lost ARRIVED compare-and-set as idempotent and publishes no duplicate event', async () => {
    const { service, stopRepo, manifestRepo, arrivalGeofenceService, stopStatusEventOutbox } =
      buildService();
    const inProgressStop = {
      id: 'stop-1',
      manifestId: 'manifest-1',
      status: 'IN_PROGRESS',
      stopType: 'DELIVERY',
      lat: 10.7,
      lng: 106.7,
    };
    stopRepo.findOne.mockResolvedValue(inProgressStop);
    stopRepo.find.mockResolvedValue([]);
    manifestRepo.findOne.mockResolvedValueOnce({ id: 'manifest-1', driverId: 'driver-1', status: 'IN_PROGRESS' });
    stopStatusEventOutbox.transition.mockResolvedValue({
      stop: { ...inProgressStop, status: 'ARRIVED' },
      changed: false,
      previousStatus: 'ARRIVED',
    });
    jest
      .spyOn(service as any, 'ensureRabbitPublisherChannel')
      .mockResolvedValue(null);

    await expect(
      service.updateStopStatus('stop-1', 'ARRIVED', undefined, 'driver-1'),
    ).resolves.toMatchObject({ status: 'ARRIVED' });

    expect(arrivalGeofenceService.verifyArrival).toHaveBeenCalledWith(
      inProgressStop,
      'driver-1',
    );
    expect(stopStatusEventOutbox.transition).toHaveBeenCalledTimes(1);
    expect(
      (service as any).ensureRabbitPublisherChannel,
    ).not.toHaveBeenCalled();
  });
});

const UNIT = (over: Partial<any> = {}) => ({
  id: 'unit-1',
  orderItemId: 'item-1',
  unitCode: 'U1',
  status: 'CREATED',
  ...over,
});

describe('DispatchService — manual dispatch helpers', () => {
  describe('resolveManualAssignUnits', () => {
    it('sums the whole order (item × quantity) with null unit ids when no units are selected', () => {
      const { service } = buildService();
      const order = {
        orderCode: 'ORD-1',
        items: [ITEM({ quantity: 3 })],
        shipmentUnits: [],
      };

      const result = (service as any).resolveManualAssignUnits(order);

      expect(result.unitIds).toBeNull();
      expect(result.weightKg).toBe(30);
      expect(result.declaredValue).toBe(300000);
      expect(result.volumeCbm).toBeCloseTo(0.024, 6);
      // quantity 3 = 3 kiện vật lý phải xếp vào thùng.
      expect(result.parcels).toHaveLength(3);
    });

    it('only counts the selected shipment units and carries their ids', () => {
      const { service } = buildService();
      const order = {
        orderCode: 'ORD-1',
        items: [
          ITEM(),
          ITEM({ id: 'item-2', weight: 5, declaredValue: 50000 }),
        ],
        shipmentUnits: [UNIT(), UNIT({ id: 'unit-2', orderItemId: 'item-2' })],
      };

      const result = (service as any).resolveManualAssignUnits(order, [
        'unit-2',
      ]);

      expect(result.unitIds).toEqual(['unit-2']);
      expect(result.weightKg).toBe(5);
      expect(result.declaredValue).toBe(50000);
    });

    it('rejects a unit that is not found on the order', () => {
      const { service } = buildService();
      const order = {
        orderCode: 'ORD-1',
        items: [ITEM()],
        shipmentUnits: [UNIT()],
      };
      expect(() =>
        (service as any).resolveManualAssignUnits(order, ['ghost']),
      ).toThrow(NotFoundException);
    });

    it('rejects a unit that has already left the CREATED state', () => {
      const { service } = buildService();
      const order = {
        orderCode: 'ORD-1',
        items: [ITEM()],
        shipmentUnits: [UNIT({ status: 'ASSIGNED' })],
      };
      expect(() =>
        (service as any).resolveManualAssignUnits(order, ['unit-1']),
      ).toThrow(ConflictException);
    });
  });

  describe('buildUnitOrderInputs', () => {
    it('maps each selected unit to a routing order that keeps the parent order id', () => {
      const { service } = buildService();
      const order = {
        id: 'order-uuid',
        orderCode: 'ORD-1',
        customerId: 'biz-1',
        shippingFee: 15000,
        paymentMethod: 'COD',
        contact: {
          senderLat: 10.8,
          senderLng: 106.6,
          senderAddress: 'A',
          receiverLat: 10.7,
          receiverLng: 106.7,
          receiverAddress: 'B',
        },
        items: [ITEM()],
        shipmentUnits: [UNIT(), UNIT({ id: 'unit-2', status: 'CREATED' })],
      };

      const inputs = (service as any).buildUnitOrderInputs(order, ['unit-1']);

      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({
        orderId: 'unit-1',
        parentOrderId: 'order-uuid',
        shipmentUnitId: 'unit-1',
        businessUserId: 'biz-1',
        paymentMethod: 'COD',
      });
    });

    it('falls back to a single order-level routing input for legacy orders without units', () => {
      const { service } = buildService();
      const order = {
        id: 'order-uuid',
        orderCode: 'ORD-1',
        contact: {
          senderLat: 10.8,
          senderLng: 106.6,
          senderAddress: 'A',
          receiverLat: 10.7,
          receiverLng: 106.7,
          receiverAddress: 'B',
        },
        items: [ITEM({ quantity: 2 })],
        shipmentUnits: [],
      };

      const inputs = (service as any).buildUnitOrderInputs(order);

      expect(inputs).toHaveLength(1);
      expect(inputs[0].orderId).toBe('order-uuid');
      expect(inputs[0].weightKg).toBe(20);
    });
  });

  describe('clusterOrdersByPickup', () => {
    it('keeps nearby pickups in one cluster and splits far ones', () => {
      const { service } = buildService();
      const near = {
        orderId: 'a',
        pickup: { lat: 10.8, lng: 106.6 },
        delivery: { lat: 10.7, lng: 106.7 },
      };
      const alsoNear = {
        orderId: 'b',
        pickup: { lat: 10.801, lng: 106.601 },
        delivery: { lat: 10.7, lng: 106.7 },
      };
      const far = {
        orderId: 'c',
        pickup: { lat: 10.95, lng: 106.75 },
        delivery: { lat: 10.7, lng: 106.7 },
      };

      const clusters = (service as any).clusterOrdersByPickup([
        near,
        alsoNear,
        far,
      ]);

      expect(clusters).toHaveLength(2);
      const sizes = clusters.map((c: any) => c.orders.length).sort();
      expect(sizes).toEqual([1, 2]);
    });
  });

  describe('stopMatchesInstruction', () => {
    it('matches the whole order by orderId', () => {
      const { service } = buildService();
      const stop = { orderId: 'o1', shipmentUnitIds: null };
      expect(
        (service as any).stopMatchesInstruction(stop, 'o1', new Set(), true),
      ).toBe(true);
      expect(
        (service as any).stopMatchesInstruction(stop, 'o2', new Set(), true),
      ).toBe(false);
    });

    it('matches a partial cancellation by shipment unit id', () => {
      const { service } = buildService();
      const stop = { orderId: 'o1', shipmentUnitIds: ['u1', 'u2'] };
      expect(
        (service as any).stopMatchesInstruction(
          stop,
          'o1',
          new Set(['u2']),
          false,
        ),
      ).toBe(true);
      expect(
        (service as any).stopMatchesInstruction(
          stop,
          'o1',
          new Set(['u9']),
          false,
        ),
      ).toBe(false);
    });
  });
});

describe('DispatchService — manualAssignOrder (drop onto a vehicle)', () => {
  const OK_VEHICLE = {
    id: 'veh-1',
    plateNumber: '51K-1',
    currentDriverId: 'drv-1',
    status: 'ACTIVE',
    maxWeight: 1000,
    boxLength: 200,
    boxWidth: 200,
    boxHeight: 200,
  };
  const ORDER = {
    id: 'order-uuid',
    orderCode: 'ORD-1',
    customerId: 'biz-1',
    shippingFee: 15000,
    paymentMethod: 'PREPAID',
    contact: {
      senderLat: 10.8,
      senderLng: 106.6,
      senderAddress: 'A',
      receiverLat: 10.7,
      receiverLng: 106.7,
      receiverAddress: 'B',
    },
    items: [ITEM()],
    shipmentUnits: [UNIT()],
  };

  function mockFetchSequence(order: any, vehicle: any, packing?: any) {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/orders/'))
        return { ok: true, json: async () => order } as any;
      if (u.includes('/vehicles/'))
        return { ok: true, json: async () => vehicle } as any;
      if (u.includes('/routing/check-packing') && packing)
        return { ok: true, json: async () => packing } as any;
      return { ok: false, status: 500, json: async () => ({}) } as any;
    }) as any;
  }

  function packingCalls() {
    return (global.fetch as jest.Mock).mock.calls.filter(([url]: any[]) =>
      String(url).includes('/routing/check-packing'),
    );
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('creates an OFFERED manifest whose stops carry the selected unit ids', async () => {
    const { service, manifestRepo, stopRepo, gateway } = buildService();
    mockFetchSequence(ORDER, OK_VEHICLE);
    manifestRepo.findOne.mockResolvedValue(null); // no conflicting active manifest
    manifestRepo.find.mockResolvedValue([]); // no other active manifest already carries this order
    manifestRepo.save.mockImplementation(async (m: any) => ({
      ...m,
      id: 'mnf-1',
    }));

    const manifest = await service.manualAssignOrder(
      'order-uuid',
      'veh-1',
      undefined,
      ['unit-1'],
    );

    expect(manifest.status).toBe('OFFERED');
    const savedStops = stopRepo.save.mock.calls[0][0];
    expect(savedStops).toHaveLength(2);
    expect(savedStops[0].shipmentUnitIds).toEqual(['unit-1']);
    expect(gateway.emitManifestOffered).toHaveBeenCalledWith(
      'drv-1',
      expect.anything(),
    );
  });

  it('hard-blocks with 400 when the order is over the vehicle weight limit', async () => {
    const { service, manifestRepo } = buildService();
    const heavyOrder = { ...ORDER, items: [ITEM({ weight: 5000 })] };
    mockFetchSequence(heavyOrder, OK_VEHICLE);
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);

    await expect(
      service.manualAssignOrder('order-uuid', 'veh-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a vehicle without declared payload/cargo box, like auto-dispatch skips it', async () => {
    const { service, manifestRepo } = buildService();
    mockFetchSequence(ORDER, { ...OK_VEHICLE, maxWeight: null });
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);

    await expect(
      service.manualAssignOrder('order-uuid', 'veh-1'),
    ).rejects.toThrow(/chưa khai báo đủ tải trọng/);
    expect(manifestRepo.save).not.toHaveBeenCalled();
  });

  it('does not ask AI Routing to pack a single parcel', async () => {
    const { service, manifestRepo } = buildService();
    mockFetchSequence(ORDER, OK_VEHICLE);
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);
    manifestRepo.save.mockImplementation(async (m: any) => ({ ...m, id: 'mnf-1' }));

    await service.manualAssignOrder('order-uuid', 'veh-1');

    expect(packingCalls()).toHaveLength(0);
  });

  it('blocks parcels whose volume fits but that cannot be arranged together in the box', async () => {
    const { service, manifestRepo } = buildService();
    // 4 khối 120cm: 6.9 m³ < 8 m³ của thùng 200³, nhưng không xếp chung được.
    const cubes = {
      ...ORDER,
      items: [ITEM({ length: 120, width: 120, height: 120, quantity: 4, itemName: 'Tủ' })],
      shipmentUnits: [],
    };
    mockFetchSequence(cubes, OK_VEHICLE, {
      is_feasible: false,
      failed_orders: ['parcel-2', 'parcel-3'],
    });
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);

    await expect(
      service.manualAssignOrder('order-uuid', 'veh-1'),
    ).rejects.toThrow(/Không xếp được.*Tủ/);
    expect(manifestRepo.save).not.toHaveBeenCalled();

    const body = JSON.parse(packingCalls()[0][1].body);
    expect(body.orders).toHaveLength(4);
    expect(body.orders[0]).toMatchObject({ lengthCm: 120, widthCm: 120, heightCm: 120 });
    expect(body.vehicle).toMatchObject({ boxLengthM: 2, boxWidthM: 2, boxHeightM: 2, maxWeightKg: 1000 });
  });

  it('offers the vehicle when AI Routing can pack all parcels together', async () => {
    const { service, manifestRepo } = buildService();
    const twoBoxes = { ...ORDER, items: [ITEM({ quantity: 2 })], shipmentUnits: [] };
    mockFetchSequence(twoBoxes, OK_VEHICLE, { is_feasible: true, failed_orders: [] });
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);
    manifestRepo.save.mockImplementation(async (m: any) => ({ ...m, id: 'mnf-1' }));

    const manifest = await service.manualAssignOrder('order-uuid', 'veh-1');

    expect(manifest.status).toBe('OFFERED');
    expect(packingCalls()).toHaveLength(1);
  });

  it('answers 503 instead of guessing when AI Routing cannot check the packing', async () => {
    const { service, manifestRepo } = buildService();
    const twoBoxes = { ...ORDER, items: [ITEM({ quantity: 2 })], shipmentUnits: [] };
    mockFetchSequence(twoBoxes, OK_VEHICLE); // check-packing → HTTP 500
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);

    await expect(
      service.manualAssignOrder('order-uuid', 'veh-1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(manifestRepo.save).not.toHaveBeenCalled();
  });

  it('rejects with 409 when the vehicle is already on an active manifest', async () => {
    const { service, manifestRepo } = buildService();
    mockFetchSequence(ORDER, OK_VEHICLE);
    manifestRepo.findOne.mockResolvedValue({ manifestCode: 'MNF-BUSY' });

    await expect(
      service.manualAssignOrder('order-uuid', 'veh-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects with 409 when the order already has a unit on another active manifest (auto-dispatch/manual-assign race)', async () => {
    const { service, manifestRepo } = buildService();
    mockFetchSequence(ORDER, OK_VEHICLE);
    manifestRepo.findOne.mockResolvedValue(null); // vehicle/driver themselves are free
    manifestRepo.find.mockResolvedValue([
      {
        manifestCode: 'MNF-AUTO',
        status: 'OFFERED',
        stops: [
          {
            orderId: 'order-uuid',
            status: 'PENDING',
            shipmentUnitIds: ['unit-1'],
          },
        ],
      },
    ]);

    await expect(
      service.manualAssignOrder('order-uuid', 'veh-1', undefined, ['unit-1']),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('allows manual assign when the order only has FAILED/CANCELED stops on other manifests', async () => {
    const { service, manifestRepo, stopRepo } = buildService();
    mockFetchSequence(ORDER, OK_VEHICLE);
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([
      {
        manifestCode: 'MNF-OLD',
        status: 'IN_PROGRESS',
        stops: [
          {
            orderId: 'order-uuid',
            status: 'FAILED',
            shipmentUnitIds: ['unit-1'],
          },
        ],
      },
    ]);
    manifestRepo.save.mockImplementation(async (m: any) => ({
      ...m,
      id: 'mnf-2',
    }));

    const manifest = await service.manualAssignOrder(
      'order-uuid',
      'veh-1',
      undefined,
      ['unit-1'],
    );

    expect(manifest.status).toBe('OFFERED');
    expect(stopRepo.save).toHaveBeenCalled();
  });
});

describe('DispatchService — manualAppendToManifest (drop onto a running manifest)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('refuses a manifest that is not currently running', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue({
      id: 'mnf-1',
      manifestCode: 'MNF-1',
      status: 'OFFERED',
      driverId: 'd',
      vehicleId: 'v',
      stops: [],
    });

    await expect(
      service.manualAppendToManifest('mnf-1', 'order-uuid'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses when the manifest already has a pending add-on offer', async () => {
    const { service, manifestRepo, addonOfferRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue({
      id: 'mnf-1',
      manifestCode: 'MNF-1',
      status: 'IN_PROGRESS',
      driverId: 'd',
      vehicleId: 'v',
      stops: [],
    });
    addonOfferRepo.findOne.mockResolvedValue({
      id: 'offer-1',
      status: 'PENDING',
    });

    await expect(
      service.manualAppendToManifest('mnf-1', 'order-uuid'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('DispatchService — re-dispatch exhaustion releases the reservation', () => {
  afterEach(() => jest.restoreAllMocks());

  it('marks the closed manifest RETRY_EXHAUSTED and does not open a new offer for the driver', async () => {
    const { service, manifestRepo, gateway } = buildService();
    // A rejected manifest that has already used its final allowed offer. The
    // manifest is REJECTED (reservation already released via the partial unique
    // index); exhaustion must not spin up another OFFERED manifest.
    const exhausted = {
      id: 'mnf-4',
      manifestCode: 'MNF-4',
      status: 'REJECTED',
      driverId: 'drv-1',
      vehicleId: 'veh-1',
      zoneId: 'HCM-ALL',
      offerAttempt: 4, // maxManifestRedispatchAttempts (3) + 1 -> nextAttempt 5 exceeds the cap
      offerResolution: 'DRIVER_REJECTED',
      excludedVehicleIds: [],
      excludedDriverIds: [],
      stops: [{ stopType: 'PICKUP', orderId: 'o1', status: 'CANCELED' }],
    };
    const planSpy = jest.spyOn(service as any, 'planAutoDispatch');
    // Keep the intervention notice from opening a real RabbitMQ connection.
    jest
      .spyOn(service as any, 'ensureRabbitPublisherChannel')
      .mockResolvedValue(null);

    await (service as any).redispatchClosedManifestOffer(exhausted);

    expect(manifestRepo.update).toHaveBeenCalledWith('mnf-4', {
      offerResolution: 'RETRY_EXHAUSTED',
    });
    expect(planSpy).not.toHaveBeenCalled(); // no fresh offer -> no lingering reservation
    expect(gateway.broadcastManualInterventionRequired).toHaveBeenCalled();
  });
});

describe('DispatchService — Fleet-status reconciliation', () => {
  afterEach(() => jest.restoreAllMocks());

  const terminalManifest = {
    id: 'terminal-1',
    manifestCode: 'MNF-DONE',
    driverId: 'driver-1',
    vehicleId: 'vehicle-1',
    status: 'COMPLETED',
  };

  it('restores AVAILABLE only when no active manifest and Fleet still reports BUSY on that vehicle', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.find.mockResolvedValue([terminalManifest]);
    manifestRepo.count.mockResolvedValue(0);
    global.fetch = jest.fn(async (url: string, options?: any) => {
      if (url.endsWith('/drivers/driver-1')) {
        return {
          ok: true,
          json: async () => ({ status: 'BUSY', currentVehicleId: 'vehicle-1' }),
        } as any;
      }
      if (url.endsWith('/drivers/driver-1/status')) {
        expect(options.body).toBe(JSON.stringify({ status: 'AVAILABLE' }));
        return { ok: true } as any;
      }
      throw new Error(`Unexpected URL ${url}`);
    }) as any;

    await (service as any).reconcileTerminalManifestFleetStatus();

    expect(manifestRepo.count).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('never releases a driver with a new active manifest', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.find.mockResolvedValue([terminalManifest]);
    manifestRepo.count.mockResolvedValue(1);
    global.fetch = jest.fn() as any;

    await (service as any).reconcileTerminalManifestFleetStatus();

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not overwrite OFFLINE/AVAILABLE or BUSY on a different vehicle', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.find.mockResolvedValue([terminalManifest]);
    manifestRepo.count.mockResolvedValue(0);
    global.fetch = jest.fn(
      async () =>
        ({
          ok: true,
          json: async () => ({ status: 'BUSY', currentVehicleId: 'vehicle-2' }),
        }) as any,
    ) as any;

    await (service as any).reconcileTerminalManifestFleetStatus();

    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the next scheduled run possible after a repository error', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.find
      .mockRejectedValueOnce(new Error('connection terminated unexpectedly'))
      .mockResolvedValueOnce([]);
    jest.spyOn((service as any).logger, 'error').mockImplementation();

    await (service as any).reconcileTerminalManifestFleetStatus();
    await (service as any).reconcileTerminalManifestFleetStatus();

    expect(manifestRepo.find).toHaveBeenCalledTimes(2);
  });
});

describe('DispatchService — add-on insertion (route re-sequencing)', () => {
  const stopRow = (over: Partial<any> = {}) => ({
    id: 's1',
    manifestId: 'mnf-1',
    orderId: 'o1',
    sequenceOrder: 1,
    stopType: 'PICKUP',
    status: 'PENDING',
    weightKg: 5,
    volumeCbm: 0.1,
    ...over,
  });

  const newSnapshot = (over: Partial<any> = {}) => ({
    orderId: 'o2',
    type: 'PICKUP',
    sequence: 1,
    lat: 10.8,
    lng: 106.7,
    weightKg: 5,
    volumeCbm: 0.1,
    shippingFee: 20000,
    customerName: 'Khach moi',
    isNew: true,
    ...over,
  });

  describe('resequenceStopsInPlace', () => {
    it('re-sequences existing stops by id and sends the driver to the new stop first', async () => {
      const { service, stopRepo } = buildService();
      const p1 = stopRow({
        id: 'p1',
        status: 'IN_PROGRESS',
        sequenceOrder: 2,
        stopType: 'PICKUP',
      });
      const d1 = stopRow({ id: 'd1', sequenceOrder: 3, stopType: 'DELIVERY' });
      const done = stopRow({ id: 'done', status: 'SUCCESS', sequenceOrder: 1 });
      const offer: any = {
        manifestId: 'mnf-1',
        proposedStops: [
          newSnapshot({ sequence: 1 }),
          {
            stopId: 'p1',
            orderId: 'o1',
            type: 'PICKUP',
            sequence: 2,
            status: 'IN_PROGRESS',
            lat: 1,
            lng: 1,
          },
          {
            stopId: 'd1',
            orderId: 'o1',
            type: 'DELIVERY',
            sequence: 3,
            status: 'PENDING',
            lat: 1,
            lng: 1,
          },
        ],
      };

      const result = await (service as any).resequenceStopsInPlace(
        stopRepo,
        [done, p1, d1],
        offer,
      );

      expect(result.map((s: any) => [s.id ?? 'new', s.sequenceOrder])).toEqual([
        ['done', 1],
        ['p1', 3],
        ['d1', 4],
        ['new', 2],
      ]);
      expect(p1.status).toBe('PENDING');
      const created = result[3];
      expect(created.orderId).toBe('o2');
      expect(created.shippingFee).toBe(20000);
      expect(created.status).toBe('PENDING');
      expect(stopRepo.save).toHaveBeenCalled();
    });

    it('keeps the IN_PROGRESS stop when it is still first', async () => {
      const { service, stopRepo } = buildService();
      const p1 = stopRow({ id: 'p1', status: 'IN_PROGRESS', sequenceOrder: 1 });
      const offer: any = {
        manifestId: 'mnf-1',
        proposedStops: [
          {
            stopId: 'p1',
            orderId: 'o1',
            type: 'PICKUP',
            sequence: 1,
            status: 'IN_PROGRESS',
            lat: 1,
            lng: 1,
          },
          newSnapshot({ sequence: 2 }),
        ],
      };
      await (service as any).resequenceStopsInPlace(stopRepo, [p1], offer);
      expect(p1.status).toBe('IN_PROGRESS');
    });

    it('returns null when the route on the road changed since the offer was computed', async () => {
      const { service, stopRepo } = buildService();
      const offer: any = {
        manifestId: 'mnf-1',
        proposedStops: [
          {
            stopId: 'p1',
            orderId: 'o1',
            type: 'PICKUP',
            sequence: 1,
            lat: 1,
            lng: 1,
          },
          newSnapshot({ sequence: 2 }),
        ],
      };
      const existing = [
        stopRow({ id: 'p1', status: 'SUCCESS' }),
        stopRow({ id: 'x9', status: 'PENDING', sequenceOrder: 2 }),
      ];
      expect(
        await (service as any).resequenceStopsInPlace(
          stopRepo,
          existing,
          offer,
        ),
      ).toBeNull();
      expect(stopRepo.save).not.toHaveBeenCalled();
    });

    it('returns null when the driver already arrived at a stop the offer planned to move', async () => {
      const { service, stopRepo } = buildService();
      const offer: any = {
        manifestId: 'mnf-1',
        proposedStops: [
          {
            stopId: 'p1',
            orderId: 'o1',
            type: 'PICKUP',
            sequence: 1,
            status: 'IN_PROGRESS',
            lat: 1,
            lng: 1,
          },
        ],
      };
      const existing = [stopRow({ id: 'p1', status: 'ARRIVED' })];
      expect(
        await (service as any).resequenceStopsInPlace(
          stopRepo,
          existing,
          offer,
        ),
      ).toBeNull();
    });
  });

  describe('buildStopSnapshots', () => {
    it('keys existing stops by stopId and never merges an existing stop', () => {
      const { service } = buildService();
      const vehicle: any = {
        vehicleId: 'veh-1',
        pendingStops: [
          {
            stopId: 'p1',
            status: 'IN_PROGRESS',
            orderId: 'o1',
            type: 'PICKUP',
            weightKg: 5,
            volumeCbm: 0.1,
            shipmentUnitIds: ['u1'],
          },
          {
            stopId: 'd1',
            status: 'PENDING',
            orderId: 'o1',
            type: 'DELIVERY',
            weightKg: 5,
            volumeCbm: 0.1,
            shipmentUnitIds: ['u1'],
          },
        ],
      };
      const plan = {
        vehicleId: 'veh-1',
        stops: [
          {
            sequence: 1,
            orderId: 'o1',
            type: 'PICKUP',
            lat: 1,
            lng: 1,
            stopId: 'p1',
            etaMin: 4,
            isNew: false,
          },
          {
            sequence: 2,
            orderId: 'o1',
            type: 'DELIVERY',
            lat: 1,
            lng: 1,
            stopId: 'd1',
            etaMin: 20,
            delayMin: 1.5,
            isNew: false,
          },
        ],
      };
      const snapshots = (service as any).buildStopSnapshots(
        plan,
        [],
        [vehicle],
      );
      expect(snapshots).toHaveLength(2);
      expect(snapshots[0]).toMatchObject({
        stopId: 'p1',
        status: 'IN_PROGRESS',
        etaMin: 4,
        shipmentUnitIds: ['u1'],
      });
      expect(snapshots[1]).toMatchObject({ stopId: 'd1', delayMin: 1.5 });
    });

    it('sums each unit\'s money when merging adjacent units of the same order', () => {
      const { service } = buildService();
      const unit = (id: string, declaredValue: number, shippingFee: number) => ({
        orderId: id, parentOrderId: 'o1', shipmentUnitId: id, orderCode: `ORD-1-${id}`,
        pickup: { lat: 1, lng: 1 }, delivery: { lat: 2, lng: 2 },
        weightKg: 10, volumeCbm: 0.1, paymentMethod: 'COD', declaredValue, shippingFee,
      });
      // Đơn 3 kiện, xe này chở u1 + u2; u3 đi xe khác.
      const orders = [unit('u1', 300_000, 7_500), unit('u2', 300_000, 7_500)];
      const plan = {
        vehicleId: 'veh-1',
        stops: [
          { sequence: 1, orderId: 'u1', type: 'PICKUP', lat: 1, lng: 1 },
          { sequence: 2, orderId: 'u2', type: 'PICKUP', lat: 1, lng: 1 },
          { sequence: 3, orderId: 'u1', type: 'DELIVERY', lat: 2, lng: 2 },
          { sequence: 4, orderId: 'u2', type: 'DELIVERY', lat: 2, lng: 2 },
        ],
      };

      const snapshots = (service as any).buildStopSnapshots(plan, orders, [{ vehicleId: 'veh-1', pendingStops: [] }]);

      expect(snapshots).toHaveLength(2);
      for (const stop of snapshots) {
        expect(stop).toMatchObject({ orderId: 'o1', shipmentUnitIds: ['u1', 'u2'], declaredValue: 600_000, shippingFee: 15_000 });
      }
    });

    it('stores the destination of a return leg as a RETURN stop that collects no money', () => {
      const { service } = buildService();
      const orders = [{
        orderId: 'u1', parentOrderId: 'o1', shipmentUnitId: 'u1', orderCode: 'ORD-1-P001',
        pickup: { lat: 1, lng: 1, address: 'Vị trí xảy ra sự cố — bàn giao từ tài xế cũ' },
        delivery: { lat: 2, lng: 2, address: 'Merchant', contactName: 'Shop A', contactPhone: '0901' },
        weightKg: 5, volumeCbm: 0.02, paymentMethod: 'COD', declaredValue: 300_000, shippingFee: 31_000,
        returnLeg: true,
      }];
      const plan = {
        vehicleId: 'veh-1',
        stops: [
          { sequence: 1, orderId: 'u1', type: 'PICKUP', lat: 1, lng: 1 },
          { sequence: 2, orderId: 'u1', type: 'DELIVERY', lat: 2, lng: 2 },
        ],
      };

      const [pickup, destination] = (service as any).buildStopSnapshots(plan, orders, [{ vehicleId: 'veh-1', pendingStops: [] }]);

      // Lấy ở chỗ tai nạn vẫn là PICKUP (giữ ký quỹ giá trị hàng như thường).
      expect(pickup).toMatchObject({ type: 'PICKUP', declaredValue: 300_000 });
      expect(destination).toMatchObject({ type: 'RETURN', customerName: 'Shop A', customerPhone: '0901' });
      expect(destination.paymentMethod).toBeUndefined();
      expect(destination.shippingFee).toBeUndefined();
      expect(destination.declaredValue).toBeUndefined();
    });
  });

  describe('offerAddonInsertions', () => {
    const ORDER = {
      orderId: 'unit-1',
      parentOrderId: 'o2',
      pickup: { lat: 1, lng: 1 },
      delivery: { lat: 2, lng: 2 },
      weightKg: 5,
    } as any;
    const retry = { attempt: 1, excludedVehicleIds: [], excludedDriverIds: [] };

    it('does nothing (and calls no service) when no manifest is running', async () => {
      const { service, manifestRepo } = buildService();
      manifestRepo.count.mockResolvedValue(0);
      const gather = jest.spyOn(service as any, 'gatherAvailableVehicles');

      const outcome = await (service as any).offerAddonInsertions(
        [ORDER],
        106.6,
        10.8,
        retry,
      );

      expect(outcome.offers).toEqual([]);
      expect(gather).not.toHaveBeenCalled();
    });

    it('creates an add-on offer from the router answer and takes the order out of the VRP pool', async () => {
      const { service, manifestRepo, addonOfferRepo, gateway } = buildService();
      const publish = jest
        .spyOn(service as any, 'publishOfferCreated')
        .mockResolvedValue(undefined);
      manifestRepo.count.mockResolvedValue(1);
      manifestRepo.findOne.mockResolvedValue({
        id: 'mnf-1',
        manifestCode: 'MNF-1',
        driverId: 'drv-1',
        vehicleId: 'veh-1',
        version: 3,
        stops: [],
      });
      addonOfferRepo.findOne.mockResolvedValue(null);
      addonOfferRepo.save.mockImplementation(async (offer: any) => ({
        ...offer,
        id: 'offer-1',
      }));
      jest
        .spyOn(service as any, 'gatherAvailableVehicles')
        .mockResolvedValue([
          { vehicleId: 'veh-1', driverId: 'drv-1', pendingStops: [] },
        ]);
      jest.spyOn(service as any, 'callAiRoutingInsert').mockResolvedValue({
        success: true,
        acceptedOrderIds: ['unit-1'],
        rejectedOrders: [],
        reordered: true,
        firstStopChanged: true,
        previousFirstStop: { stopId: 'p1' },
        newFirstStop: { stopId: null, isNew: true },
        additionalMinutes: 3.4,
        additionalDistanceKm: 1.26,
        maxOldDeliveryDelayMin: 1.2,
        plan: {
          vehicleId: 'veh-1',
          orderIds: ['unit-1'],
          totalWeightKg: 5,
          totalVolumeCbm: 0.1,
          totalDistanceKm: 4,
          estimatedMinutes: 30,
          weightUtilizationPercent: 1,
          volumeUtilizationPercent: 1,
          stops: [
            {
              sequence: 1,
              orderId: 'unit-1',
              type: 'PICKUP',
              lat: 1,
              lng: 1,
              isNew: true,
              etaMin: 3,
            },
            {
              sequence: 2,
              orderId: 'unit-1',
              type: 'DELIVERY',
              lat: 2,
              lng: 2,
              isNew: true,
              etaMin: 9,
            },
          ],
        },
      });

      const outcome = await (service as any).offerAddonInsertions(
        [ORDER],
        106.6,
        10.8,
        retry,
      );

      expect([...outcome.acceptedOrderIds]).toEqual(['unit-1']);
      expect(outcome.offers).toHaveLength(1);
      const offer = outcome.offers[0];
      expect(offer.baseManifestVersion).toBe(3);
      expect(offer.proposedMetrics).toMatchObject({
        additionalMinutes: 3,
        additionalDistanceKm: 1.3,
        reordered: true,
        firstStopChanged: true,
        previousTargetStopId: 'p1',
        newTargetStopId: null,
        maxOldDeliveryDelayMin: 1.2,
      });
      expect(offer.proposedStops.every((stop: any) => stop.isNew)).toBe(true);
      expect(gateway.emitManifestAddonOffered).toHaveBeenCalledWith(
        'drv-1',
        expect.anything(),
      );
      // The driver is also told through notification-service, so a backgrounded app still gets a push.
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'ADDON',
          driverId: 'drv-1',
          offerId: 'offer-1',
          newOrderCount: 1,
          firstStopChanged: true,
        }),
      );
    });

    it('makes no offer when the router rejects every order or is unreachable', async () => {
      const { service, manifestRepo, addonOfferRepo } = buildService();
      manifestRepo.count.mockResolvedValue(1);
      jest
        .spyOn(service as any, 'gatherAvailableVehicles')
        .mockResolvedValue([{ vehicleId: 'veh-1', driverId: 'drv-1' }]);
      const call = jest.spyOn(service as any, 'callAiRoutingInsert');

      call.mockResolvedValueOnce(null);
      let outcome = await (service as any).offerAddonInsertions(
        [ORDER],
        106.6,
        10.8,
        retry,
      );
      expect(outcome.offers).toEqual([]);

      call.mockResolvedValueOnce({
        success: true,
        acceptedOrderIds: [],
        rejectedOrders: [{ orderId: 'unit-1', reason: 'CAPACITY' }],
        plan: null,
      });
      outcome = await (service as any).offerAddonInsertions(
        [ORDER],
        106.6,
        10.8,
        retry,
      );
      expect(outcome.offers).toEqual([]);
      expect(addonOfferRepo.save).not.toHaveBeenCalled();
    });
  });
});

describe('DispatchService — accident re-dispatch (where the replacement driver goes)', () => {
  const CRASH = { lat: 10.769, lng: 106.696 };
  const MERCHANT = { lat: 10.7798, lng: 106.699, address: 'Merchant' };
  const CUSTOMER = { lat: 10.7716, lng: 106.6985, address: 'Customer' };
  const RETURN_POINT = { lat: 10.79, lng: 106.68, address: 'Return depot' };

  const stop = (
    id: string,
    stopType: string,
    status: string,
    at: any,
    over: Partial<any> = {},
  ) => ({
    id,
    orderId: 'order-1',
    orderCode: 'ORD-1',
    shipmentUnitIds: ['unit-1'],
    stopType,
    status,
    lat: at.lat,
    lng: at.lng,
    address: at.address,
    weightKg: 10,
    volumeCbm: 0.1,
    shippingFee: 12000,
    paymentMethod: 'PREPAID',
    declaredValue: 50000,
    ...over,
  });

  // abortManifestForAccident marks every open stop CANCELED (same objects as
  // manifest.stops) and snapshots the status they had before.
  const abort = (stops: any[]) => {
    const { service } = buildService();
    const original = new Map<string, string>(
      stops.map((s) => [s.id, s.status]),
    );
    const open = stops.filter(
      (s) => !['SUCCESS', 'COMPLETED', 'FAILED', 'CANCELED'].includes(s.status),
    );
    open.forEach((s) => {
      s.status = 'CANCELED';
    });
    return (service as any).splitAccidentStopsByPickupState(
      stops,
      open,
      CRASH,
      original,
    );
  };

  it('before the pickup: the replacement goes to the merchant, not to the crash site', () => {
    const { redispatchable, needsManualIntervention } = abort([
      stop('p', 'PICKUP', 'IN_PROGRESS', MERCHANT),
      stop('d', 'DELIVERY', 'PENDING', CUSTOMER),
    ]);

    expect(needsManualIntervention).toEqual([]);
    expect(redispatchable).toHaveLength(1);
    expect(redispatchable[0].pickup).toMatchObject({
      lat: MERCHANT.lat,
      lng: MERCHANT.lng,
    });
    expect(redispatchable[0].delivery).toMatchObject({
      lat: CUSTOMER.lat,
      lng: CUSTOMER.lng,
    });
  });

  it('while delivering: the replacement collects the goods at the crash site', () => {
    const { redispatchable } = abort([
      stop('p', 'PICKUP', 'SUCCESS', MERCHANT),
      stop('d', 'DELIVERY', 'IN_PROGRESS', CUSTOMER),
    ]);
    expect(redispatchable[0].returnLeg).toBeUndefined();

    expect(redispatchable[0].pickup).toMatchObject({
      lat: CRASH.lat,
      lng: CRASH.lng,
    });
    expect(redispatchable[0].delivery).toMatchObject({
      lat: CUSTOMER.lat,
      lng: CUSTOMER.lng,
    });
  });

  it('while returning goods: the replacement collects at the crash site and returns to the RETURN point', () => {
    const { redispatchable } = abort([
      stop('p', 'PICKUP', 'SUCCESS', MERCHANT),
      stop('d', 'DELIVERY', 'FAILED', CUSTOMER),
      stop('r', 'RETURN', 'IN_PROGRESS', RETURN_POINT),
    ]);

    expect(redispatchable).toHaveLength(1);
    expect(redispatchable[0].pickup).toMatchObject({
      lat: CRASH.lat,
      lng: CRASH.lng,
    });
    expect(redispatchable[0].delivery).toMatchObject({
      lat: RETURN_POINT.lat,
      lng: RETURN_POINT.lng,
    });
    // Không đánh dấu thì chặng này thành DELIVERY và order-service bỏ qua
    // việc "giao" cho một kiện đang RETURNING — đơn kẹt RETURNING mãi.
    expect(redispatchable[0].returnLeg).toBe(true);
  });

  it('goods already picked up but no GPS in the report: needs manual handoff', () => {
    const { service } = buildService();
    const stops = [
      stop('p', 'PICKUP', 'SUCCESS', MERCHANT),
      stop('d', 'DELIVERY', 'IN_PROGRESS', CUSTOMER),
    ];
    const original = new Map<string, string>(
      stops.map((s) => [s.id, s.status]),
    );
    stops[1].status = 'CANCELED';

    const result = (service as any).splitAccidentStopsByPickupState(
      stops,
      [stops[1]],
      null,
      original,
    );

    expect(result.redispatchable).toEqual([]);
    expect(result.needsManualIntervention).toHaveLength(1);
  });

  it('carries the crashed driver name/phone/plate as the handoff pickup contact', () => {
    const { service } = buildService();
    const stops = [
      stop('p', 'PICKUP', 'SUCCESS', MERCHANT),
      stop('d', 'DELIVERY', 'IN_PROGRESS', CUSTOMER),
    ];
    const original = new Map<string, string>(
      stops.map((s) => [s.id, s.status]),
    );
    stops[1].status = 'CANCELED';

    const result = (service as any).splitAccidentStopsByPickupState(
      stops,
      [stops[1]],
      CRASH,
      original,
      {
        driverName: 'Nguyễn Văn A',
        driverPhone: '0900111222',
        vehiclePlateNumber: '51D-DEMO-01',
      },
    );

    expect(result.redispatchable[0].pickup).toMatchObject({
      lat: CRASH.lat,
      lng: CRASH.lng,
      contactName: 'Tài xế cũ: Nguyễn Văn A — Xe 51D-DEMO-01',
      contactPhone: '0900111222',
    });
  });

  it('omits the plate from the contact name when the crashed driver had no vehicle on record', () => {
    const { service } = buildService();
    const stops = [
      stop('p', 'PICKUP', 'SUCCESS', MERCHANT),
      stop('d', 'DELIVERY', 'IN_PROGRESS', CUSTOMER),
    ];
    const original = new Map<string, string>(
      stops.map((s) => [s.id, s.status]),
    );
    stops[1].status = 'CANCELED';

    const result = (service as any).splitAccidentStopsByPickupState(
      stops,
      [stops[1]],
      CRASH,
      original,
      {
        driverName: 'Nguyễn Văn A',
      },
    );

    expect(result.redispatchable[0].pickup.contactName).toBe(
      'Tài xế cũ: Nguyễn Văn A',
    );
    expect(result.redispatchable[0].pickup.contactPhone).toBeUndefined();
  });

  it('leaves the handoff contact unset when no crashed-driver info was passed (backward compatible)', () => {
    const { redispatchable } = abort([
      stop('p', 'PICKUP', 'SUCCESS', MERCHANT),
      stop('d', 'DELIVERY', 'IN_PROGRESS', CUSTOMER),
    ]);

    expect(redispatchable[0].pickup.contactName).toBeUndefined();
    expect(redispatchable[0].pickup.contactPhone).toBeUndefined();
  });
});

describe('DispatchService — gatherCandidateOrders keeps item dimensions', () => {
  afterEach(() => jest.restoreAllMocks());

  it('passes length/width/height of every shipment unit to AI Routing, not just the volume', async () => {
    const { service, manifestRepo, addonOfferRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]); // no active manifests
    addonOfferRepo.find.mockResolvedValue([]); // no pending add-on offers
    const order = {
      id: 'order-1',
      orderCode: 'ORD-1',
      customerId: 'cust-1',
      paymentMethod: 'PREPAID',
      shippingFee: 12000,
      contact: {
        senderLat: 10.78,
        senderLng: 106.7,
        receiverLat: 10.77,
        receiverLng: 106.69,
      },
      items: [
        {
          id: 'item-1',
          weight: 50,
          length: 600,
          width: 100,
          height: 100,
          quantity: 1,
          declaredValue: 10000,
        },
      ],
      shipmentUnits: [
        {
          id: 'unit-1',
          orderItemId: 'item-1',
          status: 'CREATED',
          unitCode: 'ORD-1-P001',
        },
      ],
    };
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          data: { content: url.includes('status=CREATED') ? [order] : [] },
        }),
      })) as any);

    const [unit] = await (service as any).gatherCandidateOrders({});

    expect(unit).toMatchObject({
      shipmentUnitId: 'unit-1',
      weightKg: 50,
      lengthCm: 600,
      widthCm: 100,
      heightCm: 100,
    });
    expect(unit.volumeCbm).toBeCloseTo(6, 5);
  });

  it('also fetches DELAYED orders (a failed accident redispatch never goes back to CREATED)', async () => {
    const { service, manifestRepo, addonOfferRepo, orderRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([]); // no handoff record for this order
    const delayedOrder = {
      id: 'order-2',
      orderCode: 'ORD-2',
      customerId: 'cust-1',
      paymentMethod: 'PREPAID',
      shippingFee: 12000,
      contact: {
        senderLat: 10.78,
        senderLng: 106.7,
        receiverLat: 10.77,
        receiverLng: 106.69,
        senderAddress: 'Merchant',
      },
      items: [
        {
          id: 'item-2',
          weight: 5,
          length: 30,
          width: 30,
          height: 30,
          quantity: 1,
          declaredValue: 30000,
        },
      ],
      // A unit that was already PICKED_UP when its driver's manifest got aborted —
      // never rewound to CREATED, must still come through.
      shipmentUnits: [
        {
          id: 'unit-2',
          orderItemId: 'item-2',
          status: 'PICKED_UP',
          unitCode: 'ORD-2-P001',
        },
      ],
    };
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          data: {
            content: url.includes('status=DELAYED') ? [delayedOrder] : [],
          },
        }),
      })) as any);

    const [unit] = await (service as any).gatherCandidateOrders({});

    expect(unit).toMatchObject({
      shipmentUnitId: 'unit-2',
      orderCode: 'ORD-2-P001',
    });
    // No handoff record on file for this order: falls back to the normal
    // merchant pickup, not a synthetic crash site nobody actually recorded.
    expect(unit.pickup).toMatchObject({ address: 'Merchant' });
  });

  it('drops a DELAYED order unit that is genuinely terminal (delivered/canceled/returned)', async () => {
    const { service, manifestRepo, addonOfferRepo, orderRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([]);
    const delayedOrder = {
      id: 'order-3',
      orderCode: 'ORD-3',
      customerId: 'cust-1',
      contact: {
        senderLat: 10.78,
        senderLng: 106.7,
        receiverLat: 10.77,
        receiverLng: 106.69,
      },
      items: [
        {
          id: 'item-3',
          weight: 5,
          length: 30,
          width: 30,
          height: 30,
          quantity: 1,
          declaredValue: 30000,
        },
      ],
      shipmentUnits: [
        {
          id: 'unit-3',
          orderItemId: 'item-3',
          status: 'DELIVERED',
          unitCode: 'ORD-3-P001',
        },
      ],
    };
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          data: {
            content: url.includes('status=DELAYED') ? [delayedOrder] : [],
          },
        }),
      })) as any);

    const candidates = await (service as any).gatherCandidateOrders({});

    expect(candidates).toEqual([]);
  });

  it('sends a DELAYED order with a recorded handoff to the crash site, with the crashed driver as contact', async () => {
    const { service, manifestRepo, addonOfferRepo, orderRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    // This is exactly what abortManifestForAccident persists when the first
    // redispatch attempt finds no vehicle (see the update() call right before
    // planAutoDispatch in that method).
    orderRepo.find.mockResolvedValue([
      {
        orderId: 'order-4',
        handoffLat: 10.7745,
        handoffLng: 106.6968,
        handoffContactName: 'Tài xế cũ: Nguyễn Văn A — Xe 51D-DEMO-01',
        handoffContactPhone: '0900111222',
      },
    ]);
    const delayedOrder = {
      id: 'order-4',
      orderCode: 'ORD-4',
      customerId: 'cust-1',
      contact: {
        senderLat: 10.78,
        senderLng: 106.7,
        receiverLat: 10.77,
        receiverLng: 106.69,
        senderAddress: 'Merchant',
      },
      items: [
        {
          id: 'item-4',
          weight: 5,
          length: 30,
          width: 30,
          height: 30,
          quantity: 1,
          declaredValue: 30000,
        },
      ],
      shipmentUnits: [
        {
          id: 'unit-4',
          orderItemId: 'item-4',
          status: 'PICKED_UP',
          unitCode: 'ORD-4-P001',
        },
      ],
    };
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          data: {
            content: url.includes('status=DELAYED') ? [delayedOrder] : [],
          },
        }),
      })) as any);

    const [unit] = await (service as any).gatherCandidateOrders({});

    expect(unit.pickup).toMatchObject({
      lat: 10.7745,
      lng: 106.6968,
      address: 'Vị trí xảy ra sự cố — bàn giao từ tài xế cũ',
      contactName: 'Tài xế cũ: Nguyễn Văn A — Xe 51D-DEMO-01',
      contactPhone: '0900111222',
    });
  });
});

describe('DispatchService — gatherCandidateOrders: cancelled while goods wait at a crash site', () => {
  afterEach(() => jest.restoreAllMocks());

  const returningOrder = (unitStatus = 'RETURNING') => ({
    id: 'order-5',
    status: 'RETURNING',
    orderCode: 'ORD-5',
    customerId: 'cust-1',
    paymentMethod: 'COD',
    shippingFee: 31000,
    contact: {
      senderLat: 10.7725, senderLng: 106.698, senderAddress: 'Bến Thành', senderName: 'Kho test', senderPhone: '0900000101',
      receiverLat: 10.795, receiverLng: 106.7218, receiverAddress: 'Landmark 81',
    },
    items: [{ id: 'item-5', weight: 5, length: 40, width: 30, height: 30, quantity: 1, declaredValue: 300000 }],
    shipmentUnits: [{ id: 'unit-5', orderItemId: 'item-5', status: unitStatus, unitCode: 'ORD-5-P001' }],
  });

  const mockOrderService = (order: any) =>
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({ data: { content: url.includes('status=RETURNING') ? [order] : [] } }),
      })) as any);

  it('redispatches a RETURNING unit with a crash-site handoff as a return leg back to the merchant', async () => {
    const { service, manifestRepo, addonOfferRepo, orderRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]); // old manifest is ABORTED_INCIDENT, not active
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([{
      orderId: 'order-5', handoffLat: 10.795, handoffLng: 106.7218,
      handoffContactName: 'Tài xế cũ: Vector Driver 02 — Xe 51D-DEMO-02', handoffContactPhone: '0900000202',
    }]);
    mockOrderService(returningOrder());

    const [unit] = await (service as any).gatherCandidateOrders({});

    expect(unit).toMatchObject({ shipmentUnitId: 'unit-5', parentOrderId: 'order-5', returnLeg: true });
    expect(unit.pickup).toMatchObject({ lat: 10.795, lng: 106.7218, contactPhone: '0900000202' });
    expect(unit.delivery).toMatchObject({ lat: 10.7725, lng: 106.698, address: 'Bến Thành', contactName: 'Kho test' });
  });

  it('leaves a RETURNING order alone when there is no handoff (its RETURN stop is on a live route)', async () => {
    const { service, manifestRepo, addonOfferRepo, orderRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([]);
    mockOrderService(returningOrder());

    expect(await (service as any).gatherCandidateOrders({})).toEqual([]);
  });

  it('does not send a not-yet-returning unit of a RETURNING order to the customer', async () => {
    const { service, manifestRepo, addonOfferRepo, orderRepo } = buildService();
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([{ orderId: 'order-5', handoffLat: 10.795, handoffLng: 106.7218 }]);
    mockOrderService(returningOrder('PICKED_UP'));

    expect(await (service as any).gatherCandidateOrders({})).toEqual([]);
  });
});

describe('DispatchService order cancellation cleanup', () => {
  it('keeps at most one active RETURN stop when a cancellation is replayed', async () => {
    const { service, stopRepo, manifestRepo } = buildService();
    const manifest: any = {
      id: 'manifest-1',
      manifestCode: 'MNF-1',
      status: 'IN_PROGRESS',
      totalOrders: 1,
      stops: [
        {
          id: 'pickup-1',
          manifestId: 'manifest-1',
          orderId: 'order-1',
          orderCode: 'ORD-1',
          shipmentUnitIds: ['unit-1'],
          stopType: 'PICKUP',
          status: 'COMPLETED',
          sequenceOrder: 1,
          address: 'Pickup',
          lat: 10.8,
          lng: 106.7,
          customerName: 'Sender',
          customerPhone: '0900000000',
          weightKg: 5,
          volumeCbm: 0.1,
        },
        {
          id: 'delivery-1',
          manifestId: 'manifest-1',
          orderId: 'order-1',
          orderCode: 'ORD-1',
          shipmentUnitIds: ['unit-1'],
          stopType: 'DELIVERY',
          status: 'IN_PROGRESS',
          sequenceOrder: 2,
          weightKg: 5,
          volumeCbm: 0.1,
        },
      ],
    };
    stopRepo.find.mockResolvedValue([{ manifestId: manifest.id }]);
    manifestRepo.find.mockResolvedValue([manifest]);
    manifestRepo.findOne.mockResolvedValue(null);
    jest.spyOn(service, 'updateStopStatus').mockResolvedValue({} as any);
    const instruction = {
      orderId: 'order-1',
      cancelShipmentUnitIds: [],
      returnShipmentUnitIds: ['unit-1'],
      cancelWholeOrder: false,
      returnWholeOrder: false,
    };

    await service.applyOrderCancellation(instruction);
    await service.applyOrderCancellation(instruction);

    expect(
      manifest.stops.filter(
        (stop: any) =>
          stop.stopType === 'RETURN' &&
          !['SUCCESS', 'COMPLETED', 'FAILED', 'CANCELED'].includes(stop.status),
      ),
    ).toHaveLength(1);
    expect(stopRepo.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['markOrdersWaitingForDriver', ['order-1'], 'NO_AVAILABLE_DRIVER'],
    ['markOrdersDispatched', ['order-1'], undefined],
  ])(
    'does not let %s overwrite a concurrent cancellation',
    async (method, ids, reason) => {
      const { service, orderRepo } = buildService();
      const execute = jest.fn().mockResolvedValue({ affected: 0 });
      const andWhere = jest.fn().mockReturnValue({ execute });
      const where = jest.fn().mockReturnValue({ andWhere });
      const set = jest.fn().mockReturnValue({ where });
      const update = jest.fn().mockReturnValue({ set });
      orderRepo.createQueryBuilder.mockReturnValue({ update });

      if (reason) {
        await (service as any)[method](ids, reason);
      } else {
        await (service as any)[method](ids);
      }

      expect(andWhere).toHaveBeenCalledWith("dispatch_status <> 'CANCELED'");
      expect(execute).toHaveBeenCalledTimes(1);
    },
  );

  it('terminalizes a whole-order retry record even when no manifest exists yet', async () => {
    const { service, orderRepo, stopRepo, manifestRepo } = buildService();
    stopRepo.find.mockResolvedValue([]);

    await service.applyOrderCancellation({
      orderId: 'order-waiting',
      cancelShipmentUnitIds: ['unit-1'],
      returnShipmentUnitIds: [],
      cancelWholeOrder: true,
      returnWholeOrder: false,
    });

    expect(orderRepo.update).toHaveBeenCalledWith(
      { orderId: 'order-waiting' },
      { dispatchStatus: 'CANCELED', waitingReason: null },
    );
    expect(manifestRepo.find).not.toHaveBeenCalled();
  });

  it('keeps a partial cancellation eligible for its remaining shipment units', async () => {
    const { service, orderRepo, stopRepo } = buildService();
    stopRepo.find.mockResolvedValue([]);

    await service.applyOrderCancellation({
      orderId: 'order-partial',
      cancelShipmentUnitIds: ['unit-1'],
      returnShipmentUnitIds: [],
      cancelWholeOrder: false,
      returnWholeOrder: false,
    });

    expect(orderRepo.update).not.toHaveBeenCalled();
  });
});

describe('DispatchService — one order never gets two open manifests (BUG-5)', () => {
  afterEach(() => jest.restoreAllMocks());

  const order = {
    orderId: 'unit-1',
    parentOrderId: 'order-1',
    orderCode: 'ORD-1',
  } as any;
  const planFor = (driverId: string, vehicleId: string) => ({
    driverId,
    vehicleId,
    orderIds: ['unit-1'],
    totalWeightKg: 5,
    totalVolumeCbm: 0.03,
    totalDistanceKm: 2,
    estimatedMinutes: 10,
    weightUtilizationPercent: 1,
    volumeUtilizationPercent: 1,
  });
  const retry = {
    attempt: 1,
    excludedVehicleIds: [],
    excludedDriverIds: [],
  } as any;

  /** In-memory manifest table so the second persist sees what the first one saved. */
  function buildWithTable() {
    const ctx = buildService();
    const table: any[] = [];
    ctx.manifestRepo.findOne.mockResolvedValue(null); // no per-driver/vehicle reservation
    ctx.manifestRepo.find.mockImplementation(async () =>
      table.filter((m) =>
        ['OFFERED', 'ASSIGNED', 'IN_PROGRESS'].includes(m.status),
      ),
    );
    ctx.manifestRepo.save.mockImplementation(async (m: any) => {
      await new Promise((resolve) => setTimeout(resolve, 5)); // a real INSERT is not instantaneous
      const saved = { ...m, id: `mnf-${table.length + 1}`, stops: [] };
      table.push(saved);
      return saved;
    });
    ctx.stopRepo.save.mockImplementation(async (stops: any[]) => {
      table[table.length - 1].stops = stops;
      return stops;
    });
    jest.spyOn(ctx.service as any, 'buildStopSnapshots').mockReturnValue([
      {
        orderId: 'order-1',
        shipmentUnitIds: ['unit-1'],
        type: 'PICKUP',
        sequence: 1,
        lat: 1,
        lng: 1,
      },
      {
        orderId: 'order-1',
        shipmentUnitIds: ['unit-1'],
        type: 'DELIVERY',
        sequence: 2,
        lat: 2,
        lng: 2,
      },
    ]);
    return { ...ctx, table };
  }

  it('two dispatch paths racing for the same order create only one manifest', async () => {
    const { service, table } = buildWithTable();
    const persist = (plan: any) =>
      (service as any).persistNewManifest(plan, [order], [], {}, retry);

    // e.g. the 20 s recovery cron (picks D02) and the re-dispatch after a rejection (picks D01)
    const results = await Promise.all([
      persist(planFor('drv-D01', 'veh-1')),
      persist(planFor('drv-D02', 'veh-2')),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(table).toHaveLength(1);
  });

  it('skips an order that already sits in an OFFERED manifest of another driver', async () => {
    const { service, table, manifestRepo } = buildWithTable();
    table.push({
      id: 'existing',
      manifestCode: 'MNF-X',
      status: 'OFFERED',
      stops: [
        { orderId: 'order-1', shipmentUnitIds: ['unit-1'], status: 'PENDING' },
      ],
    });

    const saved = await (service as any).persistNewManifest(
      planFor('drv-D02', 'veh-2'),
      [order],
      [],
      {},
      retry,
    );

    expect(saved).toBeNull();
    expect(manifestRepo.save).not.toHaveBeenCalled();
  });

  it('still creates a manifest when the earlier one was rejected (normal re-dispatch)', async () => {
    const { service, table } = buildWithTable();
    table.push({
      id: 'old',
      manifestCode: 'MNF-OLD',
      status: 'REJECTED',
      stops: [
        { orderId: 'order-1', shipmentUnitIds: ['unit-1'], status: 'CANCELED' },
      ],
    });

    const saved = await (service as any).persistNewManifest(
      planFor('drv-D01', 'veh-1'),
      [order],
      [],
      {},
      retry,
    );

    expect(saved).not.toBeNull();
    expect(saved.status).toBe('OFFERED');
  });

  it('lets the OTHER units of a multi-unit order go to a second vehicle (split load is legitimate)', async () => {
    const { service, table } = buildWithTable();
    // units 1-2 of order-1 are already offered on van A; units 3-4 (same parent order) go to van B
    table.push({
      id: 'van-a',
      manifestCode: 'MNF-A',
      status: 'OFFERED',
      stops: [
        {
          orderId: 'order-1',
          shipmentUnitIds: ['unit-1', 'unit-2'],
          status: 'PENDING',
        },
      ],
    });
    jest.spyOn(service as any, 'buildStopSnapshots').mockReturnValue([
      {
        orderId: 'order-1',
        shipmentUnitIds: ['unit-3', 'unit-4'],
        type: 'PICKUP',
        sequence: 1,
        lat: 1,
        lng: 1,
      },
    ]);
    const units = ['unit-3', 'unit-4'].map((id) => ({
      orderId: id,
      parentOrderId: 'order-1',
      orderCode: 'ORD-1',
    })) as any;
    const plan = {
      ...planFor('drv-B', 'veh-B'),
      orderIds: ['unit-3', 'unit-4'],
    };

    const saved = await (service as any).persistNewManifest(
      plan,
      units,
      [],
      {},
      retry,
    );

    expect(saved).not.toBeNull();
  });

  it('still blocks a plan that re-uses a single unit already carried by another manifest', async () => {
    const { service, table } = buildWithTable();
    table.push({
      id: 'van-a',
      manifestCode: 'MNF-A',
      status: 'OFFERED',
      stops: [
        {
          orderId: 'order-1',
          shipmentUnitIds: ['unit-1', 'unit-2'],
          status: 'PENDING',
        },
      ],
    });
    const units = ['unit-2', 'unit-3'].map((id) => ({
      orderId: id,
      parentOrderId: 'order-1',
      orderCode: 'ORD-1',
    })) as any;
    const plan = {
      ...planFor('drv-B', 'veh-B'),
      orderIds: ['unit-2', 'unit-3'],
    };

    expect(
      await (service as any).persistNewManifest(plan, units, [], {}, retry),
    ).toBeNull();
  });

  it('drops a plan whose order was cancelled while the dispatch run was planning', async () => {
    const { service, manifestRepo, orderRepo } = buildWithTable();
    orderRepo.count.mockResolvedValue(1);

    const saved = await (service as any).persistNewManifest(planFor('drv-D01', 'veh-1'), [order], [], {}, retry);

    expect(saved).toBeNull();
    expect(manifestRepo.save).not.toHaveBeenCalled();
    expect(orderRepo.count).toHaveBeenCalledWith({
      where: { orderId: expect.anything(), dispatchStatus: 'CANCELED' },
    });
  });

  it('drops a plan for a driver who declined the order after the run computed its exclusions', async () => {
    const { service, manifestRepo, stopRepo } = buildWithTable();
    // The run started before the rejection: its own retry context excludes nobody.
    stopRepo.find.mockResolvedValue([
      { orderId: 'order-1', manifest: { id: 'mnf-rejected', driverId: 'drv-D01', vehicleId: 'veh-1' } },
    ]);

    const saved = await (service as any).persistNewManifest(planFor('drv-D01', 'veh-1'), [order], [], {}, retry);

    expect(saved).toBeNull();
    expect(manifestRepo.save).not.toHaveBeenCalled();
  });

  it('still offers the declined order to a different driver', async () => {
    const { service, stopRepo } = buildWithTable();
    stopRepo.find.mockResolvedValue([
      { orderId: 'order-1', manifest: { id: 'mnf-rejected', driverId: 'drv-D01', vehicleId: 'veh-1' } },
    ]);

    const saved = await (service as any).persistNewManifest(planFor('drv-D02', 'veh-2'), [order], [], {}, retry);

    expect(saved).not.toBeNull();
  });

  it('a whole-order cancellation waits for an in-flight manifest save', async () => {
    const { service, manifestRepo, orderRepo, stopRepo, table } = buildWithTable();
    stopRepo.find.mockResolvedValue([]);
    const order1 = [order];
    const events: string[] = [];
    manifestRepo.save.mockImplementation(async (m: any) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push('manifest saved');
      const saved = { ...m, id: 'mnf-1', stops: [] };
      table.push(saved);
      return saved;
    });
    orderRepo.update.mockImplementation(async () => {
      events.push('order cancelled');
      return { affected: 1 };
    });

    await Promise.all([
      (service as any).persistNewManifest(planFor('drv-D01', 'veh-1'), order1, [], {}, retry),
      service.applyOrderCancellation({ orderId: 'order-1', cancelWholeOrder: true } as any),
    ]);

    expect(events).toEqual(['manifest saved', 'order cancelled']);
  });

  it('a failed save does not block the next one (lock is released)', async () => {
    const { service, manifestRepo } = buildWithTable();
    manifestRepo.save.mockRejectedValueOnce(new Error('db down'));
    const persist = () =>
      (service as any).persistNewManifest(
        planFor('drv-D01', 'veh-1'),
        [order],
        [],
        {},
        retry,
      );

    await expect(persist()).rejects.toThrow('db down');
    await expect(persist()).resolves.toBeTruthy();
  });
});

describe('DispatchService — EXPRESS orders ride alone', () => {
  afterEach(() => jest.restoreAllMocks());

  const unit = (
    orderId: string,
    parentOrderId: string,
    serviceType: 'STANDARD' | 'EXPRESS',
  ) =>
    ({
      orderId,
      parentOrderId,
      serviceType,
      pickup: { lat: 10.8, lng: 106.7 },
      delivery: { lat: 10.75, lng: 106.68 },
      weightKg: 5,
    }) as any;

  function stubPlanning(service: any) {
    const vrpBatches: string[][] = [];
    const addon = jest
      .spyOn(service, 'offerAddonInsertions')
      .mockResolvedValue({ offers: [], acceptedOrderIds: new Set() });
    jest
      .spyOn(service, 'gatherAvailableVehicles')
      .mockResolvedValue([{ vehicleId: 'veh-1', driverId: 'drv-1' }]);
    jest
      .spyOn(service, 'callAiRoutingVrp')
      .mockImplementation(async (orders: any) => {
        vrpBatches.push(orders.map((order: any) => order.orderId));
        return {
          manifests: [
            {
              vehicleId: `veh-${vrpBatches.length}`,
              driverId: `drv-${vrpBatches.length}`,
              orderIds: orders.map((order: any) => order.orderId),
              stops: [],
            },
          ],
          unassignedOrders: [],
        };
      });
    const persist = jest
      .spyOn(service, 'persistNewManifest')
      .mockImplementation(
        async (
          plan: any,
          _o: any,
          _v: any,
          _r: any,
          _c: any,
          serviceType: any,
        ) => ({
          id: `mnf-${plan.vehicleId}`,
          driverId: plan.driverId,
          serviceType,
        }),
      );
    jest
      .spyOn(service, 'announceManifestOffer')
      .mockImplementation(() => undefined);
    jest.spyOn(service, 'markOrdersDispatched').mockResolvedValue(undefined);
    jest
      .spyOn(service, 'markOrdersWaitingForDriver')
      .mockResolvedValue(undefined);
    return { vrpBatches, addon, persist };
  }

  it('dispatches every EXPRESS order on its own, ahead of the standard batch, and never as an add-on', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue(null);
    const { vrpBatches, addon, persist } = stubPlanning(service);

    await service.planAutoDispatch({
      orders: [
        unit('std-1', 'order-std', 'STANDARD'),
        unit('exp-a1', 'order-exp-a', 'EXPRESS'),
        unit('exp-b1', 'order-exp-b', 'EXPRESS'),
        unit('exp-a2', 'order-exp-a', 'EXPRESS'),
      ],
    });

    // Both units of one EXPRESS order stay together; the two EXPRESS orders are
    // never planned together; the standard order goes last.
    expect(vrpBatches).toEqual([['exp-a1', 'exp-a2'], ['exp-b1'], ['std-1']]);
    // Only the standard batch is offered to busy drivers.
    expect(addon).toHaveBeenCalledTimes(1);
    expect((addon.mock.calls[0][0] as any[]).map((o) => o.orderId)).toEqual([
      'std-1',
    ]);
    expect(persist.mock.calls.map((call) => call[5])).toEqual([
      'EXPRESS',
      'EXPRESS',
      'STANDARD',
    ]);
  });

  it('stops looking past the EXPRESS radius and flags the order for the dispatcher', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue(null);
    stubPlanning(service);
    const gather = jest
      .spyOn(service as any, 'gatherAvailableVehicles')
      .mockResolvedValue([]);
    const notify = jest
      .spyOn(service as any, 'notifyManualInterventionRequired')
      .mockResolvedValue(undefined);

    const result: any = await service.planAutoDispatch({
      orders: [unit('exp-1', 'order-exp', 'EXPRESS')],
    });

    expect(result.success).toBe(false);
    // 3, 5, 7, 9 km: never beyond the 10 km EXPRESS limit.
    expect(gather.mock.calls.map((call) => call[3])).toEqual([3, 5, 7, 9]);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ reason: expect.stringContaining('HỎA TỐC') }),
    );
  });

  it('never offers a driver on an EXPRESS route as an add-on candidate', async () => {
    const { service, manifestRepo } = buildService();
    const vehicle = (id: string, driverId: string) => ({
      id,
      currentDriverId: driverId,
      status: 'ACTIVE',
      maxWeight: 100,
      boxLength: 50,
      boxWidth: 50,
      boxHeight: 50,
    });
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/vehicles')) {
        return {
          ok: true,
          json: async () => [
            vehicle('veh-exp', 'drv-exp'),
            vehicle('veh-std', 'drv-std'),
          ],
        } as any;
      }
      if (u.includes('/drivers')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'drv-exp',
              status: 'BUSY',
              verifyStatus: 'APPROVED',
              currentVehicleId: 'veh-exp',
            },
            {
              id: 'drv-std',
              status: 'BUSY',
              verifyStatus: 'APPROVED',
              currentVehicleId: 'veh-std',
            },
          ],
        } as any;
      }
      if (u.includes('/locations/nearest')) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                driverId: 'drv-exp',
                latitude: 10.8,
                longitude: 106.7,
                distanceKm: 1,
              },
              {
                driverId: 'drv-std',
                latitude: 10.8,
                longitude: 106.7,
                distanceKm: 2,
              },
            ],
          }),
        } as any;
      }
      return { ok: false, status: 500, json: async () => ({}) } as any;
    }) as any;
    manifestRepo.find.mockResolvedValue([
      {
        id: 'm-exp',
        status: 'IN_PROGRESS',
        driverId: 'drv-exp',
        vehicleId: 'veh-exp',
        serviceType: 'EXPRESS',
        stops: [],
      },
      {
        id: 'm-std',
        status: 'IN_PROGRESS',
        driverId: 'drv-std',
        vehicleId: 'veh-std',
        serviceType: 'STANDARD',
        stops: [],
      },
    ]);

    const busy = await (service as any).gatherAvailableVehicles(
      {},
      106.7,
      10.8,
      15,
      [],
      [],
      'BUSY',
    );

    expect(busy.map((v: any) => v.vehicleId)).toEqual(['veh-std']);
  });

  describe('escrow-aware candidates', () => {
    const mockFleet = (paymentResponse: () => any) => {
      const vehicle = (id: string, driverId: string) => ({
        id,
        currentDriverId: driverId,
        status: 'ACTIVE',
        maxWeight: 100,
        boxLength: 50,
        boxWidth: 50,
        boxHeight: 50,
      });
      const fetchMock = jest.fn(async (url: any, init?: any) => {
        const u = String(url);
        if (u.includes('/payments/internal/driver-balances')) return paymentResponse();
        if (u.includes('/vehicles')) {
          return { ok: true, json: async () => [vehicle('veh-rich', 'drv-rich'), vehicle('veh-poor', 'drv-poor')] } as any;
        }
        if (u.includes('/drivers')) {
          return {
            ok: true,
            json: async () => [
              { id: 'drv-rich', userId: 'iam-rich', status: 'AVAILABLE', verifyStatus: 'APPROVED', currentVehicleId: 'veh-rich' },
              { id: 'drv-poor', userId: 'iam-poor', status: 'AVAILABLE', verifyStatus: 'APPROVED', currentVehicleId: 'veh-poor' },
            ],
          } as any;
        }
        if (u.includes('/locations/nearest')) {
          return {
            ok: true,
            json: async () => ({
              data: [
                { driverId: 'drv-rich', latitude: 10.8, longitude: 106.7, distanceKm: 2 },
                { driverId: 'drv-poor', latitude: 10.8, longitude: 106.7, distanceKm: 1 },
              ],
            }),
          } as any;
        }
        return { ok: false, status: 500, json: async () => ({}) } as any;
      });
      global.fetch = fetchMock as any;
      return fetchMock;
    };

    it('attaches each driver available balance so routing never offers more than they can hold', async () => {
      const { service, manifestRepo } = buildService();
      manifestRepo.find.mockResolvedValue([]);
      const fetchMock = mockFleet(() => ({
        ok: true,
        json: async () => ({ 'iam-rich': 3000000, 'iam-poor': '-20000.00' }),
      }));

      const vehicles = await (service as any).gatherAvailableVehicles({}, 106.7, 10.8, 15);

      expect(vehicles.map((v: any) => [v.vehicleId, v.escrowCapacity])).toEqual([
        ['veh-poor', -20000],
        ['veh-rich', 3000000],
      ]);
      const balanceCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/driver-balances'))!;
      // Hỏi theo id người dùng IAM (khoá ví chuẩn), không phải id hồ sơ Fleet.
      expect(JSON.parse(balanceCall[1].body).driverIds.sort()).toEqual(['iam-poor', 'iam-rich']);
    });

    it('still dispatches without a balance cap when payment-service is down', async () => {
      const { service, manifestRepo } = buildService();
      manifestRepo.find.mockResolvedValue([]);
      mockFleet(() => ({ ok: false, status: 503, json: async () => ({}) }));

      const vehicles = await (service as any).gatherAvailableVehicles({}, 106.7, 10.8, 15);

      expect(vehicles).toHaveLength(2);
      expect(vehicles.every((v: any) => v.escrowCapacity === undefined)).toBe(true);
    });

    it('the local fallback solver also keeps each route within the driver balance', () => {
      const { service } = buildService();
      const order = (orderId: string, declaredValue: number) => ({
        orderId,
        weightKg: 1,
        volumeCbm: 0.01,
        declaredValue,
        pickup: { lat: 10.8, lng: 106.7 },
        delivery: { lat: 10.81, lng: 106.71 },
      });
      const result = (service as any).solveLocalVrpFallback(
        [order('a', 600000), order('b', 600000)],
        [{ vehicleId: 'veh-1', driverId: 'drv-1', maxWeightKg: 100, maxVolumeCbm: 1, escrowCapacity: 1000000,
          currentLocation: { lat: 10.8, lng: 106.7 } }],
      );

      expect(result.manifests).toHaveLength(1);
      expect(result.manifests[0].orderIds).toEqual(['a']);
      expect(result.unassignedOrders).toEqual(['b']);
    });
  });

  it('never offers work to a driver whose KYC is not approved', async () => {
    const { service, manifestRepo } = buildService();
    const vehicle = (id: string, driverId: string) => ({
      id,
      currentDriverId: driverId,
      status: 'ACTIVE',
      maxWeight: 100,
      boxLength: 50,
      boxWidth: 50,
      boxHeight: 50,
    });
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/vehicles')) {
        return {
          ok: true,
          json: async () => [
            vehicle('veh-ok', 'drv-ok'),
            vehicle('veh-rej', 'drv-rej'),
          ],
        } as any;
      }
      if (u.includes('/drivers')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'drv-ok',
              status: 'BUSY',
              verifyStatus: 'APPROVED',
              currentVehicleId: 'veh-ok',
            },
            // Bị thu hồi KYC khi đang chạy chuyến: vẫn BUSY nhưng không được nhận thêm đơn ghép.
            {
              id: 'drv-rej',
              status: 'BUSY',
              verifyStatus: 'REJECTED',
              currentVehicleId: 'veh-rej',
            },
          ],
        } as any;
      }
      if (u.includes('/locations/nearest')) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                driverId: 'drv-ok',
                latitude: 10.8,
                longitude: 106.7,
                distanceKm: 1,
              },
              {
                driverId: 'drv-rej',
                latitude: 10.8,
                longitude: 106.7,
                distanceKm: 1,
              },
            ],
          }),
        } as any;
      }
      return { ok: false, status: 500, json: async () => ({}) } as any;
    }) as any;
    manifestRepo.find.mockResolvedValue([
      {
        id: 'm-ok',
        status: 'IN_PROGRESS',
        driverId: 'drv-ok',
        vehicleId: 'veh-ok',
        serviceType: 'STANDARD',
        stops: [],
      },
      {
        id: 'm-rej',
        status: 'IN_PROGRESS',
        driverId: 'drv-rej',
        vehicleId: 'veh-rej',
        serviceType: 'STANDARD',
        stops: [],
      },
    ]);

    const busy = await (service as any).gatherAvailableVehicles(
      {},
      106.7,
      10.8,
      15,
      [],
      [],
      'BUSY',
    );

    expect(busy.map((v: any) => v.vehicleId)).toEqual(['veh-ok']);
  });

  it('never offers work to a driver whose account an admin has locked', async () => {
    const { service, manifestRepo } = buildService();
    const vehicle = (id: string, driverId: string) => ({
      id,
      currentDriverId: driverId,
      status: 'ACTIVE',
      maxWeight: 100,
      boxLength: 50,
      boxWidth: 50,
      boxHeight: 50,
    });
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/vehicles')) {
        return {
          ok: true,
          json: async () => [
            vehicle('veh-ok', 'drv-ok'),
            vehicle('veh-locked', 'drv-locked'),
          ],
        } as any;
      }
      if (u.includes('/drivers')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'drv-ok',
              status: 'BUSY',
              verifyStatus: 'APPROVED',
              accountLocked: false,
              currentVehicleId: 'veh-ok',
            },
            // Bị khoá tài khoản khi đang chạy chuyến: vẫn BUSY tới hết chuyến dở
            // nhưng không được mời nhận thêm đơn ghép.
            {
              id: 'drv-locked',
              status: 'BUSY',
              verifyStatus: 'APPROVED',
              accountLocked: true,
              currentVehicleId: 'veh-locked',
            },
          ],
        } as any;
      }
      if (u.includes('/locations/nearest')) {
        return {
          ok: true,
          json: async () => ({
            data: [
              { driverId: 'drv-ok', latitude: 10.8, longitude: 106.7, distanceKm: 1 },
              { driverId: 'drv-locked', latitude: 10.8, longitude: 106.7, distanceKm: 1 },
            ],
          }),
        } as any;
      }
      return { ok: false, status: 500, json: async () => ({}) } as any;
    }) as any;
    manifestRepo.find.mockResolvedValue([
      {
        id: 'm-ok',
        status: 'IN_PROGRESS',
        driverId: 'drv-ok',
        vehicleId: 'veh-ok',
        serviceType: 'STANDARD',
        stops: [],
      },
      {
        id: 'm-locked',
        status: 'IN_PROGRESS',
        driverId: 'drv-locked',
        vehicleId: 'veh-locked',
        serviceType: 'STANDARD',
        stops: [],
      },
    ]);

    const busy = await (service as any).gatherAvailableVehicles(
      {},
      106.7,
      10.8,
      15,
      [],
      [],
      'BUSY',
    );

    expect(busy.map((v: any) => v.vehicleId)).toEqual(['veh-ok']);
  });

  it('refuses to manually append anything onto an EXPRESS route', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue({
      id: 'mnf-1',
      manifestCode: 'MNF-EXP',
      status: 'IN_PROGRESS',
      serviceType: 'EXPRESS',
      driverId: 'd',
      vehicleId: 'v',
      stops: [],
    });

    await expect(
      service.manualAppendToManifest('mnf-1', 'order-uuid'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to manually append an EXPRESS order onto another route', async () => {
    const { service, manifestRepo, addonOfferRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue({
      id: 'mnf-1',
      manifestCode: 'MNF-STD',
      status: 'IN_PROGRESS',
      serviceType: 'STANDARD',
      driverId: 'd',
      vehicleId: 'v',
      stops: [],
    });
    addonOfferRepo.findOne.mockResolvedValue(null);
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        id: 'order-uuid',
        orderCode: 'ORD-EXP',
        serviceType: 'EXPRESS',
        contact: { senderAddress: 'A', receiverAddress: 'B', senderLat: 10, senderLng: 106, receiverLat: 10, receiverLng: 106 },
      }),
    })) as any;

    await expect(
      service.manualAppendToManifest('mnf-1', 'order-uuid'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('marks the manifest of a manually assigned EXPRESS order as EXPRESS', async () => {
    const { service, manifestRepo } = buildService();
    global.fetch = jest.fn(async (url: any) => {
      if (String(url).includes('/orders/')) {
        return {
          ok: true,
          json: async () => ({
            id: 'order-uuid',
            orderCode: 'ORD-EXP',
            serviceType: 'EXPRESS',
            contact: {
              senderLat: 10.8,
              senderLng: 106.6,
              senderAddress: 'A',
              receiverLat: 10.7,
              receiverLng: 106.7,
              receiverAddress: 'B',
            },
            items: [ITEM()],
          }),
        } as any;
      }
      return {
        ok: true,
        json: async () => ({
          id: 'veh-1',
          plateNumber: '51K-1',
          currentDriverId: 'drv-1',
          status: 'ACTIVE',
          maxWeight: 1000,
          boxLength: 200,
          boxWidth: 200,
          boxHeight: 200,
        }),
      } as any;
    }) as any;
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);
    manifestRepo.save.mockImplementation(async (m: any) => ({
      ...m,
      id: 'mnf-1',
    }));

    const manifest = await service.manualAssignOrder('order-uuid', 'veh-1');

    expect(manifest.serviceType).toBe('EXPRESS');
  });
});

describe('DispatchService — promised ETA for on-time scoring', () => {
  afterEach(() => jest.restoreAllMocks());

  const flush = async () => {
    for (let i = 0; i < 5; i++)
      await new Promise((resolve) => setImmediate(resolve));
  };

  function buildWithEta(
    etaStops: Array<{ stopId: string; estimatedArrivalAt: string | null }>,
  ) {
    const ctx = buildService();
    const etaService = {
      getManifestEtas: jest.fn().mockResolvedValue({ stops: etaStops }),
    };
    const service = new DispatchService(
      ctx.manifestRepo as any,
      ctx.stopRepo as any,
      ctx.orderRepo as any,
      ctx.addonOfferRepo as any,
      ctx.arrivalExceptionRepo as any,
      ctx.gateway as any,
      ctx.arrivalGeofenceService as any,
      ctx.stopStatusEventOutbox as any,
      etaService as any,
    );
    return { ...ctx, service, etaService };
  }

  it('pins the ETA only on stops that do not have one yet and are still open', async () => {
    const { service, stopRepo, etaService } = buildWithEta([
      { stopId: 's-new', estimatedArrivalAt: '2026-09-23T03:00:00.000Z' },
      { stopId: 's-done', estimatedArrivalAt: '2026-09-23T02:00:00.000Z' },
      { stopId: 's-unknown', estimatedArrivalAt: null },
    ]);
    // The query already excludes stops that kept their earlier promise.
    stopRepo.find.mockResolvedValue([
      { id: 's-new', status: 'PENDING' },
      { id: 's-done', status: 'SUCCESS' },
      { id: 's-unknown', status: 'PENDING' },
    ]);

    (service as any).recordPlannedEtas('mnf-1');
    await flush();

    expect(etaService.getManifestEtas).toHaveBeenCalledWith(
      'mnf-1',
      expect.objectContaining({ roles: ['DISPATCHER'] }),
    );
    expect(stopRepo.find.mock.calls[0][0].where.manifestId).toBe('mnf-1');
    expect(stopRepo.update).toHaveBeenCalledTimes(1);
    expect(stopRepo.update).toHaveBeenCalledWith('s-new', {
      plannedEtaAt: new Date('2026-09-23T03:00:00.000Z'),
    });
  });

  it('never fails the caller when the ETA cannot be computed', async () => {
    const { service, stopRepo, etaService } = buildWithEta([]);
    etaService.getManifestEtas.mockRejectedValue(new Error('OSRM down'));

    expect(() => (service as any).recordPlannedEtas('mnf-1')).not.toThrow();
    await flush();

    expect(stopRepo.update).not.toHaveBeenCalled();
  });

  it('sends the promised ETA along with a completed delivery', async () => {
    const { service, stopRepo, manifestRepo, stopStatusEventOutbox } =
      buildService();
    const stop = {
      id: 'stop-1',
      manifestId: 'mnf-1',
      orderId: 'order-1',
      shipmentUnitIds: ['unit-1'],
      stopType: 'DELIVERY',
      status: 'ARRIVED',
      plannedEtaAt: new Date('2026-09-23T03:00:00.000Z'),
    };
    const nextStop = {
      id: 'stop-2',
      manifestId: 'mnf-1',
      orderId: 'order-2',
      status: 'PENDING',
      stopType: 'DELIVERY',
    };
    const stopsById: Record<string, any> = {
      'stop-1': stop,
      'stop-2': nextStop,
    };
    stopRepo.findOne.mockImplementation(
      async ({ where }: any) => stopsById[where.id] ?? null,
    );
    stopRepo.save.mockImplementation(async (value: any) => value);
    manifestRepo.findOne.mockResolvedValue({
      id: 'mnf-1',
      manifestCode: 'MNF-1',
      driverId: 'drv-1',
      status: 'IN_PROGRESS',
      stops: [stop, nextStop],
    });
    stopStatusEventOutbox.transition.mockResolvedValue({
      stop: { ...stop, status: 'SUCCESS' },
      changed: true,
      previousStatus: 'ARRIVED',
    });
    jest
      .spyOn(service as any, 'triggerFastRecoveryCheck')
      .mockImplementation(() => undefined);

    await service.updateStopStatus('stop-1', 'SUCCESS');

    expect(stopStatusEventOutbox.transition).toHaveBeenCalledWith(
      expect.objectContaining({ stopId: 'stop-1', status: 'SUCCESS' }),
    );
  });
});

describe('acceptAddonOffer escrow hold', () => {
  const TRANSACTION_REACHED = new Error('transaction reached');

  const addonOffer = (over: Partial<any> = {}) => ({
    id: 'offer-1',
    driverId: 'drv-1',
    manifestId: 'mnf-1',
    status: 'PENDING',
    expiresAt: new Date(Date.now() + 60_000),
    newOrderIds: ['order-new'],
    proposedStops: [
      // Đơn sẵn có trên chuyến: escrow đã giữ lúc nhận chuyến, không được cộng lại.
      {
        stopId: 'stop-old',
        orderId: 'order-old',
        type: 'PICKUP',
        declaredValue: 900_000,
        sequence: 1,
        lat: 0,
        lng: 0,
      },
      {
        orderId: 'order-new',
        type: 'PICKUP',
        declaredValue: 200_000,
        sequence: 2,
        lat: 0,
        lng: 0,
      },
      {
        orderId: 'order-new',
        type: 'DELIVERY',
        declaredValue: 200_000,
        sequence: 3,
        lat: 0,
        lng: 0,
      },
    ],
    ...over,
  });

  const setup = (offer: any) => {
    const built = buildService();
    built.addonOfferRepo.findOne.mockResolvedValue(offer);
    const transaction = jest.fn(async () => {
      throw TRANSACTION_REACHED;
    });
    (built.manifestRepo as any).manager = { transaction };
    return { ...built, transaction };
  };

  const paymentReplying = (status: number) => jest.fn(async () => ({ ok: status < 400, status })) as any;
  const callsTo = (path: string) =>
    (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).includes(path));

  it('refuses the add-on when payment-service cannot hold the new pickups', async () => {
    const { service, transaction } = setup(addonOffer());
    global.fetch = paymentReplying(409);

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toThrow(
      /Số dư không đủ để ký quỹ tiền hàng \(cần 200\.000đ\)/,
    );
    expect(transaction).not.toHaveBeenCalled();
  });

  it('holds only the newly added orders, keyed by manifest + order, and releases them when acceptance fails', async () => {
    const { service, transaction } = setup(addonOffer());
    global.fetch = paymentReplying(200);

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toBe(
      TRANSACTION_REACHED,
    );
    expect(transaction).toHaveBeenCalledTimes(1);

    const [holdCall] = callsTo('/driver-escrow/hold-batch');
    expect(JSON.parse(holdCall[1].body)).toEqual({
      driverId: 'drv-1',
      holds: [{ orderId: 'order-new', orderCode: null, amount: 200_000, holdKey: 'ESCROW-HOLD:mnf-1:order-new' }],
    });
    const [releaseCall] = callsTo('/driver-escrow/release-holds');
    expect(JSON.parse(releaseCall[1].body)).toEqual({
      driverId: 'drv-1',
      holds: [{ holdKey: 'ESCROW-HOLD:mnf-1:order-new' }],
    });
  });

  it('fails closed when payment-service is unreachable', async () => {
    const { service, transaction } = setup(addonOffer());
    global.fetch = jest.fn(async () => { throw new Error('ECONNREFUSED'); }) as any;

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toThrow(
      'Không giữ được ký quỹ tiền hàng lúc này, vui lòng thử lại.',
    );
    expect(transaction).not.toHaveBeenCalled();
  });

  it('skips the wallet call when the new orders carry no declared value', async () => {
    const offer = addonOffer({
      proposedStops: [
        {
          orderId: 'order-new',
          type: 'PICKUP',
          declaredValue: 0,
          sequence: 1,
          lat: 0,
          lng: 0,
        },
      ],
    });
    const { service } = setup(offer);
    global.fetch = jest.fn() as any;

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toBe(
      TRANSACTION_REACHED,
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('leaves invalid offers to the existing transaction checks', async () => {
    const { service, transaction } = setup(
      addonOffer({ driverId: 'someone-else' }),
    );
    global.fetch = jest.fn() as any;

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toBe(
      TRANSACTION_REACHED,
    );
    expect(global.fetch).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

describe('DispatchService — failed delivery (no recipient) keeps the route moving', () => {
  afterEach(() => jest.restoreAllMocks());

  const manifestWith = (stops: any[]) => ({
    id: 'manifest-1',
    manifestCode: 'MF-1',
    driverId: 'driver-1',
    status: 'IN_PROGRESS',
    stops,
  });

  it('passes the failure reason through and starts the next stop after a FAILED delivery', async () => {
    const { service, manifestRepo, stopRepo, gateway, stopStatusEventOutbox } = buildService();
    const failed = { id: 'stop-2', manifestId: 'manifest-1', stopType: 'DELIVERY', sequenceOrder: 2, status: 'FAILED', failureReason: 'RECIPIENT_UNREACHABLE' };
    const manifest = manifestWith([
      { id: 'stop-1', stopType: 'PICKUP', sequenceOrder: 1, status: 'SUCCESS' },
      failed,
      { id: 'stop-3', stopType: 'DELIVERY', sequenceOrder: 3, status: 'PENDING' },
      { id: 'ret-1', stopType: 'RETURN', sequenceOrder: 4, status: 'PENDING' },
    ]);
    stopStatusEventOutbox.transition
      .mockResolvedValueOnce({ stop: failed, changed: true, previousStatus: 'ARRIVED', returnStop: { id: 'ret-1' } })
      .mockResolvedValueOnce({ stop: { id: 'stop-3', status: 'IN_PROGRESS' }, changed: false, previousStatus: 'IN_PROGRESS' });
    stopRepo.findOne.mockResolvedValueOnce({ ...failed, status: 'ARRIVED' });
    stopRepo.find.mockResolvedValue([]);
    manifestRepo.findOne.mockResolvedValue(manifest);
    jest.spyOn(service as any, 'getManifestById').mockResolvedValue(manifest);

    await service.updateStopStatus('stop-2', 'FAILED', {
      evidenceImageUrl: 'https://example.test/door.jpg',
      failureReason: 'RECIPIENT_UNREACHABLE',
    }, 'driver-1');

    expect(stopStatusEventOutbox.transition).toHaveBeenNthCalledWith(1, expect.objectContaining({
      stopId: 'stop-2', status: 'FAILED', failureReason: 'RECIPIENT_UNREACHABLE',
    }));
    expect(stopStatusEventOutbox.transition).toHaveBeenNthCalledWith(2, expect.objectContaining({
      stopId: 'stop-3', status: 'IN_PROGRESS',
    }));
    expect(manifest.status).toBe('IN_PROGRESS');
    expect(gateway.emitManifestUpdated).toHaveBeenCalledWith('driver-1', manifest);
  });

  it('does not complete the manifest when the failed delivery was the last stop — the RETURN stop starts instead', async () => {
    const { service, manifestRepo, stopRepo, stopStatusEventOutbox } = buildService();
    const failed = { id: 'stop-2', manifestId: 'manifest-1', stopType: 'DELIVERY', sequenceOrder: 2, status: 'FAILED' };
    const manifest = manifestWith([
      { id: 'stop-1', stopType: 'PICKUP', sequenceOrder: 1, status: 'SUCCESS' },
      failed,
      { id: 'ret-1', stopType: 'RETURN', sequenceOrder: 3, status: 'PENDING' },
    ]);
    stopStatusEventOutbox.transition
      .mockResolvedValueOnce({ stop: failed, changed: true, previousStatus: 'ARRIVED', returnStop: { id: 'ret-1' } })
      .mockResolvedValueOnce({ stop: { id: 'ret-1', status: 'IN_PROGRESS' }, changed: false, previousStatus: 'IN_PROGRESS' });
    stopRepo.findOne.mockResolvedValueOnce({ ...failed, status: 'ARRIVED' });
    stopRepo.find.mockResolvedValue([]);
    manifestRepo.findOne.mockResolvedValue(manifest);
    jest.spyOn(service as any, 'getManifestById').mockResolvedValue(manifest);
    const fleetSync = jest.spyOn(service as any, 'synchronizeFleetDriverStatus').mockResolvedValue(undefined);

    await service.updateStopStatus('stop-2', 'FAILED', { failureReason: 'WRONG_ADDRESS' }, 'driver-1');

    expect(manifest.status).toBe('IN_PROGRESS');
    expect(fleetSync).not.toHaveBeenCalled();
    expect(stopStatusEventOutbox.transition).toHaveBeenNthCalledWith(2, expect.objectContaining({
      stopId: 'ret-1', status: 'IN_PROGRESS',
    }));
  });

  it('tells the driver app when a stop is completed elsewhere (e.g. driver-simulator), so a stale POD screen can leave', async () => {
    const { service, manifestRepo, stopRepo, gateway, stopStatusEventOutbox } = buildService();
    const completed = { id: 'stop-1', manifestId: 'manifest-1', stopType: 'PICKUP', sequenceOrder: 1, status: 'COMPLETED' };
    const manifest = manifestWith([
      completed,
      { id: 'stop-2', stopType: 'DELIVERY', sequenceOrder: 2, status: 'PENDING' },
    ]);
    stopStatusEventOutbox.transition
      .mockResolvedValueOnce({ stop: completed, changed: true, previousStatus: 'ARRIVED' })
      .mockResolvedValueOnce({ stop: { id: 'stop-2', status: 'IN_PROGRESS' }, changed: false, previousStatus: 'IN_PROGRESS' });
    stopRepo.findOne.mockResolvedValueOnce({ ...completed, status: 'ARRIVED' });
    stopRepo.find.mockResolvedValue([]);
    manifestRepo.findOne.mockResolvedValue(manifest);
    jest.spyOn(service as any, 'getManifestById').mockResolvedValue(manifest);

    await service.updateStopStatus('stop-1', 'COMPLETED', { evidenceImageUrl: 'https://example.test/pickup.jpg' }, 'driver-1');

    expect(gateway.emitManifestUpdated).toHaveBeenCalledWith('driver-1', manifest);
  });
});

describe('acceptManifest holds escrow synchronously', () => {
  afterEach(() => jest.restoreAllMocks());

  const offered = () => ({
    id: 'mnf-1',
    manifestCode: 'MF-1',
    driverId: 'drv-1',
    status: 'OFFERED',
    offerExpiresAt: new Date(Date.now() + 60_000),
    stops: [
      { id: 'p1', orderId: 'order-a', orderCode: 'ORD-A', stopType: 'PICKUP', declaredValue: 300_000 },
      { id: 'p2', orderId: 'order-a', orderCode: 'ORD-A', stopType: 'PICKUP', declaredValue: 100_000 },
      { id: 'p3', orderId: 'order-b', orderCode: 'ORD-B', stopType: 'PICKUP', declaredValue: 0 },
      { id: 'd1', orderId: 'order-a', stopType: 'DELIVERY', declaredValue: 400_000 },
    ],
  });

  const setup = (affected: number) => {
    const built = buildService();
    built.manifestRepo.findOne.mockResolvedValue(offered());
    const execute = jest.fn(async () => ({ affected }));
    built.manifestRepo.createQueryBuilder.mockReturnValue({
      update: () => ({ set: () => ({ where: () => ({ execute }) }) }),
    });
    jest.spyOn(built.service as any, 'assertAcceptancePrerequisites').mockResolvedValue(undefined);
    return { ...built, execute };
  };

  it('holds every order with a declared value before the offer is taken, and refuses when it cannot', async () => {
    const { service, execute } = setup(1);
    global.fetch = jest.fn(async () => ({ ok: false, status: 409 })) as any;

    await expect(service.acceptManifest('mnf-1')).rejects.toThrow(/Số dư không đủ/);

    expect(execute).not.toHaveBeenCalled();
    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body).toEqual({
      driverId: 'drv-1',
      holds: [{ orderId: 'order-a', orderCode: 'ORD-A', amount: 400_000, holdKey: 'ESCROW-HOLD:mnf-1:order-a' }],
    });
  });

  it('releases the holds when another acceptance won the race', async () => {
    const { service } = setup(0);
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as any;

    await expect(service.acceptManifest('mnf-1')).rejects.toThrow('Manifest offer is no longer available');

    const urls = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
    expect(urls[0]).toContain('/driver-escrow/hold-batch');
    expect(urls[1]).toContain('/driver-escrow/release-holds');
  });
});

describe('pickup confirmation requires the order escrow', () => {
  afterEach(() => jest.restoreAllMocks());

  const pickup = { id: 'p1', manifestId: 'mnf-1', orderId: 'order-a', orderCode: 'ORD-A', stopType: 'PICKUP', status: 'ARRIVED', declaredValue: 300_000 };

  const setup = () => {
    const built = buildService();
    built.stopRepo.findOne.mockResolvedValue(pickup);
    built.manifestRepo.findOne.mockResolvedValue({ id: 'mnf-1', driverId: 'drv-1', status: 'ASSIGNED', stops: [pickup] });
    return built;
  };

  it('blocks the pickup when the escrow cannot be held', async () => {
    const { service, stopStatusEventOutbox } = setup();
    global.fetch = jest.fn(async () => ({ ok: false, status: 409 })) as any;

    await expect(service.updateStopStatus('p1', 'COMPLETED', { evidenceImageUrl: 'https://e.test/a.jpg' }, 'drv-1'))
      .rejects.toThrow(/rồi xác nhận lấy hàng lại/);
    expect(stopStatusEventOutbox.transition).not.toHaveBeenCalled();
  });

  it('re-sends the same idempotent hold and proceeds when it is already in place', async () => {
    const { service, stopStatusEventOutbox } = setup();
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as any;
    stopStatusEventOutbox.transition.mockResolvedValue({ stop: { ...pickup, status: 'COMPLETED' }, changed: false, previousStatus: 'COMPLETED' });

    await service.updateStopStatus('p1', 'COMPLETED', { evidenceImageUrl: 'https://e.test/a.jpg' }, 'drv-1');

    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.holds[0].holdKey).toBe('ESCROW-HOLD:mnf-1:order-a');
    expect(stopStatusEventOutbox.transition).toHaveBeenCalled();
  });

  it('asks the app to retry later when payment-service is down', async () => {
    const { service, stopStatusEventOutbox } = setup();
    global.fetch = jest.fn(async () => { throw new Error('ECONNREFUSED'); }) as any;

    await expect(service.updateStopStatus('p1', 'COMPLETED', {}, 'drv-1'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(stopStatusEventOutbox.transition).not.toHaveBeenCalled();
  });
});

describe('driver stop updates are limited to accepted manifests and picked-up goods', () => {
  afterEach(() => jest.restoreAllMocks());

  const pickup = { id: 'p1', manifestId: 'mnf-1', orderId: 'order-a', stopType: 'PICKUP', status: 'IN_PROGRESS', shipmentUnitIds: ['u1'] };
  const delivery = { id: 'd1', manifestId: 'mnf-1', orderId: 'order-a', stopType: 'DELIVERY', status: 'PENDING', shipmentUnitIds: ['u1'] };

  const setup = (manifestStatus: string, stops: any[]) => {
    const built = buildService();
    built.stopRepo.findOne.mockImplementation(async ({ where }: any) => stops.find((stop) => stop.id === where.id) ?? null);
    built.stopRepo.find.mockImplementation(async ({ where }: any) =>
      stops.filter((stop) => stop.manifestId === where.manifestId && stop.orderId === where.orderId && stop.stopType === where.stopType));
    built.manifestRepo.findOne.mockResolvedValue({ id: 'mnf-1', driverId: 'drv-1', status: manifestStatus, stops });
    return built;
  };

  it.each(['OFFERED', 'REJECTED', 'CANCELED', 'COMPLETED', 'ABORTED_INCIDENT'])(
    'rejects any driver stop update while the manifest is %s',
    async (manifestStatus) => {
      const { service, stopStatusEventOutbox } = setup(manifestStatus, [pickup, { ...delivery, status: 'ARRIVED' }]);

      await expect(service.updateStopStatus('d1', 'COMPLETED', { evidenceImageUrl: 'https://e.test/a.jpg' }, 'drv-1'))
        .rejects.toBeInstanceOf(ConflictException);
      expect(stopStatusEventOutbox.transition).not.toHaveBeenCalled();
    },
  );

  it.each(['PENDING', 'IN_PROGRESS'])('never completes a delivery straight from %s (skips ARRIVED + geofence)', async (status) => {
    const { service, stopStatusEventOutbox } = setup('IN_PROGRESS', [{ ...pickup, status: 'COMPLETED' }, { ...delivery, status }]);

    await expect(service.updateStopStatus('d1', 'COMPLETED', { evidenceImageUrl: 'https://e.test/a.jpg' }, 'drv-1'))
      .rejects.toThrow(/must be ARRIVED/);
    expect(stopStatusEventOutbox.transition).not.toHaveBeenCalled();
  });

  it('blocks arriving at a delivery whose goods were not picked up on this manifest', async () => {
    const { service, arrivalGeofenceService } = setup('IN_PROGRESS', [pickup, { ...delivery, status: 'IN_PROGRESS' }]);

    await expect(service.updateStopStatus('d1', 'ARRIVED', {}, 'drv-1')).rejects.toThrow(/lấy hàng xong/);
    expect(arrivalGeofenceService.verifyArrival).not.toHaveBeenCalled();
  });

  it('ignores the pickup of other units of the same order', async () => {
    const otherUnitPickup = { ...pickup, id: 'p2', shipmentUnitIds: ['u2'] };
    const { service, stopStatusEventOutbox } = setup('IN_PROGRESS', [
      { ...pickup, status: 'COMPLETED' }, otherUnitPickup, { ...delivery, status: 'IN_PROGRESS' },
    ]);
    stopStatusEventOutbox.transition.mockResolvedValue({ stop: { ...delivery, status: 'ARRIVED' }, changed: false, previousStatus: 'ARRIVED' });

    await service.updateStopStatus('d1', 'ARRIVED', {}, 'drv-1');
    expect(stopStatusEventOutbox.transition).toHaveBeenCalled();
  });

  it('lets an identical retry through so the outbox can answer idempotently', async () => {
    const done = { ...delivery, status: 'COMPLETED' };
    const { service, stopStatusEventOutbox } = setup('COMPLETED', [{ ...pickup, status: 'COMPLETED' }, done]);
    stopStatusEventOutbox.transition.mockResolvedValue({ stop: done, changed: false, previousStatus: 'COMPLETED' });

    await expect(service.updateStopStatus('d1', 'COMPLETED', { evidenceImageUrl: 'https://e.test/a.jpg' }, 'drv-1'))
      .resolves.toMatchObject({ status: 'COMPLETED' });
  });
});

describe('DispatchService — declined offers are not re-offered to the same driver', () => {
  afterEach(() => jest.restoreAllMocks());

  const unit = (orderId: string, parentOrderId: string, over: Partial<any> = {}) => ({
    orderId,
    parentOrderId,
    pickup: { lat: 10.8, lng: 106.7 },
    delivery: { lat: 10.75, lng: 106.65 },
    weightKg: 10,
    serviceType: 'STANDARD',
    ...over,
  });

  function stubRecursivePlans(service: DispatchService) {
    const original = (service as any).planAutoDispatch.bind(service);
    const calls: any[] = [];
    jest
      .spyOn(service as any, 'planAutoDispatch')
      .mockImplementation((request: any, blacklist: any, ctx: any, skip: any) => {
        if (!ctx?.declinedOffersApplied) return original(request, blacklist, ctx, skip);
        calls.push({ orderIds: request.orders.map((o: any) => o.orderId), ctx });
        return Promise.resolve({ success: true, manifests: [], unassignedOrderIds: [], totalOrdersDispatched: 0 });
      });
    return calls;
  }

  it('excludes every driver who declined the order recently and counts the attempt from history', async () => {
    const { service, stopRepo, addonOfferRepo } = buildService();
    // Same driver rejected twice (two manifests), another driver let an add-on offer expire.
    stopRepo.find.mockResolvedValue([
      { orderId: 'parent-A', manifest: { id: 'm1', driverId: 'drv-near', vehicleId: 'veh-near' } },
      { orderId: 'parent-A', manifest: { id: 'm2', driverId: 'drv-near', vehicleId: 'veh-near' } },
    ]);
    addonOfferRepo.find.mockResolvedValue([
      { id: 'addon-1', driverId: 'drv-busy', vehicleId: 'veh-busy', newOrderSnapshots: [unit('u-A1', 'parent-A')] },
      { id: 'addon-2', driverId: 'drv-other', vehicleId: 'veh-other', newOrderSnapshots: [unit('u-Z', 'parent-Z')] },
    ]);
    const calls = stubRecursivePlans(service);

    await service.planAutoDispatch({ orders: [unit('u-A1', 'parent-A'), unit('u-A2', 'parent-A'), unit('u-B1', 'parent-B')] } as any);

    expect(calls).toHaveLength(2);
    const fresh = calls.find((call) => call.orderIds.includes('u-B1'));
    expect(fresh.orderIds).toEqual(['u-B1']);
    expect(fresh.ctx.excludedDriverIds ?? []).toEqual([]);

    const declined = calls.find((call) => call.orderIds.includes('u-A1'));
    expect(declined.orderIds).toEqual(['u-A1', 'u-A2']);
    expect(declined.ctx.excludedDriverIds.sort()).toEqual(['drv-busy', 'drv-near']);
    expect(declined.ctx.excludedVehicleIds.sort()).toEqual(['veh-busy', 'veh-near']);
    expect(declined.ctx.attempt).toBe(4); // 3 declined offers -> this is offer #4
  });

  it('dispatches a declined EXPRESS order before the ordinary batch', async () => {
    const { service, stopRepo, addonOfferRepo } = buildService();
    stopRepo.find.mockResolvedValue([
      { orderId: 'parent-X', manifest: { id: 'm1', driverId: 'drv-1', vehicleId: 'veh-1' } },
      { orderId: 'parent-S', manifest: { id: 'm2', driverId: 'drv-2', vehicleId: 'veh-2' } },
    ]);
    addonOfferRepo.find.mockResolvedValue([]);
    const calls = stubRecursivePlans(service);

    await service.planAutoDispatch({
      orders: [unit('u-S', 'parent-S'), unit('u-F', 'parent-F'), unit('u-X', 'parent-X', { serviceType: 'EXPRESS' })],
    } as any);

    expect(calls.map((call) => call.orderIds)).toEqual([['u-X'], ['u-F'], ['u-S']]);
  });

  it('plans normally when nobody declined the orders', async () => {
    const { service, stopRepo, addonOfferRepo } = buildService();
    stopRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    const helper = jest.spyOn(service as any, 'planWithDeclinedOfferExclusions');
    jest.spyOn(service as any, 'parentOrdersOnLiveManifests').mockResolvedValue(new Set());
    jest.spyOn(service as any, 'offerAddonInsertions').mockResolvedValue({ offers: [], acceptedOrderIds: new Set() });
    jest.spyOn(service as any, 'gatherAvailableVehicles').mockResolvedValue([]);
    jest.spyOn(service as any, 'markOrdersWaitingForDriver').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'notifyManualInterventionRequired').mockResolvedValue(undefined);

    await service.planAutoDispatch({ orders: [unit('u-B1', 'parent-B')] } as any);

    expect(helper).not.toHaveBeenCalled();
  });
});
