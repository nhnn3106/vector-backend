import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { offlineEscrowStore } from './escrow-acceptance.fixture';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { ManifestAddonOffer } from '../entities/manifest-addon-offer.entity';
import { EscrowAcceptanceOperation } from '../entities/escrow-acceptance-operation.entity';
import { DispatchService } from './dispatch.service';
import { RedispatchExhaustedEventSchema } from '../agent/contracts/agent-events';

// These legacy repository-double tests do not model PostgreSQL locks. The real
// reservation function and transactional writer integration have dedicated tests.
jest.mock('./shipment-unit-reservation', () => ({
  lockShipmentUnitReservations: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));
jest.mock('amqplib', () => ({
  connect: jest
    .fn()
    .mockRejectedValue(new Error('Offline test: broker disabled')),
}));

jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));
jest.mock('amqplib', () => ({
  connect: jest.fn().mockRejectedValue(new Error('Offline test: broker disabled')),
}));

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
    emitManifestUpdatedToStaff: jest.fn(),
    emitManualInterventionRequired: jest.fn(),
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
  (manifestRepo as any).manager = {
    transaction: jest.fn(async (work: any) => work({
      getRepository: (entity: any) => entity === Manifest ? manifestRepo : stopRepo,
    })),
  };
  const service = new DispatchService(
    manifestRepo as any,
    stopRepo as any,
    orderRepo as any,
    addonOfferRepo as any,
    arrivalExceptionRepo as any,
    gateway as any,
    arrivalGeofenceService as any,
    stopStatusEventOutbox as any,
    undefined,
    { publish: jest.fn().mockResolvedValue(false) } as any,
  );
  jest.spyOn(service as any, 'persistReservedAddonOffer').mockImplementation(
    async (offer: any) => addonOfferRepo.save(offer),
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
    const publish = (service as any).rabbitPublisher.publish as jest.Mock;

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

    await expect(
      service.updateStopStatus('stop-1', 'ARRIVED', undefined, 'driver-1'),
    ).resolves.toMatchObject({ status: 'ARRIVED' });

    expect(arrivalGeofenceService.verifyArrival).toHaveBeenCalledWith(
      inProgressStop,
      'driver-1',
    );
    expect(stopStatusEventOutbox.transition).toHaveBeenCalledTimes(1);
    expect((service as any).rabbitPublisher.publish).not.toHaveBeenCalled();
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
        status: 'CREATED',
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
        status: 'CREATED',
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
        status: 'CREATED',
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
        status: 'CREATED',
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
        status: 'CREATED',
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
        status: 'CREATED',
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
    status: 'CREATED',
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
      if (u.includes('/locations/internal/drivers/')) return { ok: true, json: async () => ({ data: { driverId: vehicle.currentDriverId, latitude: 10.8, longitude: 106.7, lastSeenAt: new Date().toISOString(), ageSeconds: 0, isStale: false } }) } as any;
      if (u.includes('/drivers/')) return { ok: true, json: async () => ({ id: vehicle.currentDriverId, verifyStatus: 'APPROVED', status: 'AVAILABLE', accountLocked: false, currentVehicleId: vehicle.id }) } as any;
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
      stops: [
        {
          stopType: 'PICKUP',
          orderId: 'o1',
          status: 'CANCELED',
          businessUserId: 'biz-1',
        },
      ],
    };
    const planSpy = jest.spyOn(service as any, 'planAutoDispatch');
    const manager = {
      findOne: jest.fn().mockResolvedValue(exhausted),
      find: jest.fn().mockResolvedValue(exhausted.stops),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn(),
    };
    (
      manifestRepo as unknown as {
        manager: {
          transaction: (
            work: (port: typeof manager) => Promise<unknown>,
          ) => Promise<unknown>;
        };
      }
    ).manager = {
      transaction: (work: (port: typeof manager) => Promise<unknown>) =>
        work(manager),
    };
    await (service as any).redispatchClosedManifestOffer(exhausted);

    expect(manager.update).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'mnf-4', status: 'REJECTED', offerResolution: 'DRIVER_REJECTED' },
      { offerResolution: 'RETRY_EXHAUSTED' },
    );
    expect(manager.query).not.toHaveBeenCalled(); // legacy non-UUID data cannot mint a C1 event
    expect(planSpy).not.toHaveBeenCalled(); // no fresh offer -> no lingering reservation
    // Cảnh báo chỉ tới doanh nghiệp chủ đơn (cùng back-office), không phát cho mọi socket.
    expect(gateway.emitManualInterventionRequired).toHaveBeenCalledWith(
      expect.objectContaining({ orderIds: ['o1'] }),
      new Map([['o1', 'biz-1']]),
    );
  });
});

describe('durable exhaustion transaction (offline doubles)', () => {
  const manifestId = '11111111-1111-4111-8111-111111111111';
  const orderId = '22222222-2222-4222-8222-222222222222';
  const now = new Date('2026-10-12T10:00:00.000Z');

  function setup(overrides: Record<string, unknown> = {}) {
    const built = buildService();
    let row = {
      id: manifestId,
      manifestCode: 'MNF-4',
      status: 'REJECTED',
      driverId: 'drv-1',
      vehicleId: 'veh-1',
      zoneId: 'HCM-ALL',
      offerAttempt: 4,
      offerResolution: 'DRIVER_REJECTED',
      ...overrides,
    };
    const stops = [1, 2].map(() => ({
      stopType: 'PICKUP',
      orderId,
      status: 'CANCELED',
    }));
    const input = { ...row, offerAttempt: 4, stops };
    const records: [string, string, string][] = [];
    const manager = {
      findOne: jest.fn(() => Promise.resolve({ ...row })),
      find: jest.fn(() => Promise.resolve(stops)),
      update: jest.fn(
        (
          _entity: unknown,
          criteria: { status: string },
          values: { offerResolution: string },
        ) => {
          if (
            !row ||
            row.status !== criteria.status ||
            row.offerResolution === 'RETRY_EXHAUSTED'
          )
            return Promise.resolve({ affected: 0 });
          row = { ...row, ...values };
          return Promise.resolve({ affected: 1 });
        },
      ),
      query: jest.fn((_sql: string, args: [string, string, string]) => {
        records.push(args);
        return Promise.resolve([]);
      }),
    };
    // Models serialized row-lock ordering and rollback, not actual PostgreSQL isolation.
    let tail = Promise.resolve();
    const transaction = jest.fn(
      (work: (port: typeof manager) => Promise<boolean>) => {
        const pending = tail.then(async () => {
          const before = { ...row };
          const count = records.length;
          try {
            return await work(manager);
          } catch (error) {
            row = before;
            records.splice(count);
            throw error;
          }
        });
        tail = pending.then(
          () => undefined,
          () => undefined,
        );
        return pending;
      },
    );
    (
      built.manifestRepo as unknown as {
        manager: { transaction: typeof transaction };
      }
    ).manager = { transaction };
    const core = built.service as unknown as {
      maxManifestRedispatchAttempts: number;
      redispatchClosedManifestOffer: (snapshot: typeof input) => Promise<void>;
      notifyManualInterventionRequired: (notice: unknown) => Promise<void>;
      planAutoDispatch: (...args: unknown[]) => Promise<unknown>;
      gatherCandidateOrders: (request: unknown) => Promise<unknown[]>;
    };
    core.maxManifestRedispatchAttempts = 3;
    const notice = jest
      .spyOn(core, 'notifyManualInterventionRequired')
      .mockResolvedValue(undefined);
    const plan = jest.spyOn(core, 'planAutoDispatch');
    return {
      ...built,
      core,
      manager,
      transaction,
      notice,
      plan,
      input,
      records,
      row: () => row,
    };
  }

  beforeEach(() => jest.useFakeTimers().setSystemTime(now));
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each(['DRIVER_REJECTED', 'OFFER_TIMEOUT'])(
    'records %s exhaustion from persisted C1 evidence',
    async (reason) => {
      const f = setup({ offerResolution: reason });
      f.input.offerResolution =
        reason === 'DRIVER_REJECTED' ? 'OFFER_TIMEOUT' : 'DRIVER_REJECTED';
      await f.core.redispatchClosedManifestOffer(f.input);
      expect(f.transaction).toHaveBeenCalledTimes(1);
      expect(f.manager.findOne).toHaveBeenCalledWith(expect.anything(), {
        where: { id: manifestId },
        lock: { mode: 'pessimistic_write' },
      });
      expect(f.manager.find).toHaveBeenCalledWith(expect.anything(), {
        where: { manifestId },
      });
      expect(f.manager.update).toHaveBeenCalledWith(
        expect.anything(),
        {
          id: manifestId,
          status: 'REJECTED',
          offerResolution: reason,
        },
        { offerResolution: 'RETRY_EXHAUSTED' },
      );
      expect(f.records).toHaveLength(1);
      expect(f.manager.query.mock.calls[0][0]).toContain(
        'INSERT INTO stop_status_event_outbox',
      );
      const [eventId, aggregateId, payload] = f.records[0];
      expect(RedispatchExhaustedEventSchema.parse(JSON.parse(payload))).toEqual(
        {
          eventId,
          eventVersion: 1,
          eventType: 'dispatch.redispatch_exhausted.v1',
          aggregateType: 'Manifest',
          manifestId: aggregateId,
          parentOrderIds: [orderId],
          offerAttempt: 4,
          maxRedispatchAttempts: 3,
          finalCloseReason: reason,
          occurredAt: now.toISOString(),
          correlationId: eventId,
          causationId: null,
        },
      );
      expect(f.row().offerResolution).toBe('RETRY_EXHAUSTED');
      expect(f.manifestRepo.update).not.toHaveBeenCalled();
      expect(f.plan).not.toHaveBeenCalled();
      expect(f.stopRepo.update).not.toHaveBeenCalled();
      expect(f.notice).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the under-limit path and candidate exclusions unchanged', async () => {
    const f = setup();
    f.input.offerAttempt = 3;
    jest
      .spyOn(f.core, 'gatherCandidateOrders')
      .mockResolvedValue([{ orderId: 'unit', parentOrderId: orderId }]);
    f.plan.mockResolvedValue({});
    await f.core.redispatchClosedManifestOffer(f.input);
    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.plan).toHaveBeenCalledWith(expect.anything(), ['veh-1'], {
      attempt: 4,
      excludedVehicleIds: ['veh-1'],
      excludedDriverIds: ['drv-1'],
    });
    expect(f.records).toHaveLength(0);
  });

  it('ignores sequential replay', async () => {
    const f = setup();
    const replay = { ...f.input };
    await f.core.redispatchClosedManifestOffer(f.input);
    await f.core.redispatchClosedManifestOffer(replay);
    expect(f.records).toHaveLength(1);
    expect(f.notice).toHaveBeenCalledTimes(1);
  });

  it('inserts once for concurrent callers under the mocked row lock', async () => {
    const f = setup();
    await Promise.all(
      [1, 2].map(() => f.core.redispatchClosedManifestOffer({ ...f.input })),
    );
    expect(f.records).toHaveLength(1);
    expect(f.manager.update).toHaveBeenCalledTimes(1);
    expect(f.notice).toHaveBeenCalledTimes(1);
  });

  it('rolls back INSERT failure without standalone fallback', async () => {
    const f = setup();
    f.manager.query.mockRejectedValueOnce(new Error('insert failed'));
    await expect(f.core.redispatchClosedManifestOffer(f.input)).rejects.toThrow(
      'insert failed',
    );
    expect(f.row().offerResolution).toBe('DRIVER_REJECTED');
    expect(f.input.offerResolution).toBe('DRIVER_REJECTED');
    expect(f.records).toHaveLength(0);
    expect(f.manifestRepo.update).not.toHaveBeenCalled();
    expect(f.notice).not.toHaveBeenCalled();
    await f.core.redispatchClosedManifestOffer(f.input);
    expect(f.records).toHaveLength(1);
  });

  it.each([
    { offerAttempt: null },
    { offerResolution: null },
    { id: 'legacy-id' },
  ])(
    'preserves legacy exhaustion without fabricated C1 data: %j',
    async (missing) => {
      const f = setup(missing);
      await f.core.redispatchClosedManifestOffer(f.input);
      expect(f.row().offerResolution).toBe('RETRY_EXHAUSTED');
      expect(f.manager.query).not.toHaveBeenCalled();
      expect(f.notice).toHaveBeenCalledTimes(1);
      expect(f.plan).not.toHaveBeenCalled();
    },
  );

  it('does not substitute caller parent IDs for absent persisted pickup evidence', async () => {
    const f = setup();
    f.manager.find.mockResolvedValue([]);
    await f.core.redispatchClosedManifestOffer(f.input);
    expect(f.row().offerResolution).toBe('RETRY_EXHAUSTED');
    expect(f.records).toHaveLength(0);
    expect(f.notice).toHaveBeenCalledTimes(1);
  });

  it('records the persisted attempt instead of the caller attempt', async () => {
    const f = setup({ offerAttempt: 5 });
    await f.core.redispatchClosedManifestOffer(f.input);
    expect(
      RedispatchExhaustedEventSchema.parse(JSON.parse(f.records[0][2]))
        .offerAttempt,
    ).toBe(5);
  });

  it('does not infer an unavailable C1 retry limit from the attempt', async () => {
    const f = setup();
    f.core.maxManifestRedispatchAttempts = 0;
    await f.core.redispatchClosedManifestOffer(f.input);
    expect(f.row().offerResolution).toBe('RETRY_EXHAUSTED');
    expect(f.records).toHaveLength(0);
    expect(f.notice).toHaveBeenCalledTimes(1);
  });

  it.each([{ status: 'OFFERED' }, { status: 'ACCEPTED' }, { offerAttempt: 3 }])(
    'rejects incompatible current source: %j',
    async (overrides) => {
      const f = setup(overrides);
      await f.core.redispatchClosedManifestOffer(f.input);
      expect(f.manager.update).not.toHaveBeenCalled();
      expect(f.records).toHaveLength(0);
      expect(f.notice).not.toHaveBeenCalled();
    },
  );

  it('does not INSERT when the conditional update loses', async () => {
    const f = setup();
    f.manager.update.mockResolvedValueOnce({ affected: 0 });
    await f.core.redispatchClosedManifestOffer(f.input);
    expect(f.records).toHaveLength(0);
    expect(f.notice).not.toHaveBeenCalled();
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
    manifestRepo.find.mockResolvedValueOnce([terminalManifest]).mockResolvedValueOnce([]);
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

    // MT 8.6: một query lấy manifest đang chạy cho mọi tài xế, không còn count từng người.
    expect(manifestRepo.count).not.toHaveBeenCalled();
    expect(manifestRepo.find).toHaveBeenCalledTimes(2);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('never releases a driver with a new active manifest', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.find
      .mockResolvedValueOnce([terminalManifest])
      .mockResolvedValueOnce([{ id: 'active-1', driverId: 'driver-1' }]);
    global.fetch = jest.fn() as any;

    await (service as any).reconcileTerminalManifestFleetStatus();

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not overwrite OFFLINE/AVAILABLE or BUSY on a different vehicle', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.find.mockResolvedValueOnce([terminalManifest]).mockResolvedValueOnce([]);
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

  it('checks many drivers with one active-manifest query and releases only those without one', async () => {
    const { service, manifestRepo } = buildService();
    const terminals = ['d1', 'd2', 'd3'].map(driverId => ({ ...terminalManifest, id: `t-${driverId}`, driverId, vehicleId: `v-${driverId}` }));
    manifestRepo.find
      .mockResolvedValueOnce(terminals)
      .mockResolvedValueOnce([{ id: 'a', driverId: 'd2' }]);
    const restore = jest.spyOn(service as any, 'restoreFleetAvailabilityIfSafe').mockResolvedValue(undefined);

    await (service as any).reconcileTerminalManifestFleetStatus();

    expect(manifestRepo.find).toHaveBeenCalledTimes(2);
    expect(manifestRepo.count).not.toHaveBeenCalled();
    expect(restore.mock.calls.map(call => (call[0] as any).driverId)).toEqual(['d1', 'd3']);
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
      // MT 8.7: manifest đang chạy của các xe ứng viên được nạp bằng một find thay cho findOne mỗi vòng.
      manifestRepo.find.mockResolvedValue([{
        id: 'mnf-1',
        manifestCode: 'MNF-1',
        driverId: 'drv-1',
        vehicleId: 'veh-1',
        status: 'IN_PROGRESS',
        version: 3,
        stops: [],
      }]);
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
      // Lô chèn đơn đi qua callAiRoutingInsert từng xe để giữ nguyên các giả lập bên dưới.
      jest
        .spyOn(service as any, 'callAiRoutingInsertBatch')
        .mockImplementation((orders: any, vehicles: any) =>
          Promise.all(
            vehicles.map((v: any) => (service as any).callAiRoutingInsert(orders, v)),
          ),
        );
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
      // Lô chèn đơn đi qua callAiRoutingInsert từng xe để giữ nguyên các giả lập bên dưới.
      jest
        .spyOn(service as any, 'callAiRoutingInsertBatch')
        .mockImplementation((orders: any, vehicles: any) =>
          Promise.all(
            vehicles.map((v: any) => (service as any).callAiRoutingInsert(orders, v)),
          ),
        );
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
    const { service, manifestRepo, addonOfferRepo, stopRepo } = buildService();
    stopRepo.find.mockResolvedValue([]); // no stop holds these orders
    manifestRepo.find.mockResolvedValue([]); // no active manifests
    addonOfferRepo.find.mockResolvedValue([]); // no pending add-on offers
    const order = {
      status: 'CREATED',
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

  it('skips a unit already held by a stop on an offered route (looked up only for these orders)', async () => {
    const { service, addonOfferRepo, stopRepo } = buildService();
    addonOfferRepo.find.mockResolvedValue([]);
    stopRepo.find.mockResolvedValue([
      { orderId: 'order-9', status: 'PENDING', shipmentUnitIds: ['unit-9'], manifest: { status: 'OFFERED' } },
      { orderId: 'order-9', status: 'PENDING', shipmentUnitIds: ['unit-10'], manifest: { status: 'REJECTED' } },
    ]);
    const order = {
      status: 'CREATED', id: 'order-9', orderCode: 'ORD-9', customerId: 'cust-1', paymentMethod: 'PREPAID', shippingFee: 12000,
      contact: { senderLat: 10.78, senderLng: 106.7, receiverLat: 10.77, receiverLng: 106.69 },
      items: [{ id: 'item-9', weight: 5, quantity: 2 }],
      shipmentUnits: [
        { id: 'unit-9', orderItemId: 'item-9', status: 'CREATED', unitCode: 'ORD-9-P001' },
        { id: 'unit-10', orderItemId: 'item-9', status: 'CREATED', unitCode: 'ORD-9-P002' },
      ],
    };
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({ data: { content: url.includes('status=CREATED') ? [order] : [] } }),
      })) as any);

    const candidates = await (service as any).gatherCandidateOrders({});

    expect(candidates.map((c: any) => c.shipmentUnitId)).toEqual(['unit-10']);
    expect(stopRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderId: expect.anything() } }),
    );
  });

  it('leaves units still queued for new-order dispatch to that path', async () => {
    const { service, addonOfferRepo, stopRepo } = buildService();
    addonOfferRepo.find.mockResolvedValue([]);
    stopRepo.find.mockResolvedValue([]);
    (service as any).pendingNewOrders.push({ orders: [{ orderId: 'unit-12' }], resolve: jest.fn(), reject: jest.fn() });
    const order = {
      status: 'CREATED', id: 'order-12', orderCode: 'ORD-12', customerId: 'cust-1', paymentMethod: 'PREPAID', shippingFee: 12000,
      contact: { senderLat: 10.78, senderLng: 106.7, receiverLat: 10.77, receiverLng: 106.69 },
      items: [{ id: 'item-12', weight: 5, quantity: 2 }],
      shipmentUnits: [
        { id: 'unit-11', orderItemId: 'item-12', status: 'CREATED', unitCode: 'ORD-12-P001' },
        { id: 'unit-12', orderItemId: 'item-12', status: 'CREATED', unitCode: 'ORD-12-P002' },
      ],
    };
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () => ({ data: { content: url.includes('status=CREATED') ? [order] : [] } }),
      })) as any);

    const candidates = await (service as any).gatherCandidateOrders({});

    expect(candidates.map((c: any) => c.shipmentUnitId)).toEqual(['unit-11']);
  });

  it('also fetches DELAYED orders (a failed accident redispatch never goes back to CREATED)', async () => {
    const { service, manifestRepo, addonOfferRepo, stopRepo, orderRepo } = buildService();
    stopRepo.find.mockResolvedValue([]); // no stop holds these orders
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([]); // no handoff record for this order
    const delayedOrder = {
      status: 'DELAYED',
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
    const { service, manifestRepo, addonOfferRepo, stopRepo, orderRepo } = buildService();
    stopRepo.find.mockResolvedValue([]); // no stop holds these orders
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([]);
    const delayedOrder = {
      status: 'DELAYED',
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
    const { service, manifestRepo, addonOfferRepo, stopRepo, orderRepo } = buildService();
    stopRepo.find.mockResolvedValue([]); // no stop holds these orders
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
      status: 'DELAYED',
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
    const { service, manifestRepo, addonOfferRepo, stopRepo, orderRepo } = buildService();
    stopRepo.find.mockResolvedValue([]); // no stop holds these orders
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
    const { service, manifestRepo, addonOfferRepo, stopRepo, orderRepo } = buildService();
    stopRepo.find.mockResolvedValue([]); // no stop holds these orders
    manifestRepo.find.mockResolvedValue([]);
    addonOfferRepo.find.mockResolvedValue([]);
    orderRepo.find.mockResolvedValue([]);
    mockOrderService(returningOrder());

    expect(await (service as any).gatherCandidateOrders({})).toEqual([]);
  });

  it('does not send a not-yet-returning unit of a RETURNING order to the customer', async () => {
    const { service, manifestRepo, addonOfferRepo, stopRepo, orderRepo } = buildService();
    stopRepo.find.mockResolvedValue([]); // no stop holds these orders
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
    'does not let %s overwrite a concurrent cancellation or a pending manual handoff',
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

      expect(andWhere).toHaveBeenCalledWith(
        "dispatch_status NOT IN ('CANCELED', 'AWAITING_HANDOFF')",
      );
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

  describe('Fleet driver status when a whole manifest is cancelled', () => {
    const originalFetch = global.fetch;
    afterEach(() => {
      global.fetch = originalFetch;
      jest.restoreAllMocks();
    });

    const cancelOnlyOrderOf = async (manifestStatus: string, fleetDriver: any) => {
      const { service, stopRepo, manifestRepo } = buildService();
      const manifest: any = {
        id: 'manifest-c', manifestCode: 'MNF-C', status: manifestStatus, totalOrders: 1,
        driverId: 'driver-1', vehicleId: 'vehicle-1',
        stops: [
          { id: 'p', manifestId: 'manifest-c', orderId: 'order-c', shipmentUnitIds: ['u'], stopType: 'PICKUP', status: 'PENDING', sequenceOrder: 1 },
          { id: 'd', manifestId: 'manifest-c', orderId: 'order-c', shipmentUnitIds: ['u'], stopType: 'DELIVERY', status: 'PENDING', sequenceOrder: 2 },
        ],
      };
      stopRepo.find.mockResolvedValue([{ manifestId: manifest.id }]);
      manifestRepo.find.mockResolvedValue([manifest]);
      manifestRepo.findOne.mockResolvedValue(null);
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => fleetDriver })) as any;
      const sync = jest.spyOn(service as any, 'synchronizeFleetDriverStatus').mockResolvedValue(undefined);

      await service.applyOrderCancellation({
        orderId: 'order-c', cancelShipmentUnitIds: ['u'], returnShipmentUnitIds: [],
        cancelWholeOrder: true, returnWholeOrder: false,
      });
      expect(manifest.status).toBe('CANCELED');
      return sync;
    };

    it('keeps an OFFLINE driver OFFLINE when their offered manifest is cancelled (D1)', async () => {
      const sync = await cancelOnlyOrderOf('OFFERED', { id: 'driver-1', status: 'OFFLINE', currentVehicleId: 'vehicle-1' });
      expect(sync).not.toHaveBeenCalled();
    });

    it('leaves an AVAILABLE driver untouched (an offer never made them BUSY)', async () => {
      const sync = await cancelOnlyOrderOf('OFFERED', { id: 'driver-1', status: 'AVAILABLE', currentVehicleId: 'vehicle-1' });
      expect(sync).not.toHaveBeenCalled();
    });

    it('still frees a BUSY driver on the same vehicle', async () => {
      const sync = await cancelOnlyOrderOf('ASSIGNED', { id: 'driver-1', status: 'BUSY', currentVehicleId: 'vehicle-1' });
      expect(sync).toHaveBeenCalledWith('driver-1', 'AVAILABLE', 'reconciled terminal MNF-C');
    });

    // Chuyến ghép 2 đơn: đơn A đã giao xong, doanh nghiệp huỷ đơn B (chưa lấy).
    // Mọi điểm đều đã kết thúc nên chuyến COMPLETED ngay trong lúc huỷ.
    const cancelLastOrderAfterOtherDelivered = async (fleetDriver: any) => {
      const { service, stopRepo, manifestRepo } = buildService();
      const manifest: any = {
        id: 'manifest-m', manifestCode: 'MNF-M', status: 'IN_PROGRESS', totalOrders: 2,
        driverId: 'driver-1', vehicleId: 'vehicle-1',
        stops: [
          { id: 'pa', manifestId: 'manifest-m', orderId: 'order-a', shipmentUnitIds: ['ua'], stopType: 'PICKUP', status: 'COMPLETED', sequenceOrder: 1 },
          { id: 'da', manifestId: 'manifest-m', orderId: 'order-a', shipmentUnitIds: ['ua'], stopType: 'DELIVERY', status: 'COMPLETED', sequenceOrder: 2 },
          { id: 'pb', manifestId: 'manifest-m', orderId: 'order-b', shipmentUnitIds: ['ub'], stopType: 'PICKUP', status: 'PENDING', sequenceOrder: 3 },
          { id: 'db', manifestId: 'manifest-m', orderId: 'order-b', shipmentUnitIds: ['ub'], stopType: 'DELIVERY', status: 'PENDING', sequenceOrder: 4 },
        ],
      };
      stopRepo.find.mockResolvedValue([{ manifestId: manifest.id }]);
      manifestRepo.find.mockResolvedValue([manifest]);
      manifestRepo.findOne.mockResolvedValue(null);
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => fleetDriver })) as any;
      const sync = jest.spyOn(service as any, 'synchronizeFleetDriverStatus').mockResolvedValue(undefined);
      const publish = jest.spyOn(service as any, 'publishEvent').mockResolvedValue(undefined);

      await service.applyOrderCancellation({
        orderId: 'order-b', cancelShipmentUnitIds: ['ub'], returnShipmentUnitIds: [],
        cancelWholeOrder: true, returnWholeOrder: false,
      });
      expect(manifest.status).toBe('COMPLETED');
      return { sync, publish };
    };

    it('frees a BUSY driver and publishes manifest.completed when cancelling the last open order completes the manifest', async () => {
      const { sync, publish } = await cancelLastOrderAfterOtherDelivered({ id: 'driver-1', status: 'BUSY', currentVehicleId: 'vehicle-1' });
      expect(sync).toHaveBeenCalledWith('driver-1', 'AVAILABLE', 'reconciled terminal MNF-M');
      expect(publish).toHaveBeenCalledWith('manifest.completed', {
        manifestId: 'manifest-m', vehicleId: 'vehicle-1', driverId: 'driver-1',
      });
    });

    it('keeps an OFFLINE driver OFFLINE when cancellation completes the manifest', async () => {
      const { sync, publish } = await cancelLastOrderAfterOtherDelivered({ id: 'driver-1', status: 'OFFLINE', currentVehicleId: 'vehicle-1' });
      expect(sync).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledWith('manifest.completed', expect.objectContaining({ manifestId: 'manifest-m' }));
    });
  });
});

describe('DispatchService — one order never gets two open manifests (BUG-5)', () => {
  afterEach(() => jest.restoreAllMocks());

  const order = {
    status: 'CREATED',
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
      // Các đơn của lượt quét đi kèm để tra doanh nghiệp chủ đơn cho socket.
      [expect.objectContaining({ orderId: 'exp-1' })],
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
                lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8,
                longitude: 106.7,
                distanceKm: 1,
              },
              {
                driverId: 'drv-std',
                lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8,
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
                { driverId: 'drv-rich', lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8, longitude: 106.7, distanceKm: 2 },
                { driverId: 'drv-poor', lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8, longitude: 106.7, distanceKm: 1 },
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
                lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8,
                longitude: 106.7,
                distanceKm: 1,
              },
              {
                driverId: 'drv-rej',
                lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8,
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
              { driverId: 'drv-ok', lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8, longitude: 106.7, distanceKm: 1 },
              { driverId: 'drv-locked', lastSeenAt: new Date().toISOString(), ageSeconds: 0, latitude: 10.8, longitude: 106.7, distanceKm: 1 },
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
      if (String(url).includes('/locations/internal/drivers/')) return { ok: true, json: async () => ({ data: { driverId: 'drv-1', latitude: 10.8, longitude: 106.7, lastSeenAt: new Date().toISOString(), ageSeconds: 0, isStale: false } }) } as any;
      if (String(url).includes('/drivers/')) return { ok: true, json: async () => ({ id: 'drv-1', verifyStatus: 'APPROVED', status: 'AVAILABLE', currentVehicleId: 'veh-1' }) } as any;
      if (String(url).includes('/orders/')) {
        return {
          ok: true,
          json: async () => ({
            id: 'order-uuid',
            orderCode: 'ORD-EXP', status: 'CREATED',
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
    (ctx.stopRepo as any).query = jest.fn().mockResolvedValue([]);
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
      expect.objectContaining({ roles: ['SUPER_ADMIN'] }),
    );
    expect(stopRepo.find.mock.calls[0][0].where.manifestId).toBe('mnf-1');
    // MT 8.8: một câu UPDATE ... FROM unnest cho cả chuyến, chỉ stop còn mở và có ETA.
    expect(stopRepo.update).not.toHaveBeenCalled();
    expect(stopRepo.query).toHaveBeenCalledTimes(1);
    const [sql, params] = stopRepo.query.mock.calls[0];
    expect(sql).toContain('FROM unnest($1::uuid[], $2::timestamptz[])');
    expect(sql).toContain('s.planned_eta_at IS NULL');
    expect(params).toEqual([['s-new'], ['2026-09-23T03:00:00.000Z']]);
  });

  it('batches several open stops into the same single UPDATE, in stop order', async () => {
    const { service, stopRepo } = buildWithEta([
      { stopId: 'a', estimatedArrivalAt: '2026-09-23T03:00:00.000Z' },
      { stopId: 'b', estimatedArrivalAt: '2026-09-23T03:30:00.000Z' },
      { stopId: 'c', estimatedArrivalAt: '2026-09-23T04:00:00.000Z' },
    ]);
    stopRepo.find.mockResolvedValue([
      { id: 'a', status: 'PENDING' },
      { id: 'b', status: 'CANCELED' },
      { id: 'c', status: 'IN_PROGRESS' },
    ]);

    (service as any).recordPlannedEtas('mnf-1');
    await flush();

    expect(stopRepo.query).toHaveBeenCalledTimes(1);
    expect(stopRepo.query.mock.calls[0][1]).toEqual([
      ['a', 'c'],
      ['2026-09-23T03:00:00.000Z', '2026-09-23T04:00:00.000Z'],
    ]);
  });

  it('issues no UPDATE when no open stop has an ETA to pin', async () => {
    const { service, stopRepo } = buildWithEta([{ stopId: 'a', estimatedArrivalAt: null }]);
    stopRepo.find.mockResolvedValue([{ id: 'a', status: 'PENDING' }]);

    (service as any).recordPlannedEtas('mnf-1');
    await flush();

    expect(stopRepo.query).not.toHaveBeenCalled();
  });

  it('never fails the caller when the ETA cannot be computed', async () => {
    const { service, stopRepo, etaService } = buildWithEta([]);
    etaService.getManifestEtas.mockRejectedValue(new Error('OSRM down'));

    expect(() => (service as any).recordPlannedEtas('mnf-1')).not.toThrow();
    await flush();

    expect(stopRepo.update).not.toHaveBeenCalled();
    expect(stopRepo.query).not.toHaveBeenCalled();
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
    const manifest = { id: 'mnf-1', driverId: 'drv-1', status: 'IN_PROGRESS', version: 1 };
    built.manifestRepo.findOne.mockResolvedValue(manifest);
    const store = offlineEscrowStore([manifest], [offer]);
    store.control.failTransaction = 2; // claim succeeds; local acceptance fails after Payment.
    (built.manifestRepo as any).manager = store.manager;
    jest.spyOn(built.service as any, 'assertAcceptancePrerequisites').mockResolvedValue(undefined);
    jest.spyOn(built.service as any, 'assertOrderStopsEligible').mockResolvedValue(undefined);
    jest.spyOn(built.service as any, 'assertAddonOrdersEligible').mockResolvedValue(undefined);
    return { ...built, store };
  };

  const paymentReplying = (status: number) => jest.fn(async (_url: string, options: any) => {
    const body = JSON.parse(options.body);
    return { ok: status < 400, status, json: async () => ({ operationId: body.operationId,
      reservations: body.holds.map((h: any, index: number) => ({ holdKey: h.holdKey, reservationId: index + 1, ownerOperationId: body.operationId })),
    }) };
  }) as any;
  const callsTo = (path: string) =>
    (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).includes(path));

  it('refuses the add-on when payment-service cannot hold the new pickups', async () => {
    const { service, store } = setup(addonOffer());
    store.control.failTransaction = 0;
    global.fetch = paymentReplying(409);

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toThrow(
      /Escrow hold failed/,
    );
    expect(store.rows(EscrowAcceptanceOperation)[0].state).toBe('COMPENSATING');
  });

  it('holds only the newly added orders, keyed by manifest + order, and releases them when acceptance fails', async () => {
    const { service, store } = setup(addonOffer());
    global.fetch = paymentReplying(200);

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toThrow('transaction reached');
    expect(store.rows(EscrowAcceptanceOperation)[0].state).toBe('CANCELLED');

    const [holdCall] = callsTo('/driver-escrow/hold-batch');
    expect(JSON.parse(holdCall[1].body)).toEqual({
      driverId: 'drv-1', operationId: expect.any(String),
      holds: [{ orderId: 'order-new', orderCode: null, amount: 200_000, holdKey: 'ESCROW-HOLD:mnf-1:order-new' }],
    });
    const [releaseCall] = callsTo('/driver-escrow/release-holds');
    expect(JSON.parse(releaseCall[1].body)).toEqual({
      driverId: 'drv-1', operationId: JSON.parse(holdCall[1].body).operationId,
      holds: [{ orderId: 'order-new', orderCode: null, amount: 200_000, holdKey: 'ESCROW-HOLD:mnf-1:order-new', reservationId: 1 }],
    });
  });

  it('fails closed when payment-service is unreachable', async () => {
    const { service, store } = setup(addonOffer());
    store.control.failTransaction = 0;
    global.fetch = jest.fn(async () => { throw new Error('ECONNREFUSED'); }) as any;

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toThrow(
      'Không xử lý được ký quỹ tiền hàng lúc này, vui lòng thử lại.',
    );
    expect(store.rows(EscrowAcceptanceOperation)[0].state).toBe('COMPENSATING');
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

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toThrow('transaction reached');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('rejects another driver before claim or Payment', async () => {
    const { service, store } = setup(
      addonOffer({ driverId: 'someone-else' }),
    );
    global.fetch = jest.fn() as any;

    await expect(service.acceptAddonOffer('offer-1', 'drv-1')).rejects.toThrow('belongs to another driver');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(store.rows(EscrowAcceptanceOperation)).toHaveLength(0);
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
    const snapshot = offered();
    const store = offlineEscrowStore([snapshot], [], snapshot.stops.map(stop => ({ ...stop, manifestId: snapshot.id })));
    store.control.affected = affected;
    (built.manifestRepo as any).manager = store.manager;
    jest.spyOn(built.service as any, 'assertAcceptancePrerequisites').mockResolvedValue(undefined);
    jest.spyOn(built.service as any, 'assertOrderStopsEligible').mockResolvedValue(undefined);
    return { ...built, store };
  };

  it('holds every order with a declared value before the offer is taken, and refuses when it cannot', async () => {
    const { service, store } = setup(1);
    global.fetch = jest.fn(async () => ({ ok: false, status: 409 })) as any;

    await expect(service.acceptManifest('mnf-1')).rejects.toThrow(/Escrow hold failed/);

    expect(store.rows(Manifest)[0].status).toBe('OFFERED');
    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body).toEqual({
      driverId: 'drv-1', operationId: expect.any(String),
      holds: [{ orderId: 'order-a', orderCode: 'ORD-A', amount: 400_000, holdKey: 'ESCROW-HOLD:mnf-1:order-a' }],
    });
  });

  it('compensates its own receipt when final acceptance CAS loses', async () => {
    const { service } = setup(0);
    global.fetch = jest.fn(async (_url: string, options: any) => {
      const body = JSON.parse(options.body);
      return { ok: true, status: 200, json: async () => ({ operationId: body.operationId, reservations: body.holds.map((h: any) => ({ holdKey: h.holdKey, reservationId: 1, ownerOperationId: body.operationId })) }) };
    }) as any;

    await expect(service.acceptManifest('mnf-1')).rejects.toThrow('Manifest offer is no longer available');

    const urls = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
    expect(urls[0]).toContain('/driver-escrow/hold-batch');
    expect(urls[1]).toContain('/driver-escrow/release-holds');
  });
});

describe('C3 acceptance service integration with offline repositories', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

  function setup(kind: 'INITIAL' | 'ADDON', addonPatch: any = {}) {
    const built = buildService();
    const initialStops = [{ id: 'old-stop', manifestId: 'manifest', orderId: 'old', orderCode: 'OLD',
      stopType: 'PICKUP', declaredValue: 200, status: kind === 'INITIAL' ? 'PENDING' : 'COMPLETED', sequenceOrder: 1 }];
    const manifest = { id: 'manifest', manifestCode: 'MF', driverId: 'driver', vehicleId: 'vehicle',
      status: kind === 'INITIAL' ? 'OFFERED' : 'IN_PROGRESS', version: 1,
      offerExpiresAt: new Date(Date.now() + 60_000), stops: initialStops };
    const offer = { id: 'offer', manifestId: 'manifest', driverId: 'driver', status: 'PENDING',
      expiresAt: new Date(Date.now() + 60_000), baseManifestVersion: 1, newOrderIds: ['new'],
      proposedStops: [
        { orderId: 'new', type: 'PICKUP', sequence: 2, declaredValue: 300, lat: 1, lng: 1 },
        { orderId: 'new', type: 'DELIVERY', sequence: 3, lat: 1, lng: 1 },
      ], proposedMetrics: { totalWeightKg: 1, totalVolumeCbm: 1, totalDistanceKm: 1, estimatedMinutes: 1 } };
    Object.assign(offer, addonPatch);
    const store = offlineEscrowStore([manifest], [offer], initialStops);
    (built.manifestRepo as any).manager = store.manager;
    built.manifestRepo.findOne.mockImplementation(store.repo(Manifest).findOne);
    built.manifestRepo.findOneOrFail = jest.fn(store.repo(Manifest).findOneOrFail);
    built.addonOfferRepo.findOne.mockImplementation(store.repo(ManifestAddonOffer).findOne);
    const prerequisites = jest.spyOn(built.service as any, 'assertAcceptancePrerequisites').mockResolvedValue(undefined);
    jest.spyOn(built.service as any, 'assertOrderStopsEligible').mockResolvedValue(undefined);
    jest.spyOn(built.service as any, 'assertAddonOrdersEligible').mockResolvedValue(undefined);
    jest.spyOn(built.service as any, 'synchronizeFleetDriverStatus').mockResolvedValue(undefined);
    const assignmentEvents = () => store.rows('assignment_event_outbox');
    jest.spyOn(built.service as any, 'startPickupStops').mockImplementation(async (value: any) => value);
    jest.spyOn(built.service as any, 'recordPlannedEtas').mockImplementation(() => undefined);
    jest.spyOn(built.service as any, 'redispatchAddonOrders').mockImplementation(() => undefined);
    let notify!: () => void; let resume!: () => void;
    const started = new Promise<void>(resolve => { notify = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const requests: any[] = [];
    global.fetch = jest.fn(async (url: any, options: any) => {
      expect(store.control.inTransaction).toBe(false);
      const payload = JSON.parse(options.body); requests.push({ url: String(url), payload });
      if (String(url).endsWith('hold-batch')) { notify(); await gate; }
      return { ok: true, status: 200, json: async () => ({ operationId: payload.operationId,
        reservations: payload.holds.map((h: any, i: number) => ({ holdKey: h.holdKey, reservationId: i + 1, ownerOperationId: payload.operationId })),
      }) } as Response;
    }) as any;
    const accept = () => kind === 'INITIAL' ? built.service.acceptManifest('manifest') : built.service.acceptAddonOffer('offer', 'driver');
    return { ...built, store, prerequisites, assignmentEvents, started, resume, requests, accept };
  }

  it.each(['INITIAL', 'ADDON'] as const)('%s uses durable ownership and replays without another hold or event', async kind => {
    const f = setup(kind); const winner = f.accept(); await f.started;
    await expect(f.accept()).rejects.toThrow('still pending');
    f.resume(); await winner;
    expect(f.store.rows(EscrowAcceptanceOperation)[0].state).toBe('COMPLETED');
    expect(f.store.rows(kind === 'INITIAL' ? Manifest : ManifestAddonOffer)[0].status).toBe(kind === 'INITIAL' ? 'ASSIGNED' : 'ACCEPTED');
    await f.accept();
    expect(f.requests).toHaveLength(1); expect(f.assignmentEvents()).toHaveLength(2);
    const hold = f.requests[0].payload;
    expect(hold.operationId).toBe(f.store.rows(EscrowAcceptanceOperation)[0].id);
    expect(hold.holds).toHaveLength(1);
    expect(hold.holds[0].orderId).toBe(kind === 'INITIAL' ? 'old' : 'new');
  });

  it.each(['INITIAL', 'ADDON'] as const)('%s lost acceptance commit response retains outbox without escrow compensation', async kind => {
    const f = setup(kind); f.store.control.loseCommitResponse = 2;
    const attempt = f.accept(); await f.started; f.resume(); await attempt;
    const eventIds = f.assignmentEvents().map((event: any) => event.id);
    expect(eventIds).toHaveLength(2);
    expect(f.store.rows(EscrowAcceptanceOperation)[0].state).toBe('COMPLETED');
    await f.accept();
    expect(f.requests).toHaveLength(1);
    expect(f.assignmentEvents().map((event: any) => event.id)).toEqual(eventIds);
  });

  it.each(['INITIAL', 'ADDON'] as const)('%s outbox insert failure rolls back acceptance and compensates owned escrow', async kind => {
    const f = setup(kind);
    const originalQuery = f.store.manager.query.bind(f.store.manager);
    let inserts = 0;
    f.store.manager.query = jest.fn(async (...args: any[]) => {
      if (++inserts === 2) throw new Error('outbox insert failed');
      return originalQuery(args[0], args[1]);
    });
    const attempt = f.accept(); const failed = expect(attempt).rejects.toThrow('outbox insert failed');
    await f.started; f.resume(); await failed;
    expect(f.assignmentEvents()).toHaveLength(0);
    expect(f.store.rows(kind === 'INITIAL' ? Manifest : ManifestAddonOffer)[0].status).toBe(kind === 'INITIAL' ? 'OFFERED' : 'PENDING');
    expect(f.store.rows(EscrowAcceptanceOperation)[0].state).toBe('CANCELLED');
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1].payload.operationId).toBe(f.requests[0].payload.operationId);
  });

  const pickup = (parent: string, units: string[], value: any, extra: any = {}) => ({
    orderId: parent, shipmentUnitIds: units, type: 'PICKUP', sequence: 2, declaredValue: value, lat: 1, lng: 1, ...extra,
  });
  const mappingPatch = (ids: string[], pickups: any[]) => ({
    newOrderIds: ids,
    newOrderSnapshots: pickups.filter(stop => !stop.stopId).flatMap(stop => (stop.shipmentUnitIds.length
      ? stop.shipmentUnitIds.map((unit: string) => ({ orderId: unit, shipmentUnitId: unit, parentOrderId: stop.orderId }))
      : [{ orderId: stop.orderId }])),
    proposedStops: [...pickups, { orderId: 'old', type: 'DELIVERY', sequence: 99, lat: 1, lng: 1, declaredValue: 99999 }],
  });

  it.each([
    ['single unit', ['u1'], [pickup('parent', ['u1'], 120)], [['parent', 120]]],
    ['merged units same parent', ['u1', 'u2'], [pickup('parent', ['u1', 'u2'], 350)], [['parent', 350]]],
    ['separate pickups same parent', ['u1', 'u2'], [pickup('parent', ['u1'], 120), pickup('parent', ['u2'], '230')], [['parent', 350]]],
    ['multiple parents', ['u1', 'u2'], [pickup('p1', ['u1'], 120), pickup('p2', ['u2'], 230)], [['p1', 120], ['p2', 230]]],
    ['mixed parent/unit IDs', ['p1', 'u2'], [pickup('p1', [], 120), pickup('p2', ['u2'], 230)], [['p1', 120], ['p2', 230]]],
  ])('addon mapping: %s, then completed retry without double hold', async (_name, ids, pickups, expected) => {
    const f = setup('ADDON', mappingPatch(ids as string[], pickups as any[]));
    const accepted = f.accept(); await f.started; f.resume(); await accepted;
    const request = f.requests[0].payload;
    expect(request.holds.map((hold: any) => [hold.orderId, hold.amount])).toEqual(expected);
    for (const hold of request.holds) expect(hold.holdKey).toBe(`ESCROW-HOLD:manifest:${hold.orderId}`);
    expect(request.operationId).toBe(f.store.rows(EscrowAcceptanceOperation)[0].id);
    const assignmentEvents = f.assignmentEvents().filter((event: any) => event.routingKey === 'driver.assigned');
    expect(assignmentEvents.map((event: any) => event.payload.orderId)).toEqual((expected as any[]).map(([parent]) => parent));
    for (const event of assignmentEvents) {
      const units = (pickups as any[]).filter(stop => stop.orderId === event.payload.orderId).flatMap(stop => stop.shipmentUnitIds);
      expect(event.payload.shipmentUnitIds).toEqual([...new Set(units)]);
      expect(event.payload.orderId).not.toBe('old');
    }
    const eventIds = f.assignmentEvents().map((event: any) => event.id);
    await f.accept(); expect(f.requests).toHaveLength(1);
    expect(f.assignmentEvents().map((event: any) => event.id)).toEqual(eventIds);
    expect(f.store.rows(ManifestAddonOffer)[0].status).toBe('ACCEPTED');
  });

  it('C4 selector excludes old pickup on same parent even when new snapshots reference that parent', () => {
    const { service } = buildService();
    const offer = mappingPatch(['u1'], [pickup('parent', ['u1'], 120), pickup('parent', ['old-unit'], 900, { stopId: 'old-stop' })]);
    const selected = (service as any).addonPickupStops(offer);
    expect((service as any).escrowHoldsFor('manifest', selected)).toEqual([
      { orderId: 'parent', orderCode: null, amount: 120, holdKey: 'ESCROW-HOLD:manifest:parent' },
    ]);
  });

  it('mapped units compensate the same grouped parent receipt on addon version conflict', async () => {
    const f = setup('ADDON', mappingPatch(['u1', 'u2'], [pickup('parent', ['u1'], 120), pickup('parent', ['u2'], 230)]));
    const accepted = f.accept(); const rejected = expect(accepted).rejects.toThrow(); await f.started;
    await f.store.repo(Manifest).save(f.store.rows(Manifest)[0]); f.resume(); await rejected;
    expect(f.requests).toHaveLength(2);
    expect(f.requests[0].payload.holds).toEqual([{ orderId: 'parent', orderCode: null, amount: 350, holdKey: 'ESCROW-HOLD:manifest:parent' }]);
    expect(f.requests[1].payload.operationId).toBe(f.requests[0].payload.operationId);
    expect(f.requests[1].payload.holds).toEqual([expect.objectContaining({ holdKey: 'ESCROW-HOLD:manifest:parent', reservationId: 1 })]);
    expect(f.store.rows(EscrowAcceptanceOperation)[0].state).toBe('CANCELLED');
    expect(f.store.rows(ManifestAddonOffer)[0].status).toBe('SUPERSEDED');
  });

  it('zero/null declared value produces no monetary hold and remains idempotent', async () => {
    const f = setup('ADDON', mappingPatch(['u1', 'u2'], [pickup('parent', ['u1'], 0), pickup('parent', ['u2'], null)]));
    await f.accept(); await f.accept(); expect(f.requests).toEqual([]);
    expect(f.store.rows(EscrowAcceptanceOperation)[0].holds).toEqual([]);
    expect(f.store.rows(ManifestAddonOffer)[0].status).toBe('ACCEPTED');
  });

  it('addon version conflict commits SUPERSEDED and compensates only its new-order reservation', async () => {
    const f = setup('ADDON'); const attempt = f.accept();
    const failure = expect(attempt).rejects.toThrow('Lộ trình đã thay đổi');
    await f.started;
    const manifest = f.store.rows(Manifest)[0];
    await f.store.repo(Manifest).save(manifest); // competing route transition advances version
    f.resume(); await failure;
    expect(f.store.rows(ManifestAddonOffer)[0].status).toBe('SUPERSEDED');
    expect(f.store.rows(EscrowAcceptanceOperation)[0].state).toBe('CANCELLED');
    expect(f.store.rows(ManifestStop)).toHaveLength(1); expect(f.assignmentEvents()).toHaveLength(0);
    expect(f.requests[1].payload).toMatchObject({ operationId: f.requests[0].payload.operationId,
      holds: [{ orderId: 'new', holdKey: 'ESCROW-HOLD:manifest:new', reservationId: 1 }] });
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


describe('C1/C2/C4 trusted dispatch eligibility (offline)', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

  function eligibilitySetup(addon = false) {
    const built = buildService();
    const driver = { id: 'driver', verifyStatus: 'APPROVED', accountLocked: false,
      status: addon ? 'BUSY' : 'AVAILABLE', currentVehicleId: 'vehicle' };
    const vehicle = { id: 'vehicle', currentDriverId: 'driver', status: 'ACTIVE',
      maxWeight: 1000, boxLength: 200, boxWidth: 200, boxHeight: 200 };
    const location: any = { driverId: 'driver', latitude: 10.8, longitude: 106.7,
      lastSeenAt: new Date().toISOString(), ageSeconds: 0, isStale: false };
    const order: any = { id: 'order', status: 'CREATED', orderCode: 'ORDER', shippingFee: 100,
      contact: { senderAddress: 'A', receiverAddress: 'B', senderLat: 10.8, senderLng: 106.7,
        receiverLat: 10.7, receiverLng: 106.6 }, items: [ITEM()], shipmentUnits: [UNIT()] };
    const stops = [{ id: 'pickup', manifestId: 'manifest', orderId: 'order', stopType: 'PICKUP',
      shipmentUnitIds: ['unit-1'], status: 'PENDING', sequenceOrder: 1, declaredValue: 100,
      lat: 10.8, lng: 106.7 }];
    const manifest: any = { id: 'manifest', manifestCode: 'MF', driverId: 'driver', vehicleId: 'vehicle',
      status: addon ? 'IN_PROGRESS' : 'OFFERED', serviceType: 'STANDARD', version: 1,
      offerExpiresAt: new Date(Date.now() + 60_000), stops: addon ? [] : stops };
    const offer: any = { id: 'offer', manifestId: 'manifest', driverId: 'driver', vehicleId: 'vehicle',
      status: 'PENDING', baseManifestVersion: 1, expiresAt: new Date(Date.now() + 60_000),
      newOrderIds: ['order'], newOrderSnapshots: [{ orderId: 'unit-1', parentOrderId: 'order', shipmentUnitId: 'unit-1' }],
      proposedStops: [{ orderId: 'order', shipmentUnitIds: ['unit-1'], type: 'PICKUP', sequence: 1,
        lat: 10.8, lng: 106.7, declaredValue: 100 },
        { orderId: 'order', shipmentUnitIds: ['unit-1'], type: 'DELIVERY', sequence: 2, lat: 10.7, lng: 106.6 }],
      proposedMetrics: { totalOrders: 1, totalWeightKg: 10, totalVolumeCbm: 0.008,
        totalDistanceKm: 1, estimatedMinutes: 1, additionalMinutes: 1, additionalDistanceKm: 1 } };
    built.manifestRepo.find.mockResolvedValue(addon ? [manifest] : []);
    built.manifestRepo.findOne.mockResolvedValue(null);
    built.orderRepo.findOne.mockResolvedValue(null);
    built.addonOfferRepo.find.mockResolvedValue([]);
    built.addonOfferRepo.findOne.mockResolvedValue(null);
    const requests: string[] = [];
    global.fetch = jest.fn(async (url: any, options?: any) => {
      const path = String(url); requests.push(path);
      let data: any;
      if (path.includes('/locations/')) data = { data: location };
      else if (path.includes('/drivers/')) data = driver;
      else if (path.includes('/vehicles/')) data = vehicle;
      else if (path.includes('/orders/')) data = { data: order };
      else if (path.includes('/driver-escrow/')) {
        const body = JSON.parse(options.body);
        data = { operationId: body.operationId, reservations: body.holds.map((hold: any) => ({
          holdKey: hold.holdKey, reservationId: 1, ownerOperationId: body.operationId })) };
      } else throw new Error(`Unexpected offline request ${path}`);
      return { ok: true, json: async () => data } as Response;
    }) as any;
    for (const method of ['synchronizeFleetDriverStatus', 'announceManifestOffer',
      'announceAddonOffer', 'recordPlannedEtas', 'redispatchAddonOrders'])
      jest.spyOn(built.service as any, method).mockImplementation(async () => undefined);
    jest.spyOn(built.service as any, 'startPickupStops').mockImplementation(async (value: any) => value);
    const store = offlineEscrowStore([manifest], addon ? [offer] : [], addon ? [] : stops);
    (built.manifestRepo as any).manager = store.manager;
    const acceptance = () => {
      built.manifestRepo.findOne.mockImplementation(store.repo(Manifest).findOne);
      built.manifestRepo.findOneOrFail = jest.fn(store.repo(Manifest).findOneOrFail);
      built.addonOfferRepo.findOne.mockImplementation(store.repo(ManifestAddonOffer).findOne);
      return addon ? built.service.acceptAddonOffer('offer', 'driver') : built.service.acceptManifest('manifest');
    };
    return { ...built, driver, vehicle, location, order, manifest, offer, requests, store, acceptance };
  }

  it.each([
    ['KYC', { verifyStatus: 'PENDING' }], ['locked', { accountLocked: true }],
    ['offline', { status: 'OFFLINE' }], ['busy initial', { status: 'BUSY' }],
    ['wrong pairing', { currentVehicleId: 'another' }], ['missing identity', { id: 'ghost' }],
  ])('manual initial rejects %s before OFFERED', async (_name, patch) => {
    const f = eligibilitySetup(); Object.assign(f.driver, patch);
    await expect(f.service.manualAssignOrder('order', 'vehicle')).rejects.toBeInstanceOf(ConflictException);
    expect(f.manifestRepo.save).not.toHaveBeenCalled();
  });

  it.each(['INACTIVE', 'MAINTENANCE'])('manual rejects vehicle %s', async status => {
    const f = eligibilitySetup(); f.vehicle.status = status;
    await expect(f.service.manualAssignOrder('order', 'vehicle')).rejects.toBeInstanceOf(ConflictException);
    expect(f.manifestRepo.save).not.toHaveBeenCalled();
  });

  it('manual rejects explicit driver mismatched to vehicle', async () => {
    const f = eligibilitySetup();
    await expect(f.service.manualAssignOrder('order', 'vehicle', 'other')).rejects.toBeInstanceOf(ConflictException);
    expect(f.manifestRepo.save).not.toHaveBeenCalled();
  });

  it('manual retains capacity enforcement after driver validation', async () => {
    const f = eligibilitySetup(); f.vehicle.maxWeight = 1;
    await expect(f.service.manualAssignOrder('order', 'vehicle')).rejects.toBeInstanceOf(BadRequestException);
    expect(f.manifestRepo.save).not.toHaveBeenCalled();
  });

  it('manual rejects a conflicting live driver or vehicle manifest', async () => {
    const f = eligibilitySetup(); f.manifestRepo.find.mockResolvedValue([{ ...f.manifest, id: 'other' }]);
    await expect(f.service.manualAssignOrder('order', 'vehicle')).rejects.toBeInstanceOf(ConflictException);
    expect(f.manifestRepo.save).not.toHaveBeenCalled();
  });

  it('manual initial rejects stale GPS before creating an offer', async () => {
    const f = eligibilitySetup(); f.location.isStale = true;
    await expect(f.service.manualAssignOrder('order', 'vehicle')).rejects.toBeInstanceOf(ConflictException);
    expect(f.manifestRepo.save).not.toHaveBeenCalled();
  });

  it.each(['order cancellation', 'account lock'])('manual revalidates %s after packing', async change => {
    const f = eligibilitySetup(); f.order.shipmentUnits.push(UNIT({ id: 'unit-2' }));
    jest.spyOn(f.service as any, 'findUnpackableParcels').mockImplementation(async () => {
      if (change === 'order cancellation') f.order.status = 'CANCELED'; else f.driver.accountLocked = true;
      return [];
    });
    await expect(f.service.manualAssignOrder('order', 'vehicle')).rejects.toBeInstanceOf(ConflictException);
    expect(f.manifestRepo.save).not.toHaveBeenCalled();
  });

  it('manual whole order offers only remaining CREATED units of a partial parent', async () => {
    const f = eligibilitySetup(); f.order.status = 'PARTIALLY_DELIVERED';
    f.order.shipmentUnits.push(UNIT({ id: 'done', status: 'DELIVERED' }));
    const result = await f.service.manualAssignOrder('order', 'vehicle');
    expect(result.status).toBe('OFFERED');
    const savedStops = result.stops;
    expect(savedStops.every((stop: any) => stop.shipmentUnitIds.join() === 'unit-1')).toBe(true);
    expect(result.totalWeight).toBe(10);
  });

  it.each(['CANCELED', 'CANCELLED', 'DELIVERED', 'RETURNED', 'ASSIGNED', 'IN_TRANSIT', 'PAYMENT_PENDING'])
    ('manual full and subset reject parent %s', async status => {
      const f = eligibilitySetup(); f.order.status = status;
      for (const units of [undefined, ['unit-1']])
        await expect(f.service.manualAssignOrder('order', 'vehicle', undefined, units)).rejects.toBeInstanceOf(ConflictException);
      expect(f.manifestRepo.save).not.toHaveBeenCalled();
    });

  it.each(['INITIAL', 'ADDON'] as const)('%s acceptance succeeds with real eligibility checks', async kind => {
    const f = eligibilitySetup(kind === 'ADDON'); await f.acceptance();
    expect(f.store.rows(Manifest)[0].status).toBe(kind === 'INITIAL' ? 'ASSIGNED' : 'IN_PROGRESS');
    if (kind === 'ADDON') expect(f.store.rows(ManifestAddonOffer)[0].status).toBe('ACCEPTED');
    expect(f.requests.filter(path => path.includes('/orders/order'))).toHaveLength(2);
    expect(f.requests.filter(path => path.includes('hold-batch'))).toHaveLength(1);
  });

  describe.each(['INITIAL', 'ADDON'] as const)('%s acceptance', kind => {
    it.each([
      ['stale flag', { isStale: true }], ['expired heartbeat', { lastSeenAt: new Date(Date.now() - 61_000).toISOString() }],
      ['missing timestamp', { lastSeenAt: undefined }], ['invalid timestamp', { lastSeenAt: 'invalid' }],
      ['contradicting age', { ageSeconds: 61 }], ['wrong driver GPS', { driverId: 'other' }],
    ])('rejects %s before any hold', async (_name, patch) => {
      const f = eligibilitySetup(kind === 'ADDON'); Object.assign(f.location, patch);
      await expect(f.acceptance()).rejects.toBeInstanceOf(ConflictException);
      expect(f.requests.some(path => path.includes('hold-batch'))).toBe(false);
      expect(f.store.rows(Manifest)[0].status).toBe(kind === 'INITIAL' ? 'OFFERED' : 'IN_PROGRESS');
    });

    it('rejects newly locked account', async () => {
      const f = eligibilitySetup(kind === 'ADDON'); f.driver.accountLocked = true;
      await expect(f.acceptance()).rejects.toBeInstanceOf(ConflictException);
      expect(f.requests.some(path => path.includes('hold-batch'))).toBe(false);
    });

    it('rejects terminal order without claiming escrow', async () => {
      const f = eligibilitySetup(kind === 'ADDON'); f.order.status = 'DELIVERED';
      await expect(f.acceptance()).rejects.toBeInstanceOf(ConflictException);
      expect(f.requests.some(path => path.includes('hold-batch'))).toBe(false);
    });

    it('compensates owned receipt if order turns terminal during hold', async () => {
      const f = eligibilitySetup(kind === 'ADDON'); const fetcher = global.fetch;
      global.fetch = jest.fn(async (url: any, options: any) => {
        const response = await fetcher(url, options);
        if (String(url).includes('hold-batch')) f.order.status = 'CANCELED';
        return response;
      }) as any;
      await expect(f.acceptance()).rejects.toBeInstanceOf(ConflictException);
      expect(f.requests.filter(path => path.includes('release-holds'))).toHaveLength(1);
      expect(f.store.rows(Manifest)[0].status).toBe(kind === 'INITIAL' ? 'OFFERED' : 'IN_PROGRESS');
      expect(f.store.rows(EscrowAcceptanceOperation)[0].state).toBe('CANCELLED');
    });
  });

  it.each(['INITIAL', 'ADDON'] as const)('%s compensates if Fleet locks the account while hold is in flight', async kind => {
    const f = eligibilitySetup(kind === 'ADDON'); const fetcher = global.fetch;
    global.fetch = jest.fn(async (url: any, options: any) => {
      const response = await fetcher(url, options);
      if (String(url).includes('hold-batch')) f.driver.accountLocked = true;
      return response;
    }) as any;
    await expect(f.acceptance()).rejects.toBeInstanceOf(ConflictException);
    expect(f.requests.filter(path => path.includes('release-holds'))).toHaveLength(1);
    expect(f.store.rows(Manifest)[0].status).toBe(kind === 'INITIAL' ? 'OFFERED' : 'IN_PROGRESS');
  });

  it.each(['ASSIGNED', 'DELIVERED', 'CANCELED', 'RETURNED'])('manual subset and acceptance reject unit %s', async status => {
    const f = eligibilitySetup(); f.order.shipmentUnits[0].status = status;
    await expect(f.service.manualAssignOrder('order', 'vehicle', undefined, ['unit-1'])).rejects.toBeInstanceOf(ConflictException);
    await expect(f.acceptance()).rejects.toBeInstanceOf(ConflictException);
    expect(f.requests.some(path => path.includes('hold-batch'))).toBe(false);
  });

  it('addon allows only its own active manifest, rejecting another vehicle reservation', async () => {
    const f = eligibilitySetup(true);
    f.manifestRepo.find.mockResolvedValue([f.manifest, { ...f.manifest, id: 'other', driverId: 'other-driver' }]);
    await expect(f.acceptance()).rejects.toBeInstanceOf(ConflictException);
    expect(f.requests.some(path => path.includes('hold-batch'))).toBe(false);
  });

  it.each([false, true])('automatic candidates reject stale nearest GPS (addon=%s)', async addon => {
    const f = eligibilitySetup(addon); const fetcher = global.fetch;
    global.fetch = jest.fn(async (url: any, options: any) => {
      const path = String(url);
      if (path.includes('/locations/nearest')) return { ok: true, json: async () => ({ data: [{ ...f.location, isStale: true, distanceKm: 1 }] }) } as Response;
      if (path.endsWith('/drivers')) return { ok: true, json: async () => [f.driver] } as Response;
      if (path.endsWith('/vehicles')) return { ok: true, json: async () => [f.vehicle] } as Response;
      return fetcher(url, options);
    }) as any;
    const candidates = await (f.service as any).gatherAvailableVehicles({}, 106.7, 10.8, 15, [], [], addon ? 'BUSY' : 'IDLE');
    expect(candidates).toEqual([]);
  });

  it('addon unit identity checks the parent and only new units, preserving existing BUSY work', async () => {
    const f = eligibilitySetup(true); f.order.status = 'PARTIALLY_ASSIGNED';
    f.order.shipmentUnits.push(UNIT({ id: 'existing', status: 'IN_TRANSIT' }));
    f.offer.newOrderIds = ['unit-1'];
    const pickups = (f.service as any).addonPickupStops(f.offer);
    await (f.service as any).assertAddonOrdersEligible(f.offer.newOrderIds, pickups);
    expect(f.requests.filter(path => path.includes('/orders/order'))).toHaveLength(1);
    expect(f.requests.some(path => path.includes('/orders/unit-1'))).toBe(false);
  });

  it('manual addon retains BUSY semantics and rejects stale GPS without merchant fallback', async () => {
    const f = eligibilitySetup(true); f.manifestRepo.findOne.mockResolvedValue(f.manifest);
    f.location.isStale = true;
    const insert = jest.spyOn(f.service as any, 'callAiRoutingInsert');
    await expect(f.service.manualAppendToManifest('manifest', 'order')).rejects.toBeInstanceOf(ConflictException);
    expect(insert).not.toHaveBeenCalled(); expect(f.addonOfferRepo.save).not.toHaveBeenCalled();
  });

  it('manual addon with a valid BUSY manifest retains routing insertion and creates PENDING offer', async () => {
    const f = eligibilitySetup(true); f.manifestRepo.findOne.mockResolvedValue(f.manifest);
    const insert = jest.spyOn(f.service as any, 'callAiRoutingInsert').mockResolvedValue({ plan: {}, acceptedOrderIds: ['unit-1'] });
    jest.spyOn(f.service as any, 'buildInsertionOffer').mockReturnValue(f.offer);
    const result = await f.service.manualAppendToManifest('manifest', 'order', ['unit-1']);
    expect(result.status).toBe('PENDING');
    expect(insert).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ driverId: 'driver' }), { maxAdditionalMin: null });
  });

  it('incident-aborted uncollected pickup remains eligible before Order DELAYED event arrives', async () => {
    const f = eligibilitySetup(); f.order.status = 'PICKING_UP'; f.order.shipmentUnits[0].status = 'ASSIGNED';
    const stop = { orderId: 'order', stopType: 'PICKUP', shipmentUnitIds: ['unit-1'], status: 'CANCELED', lat: 10.8, lng: 106.7 };
    f.manifestRepo.find.mockResolvedValue([{ id: 'aborted', status: 'ABORTED_INCIDENT', stops: [stop] }]);
    await expect((f.service as any).assertOrderStopsEligible([stop])).resolves.toBeUndefined();
    f.manifestRepo.find.mockResolvedValue([]);
    await expect((f.service as any).assertOrderStopsEligible([stop])).rejects.toBeInstanceOf(ConflictException);
  });

  it('loads incident-aborted manifests once for several orders in one call (MT 8.6)', async () => {
    const f = eligibilitySetup(); f.order.status = 'PICKING_UP'; f.order.shipmentUnits[0].status = 'ASSIGNED';
    global.fetch = jest.fn(async (url: any) => {
      const id = String(url).split('/orders/')[1];
      return { ok: true, json: async () => ({ data: { ...f.order, id, shipmentUnits: [{ ...f.order.shipmentUnits[0] }] } }) } as Response;
    }) as any;
    const stop = (orderId: string) => ({ orderId, stopType: 'PICKUP', shipmentUnitIds: ['unit-1'], status: 'CANCELED', lat: 10.8, lng: 106.7 });
    f.manifestRepo.find.mockResolvedValue([{ id: 'aborted', status: 'ABORTED_INCIDENT', stops: [stop('o1'), stop('o2'), stop('o3')] }]);
    await expect((f.service as any).assertOrderStopsEligible([stop('o1'), stop('o2'), stop('o3')])).resolves.toBeUndefined();
    expect(f.manifestRepo.find).toHaveBeenCalledTimes(1);
  });

  it('a persisted accident handoff retains nonterminal recovery eligibility but cannot bypass a terminal parent', async () => {
    const f = eligibilitySetup(); f.order.status = 'IN_TRANSIT'; f.order.shipmentUnits[0].status = 'IN_TRANSIT';
    f.orderRepo.findOne.mockResolvedValue({ handoffLat: 10.8, handoffLng: 106.7 });
    const pickups = [{ orderId: 'order', shipmentUnitIds: ['unit-1'], lat: 10.8, lng: 106.7 }];
    await expect((f.service as any).assertOrderStopsEligible(pickups)).resolves.toBeUndefined();
    await expect((f.service as any).assertOrderStopsEligible([{ ...pickups[0], lat: 11 }])).rejects.toBeInstanceOf(ConflictException);
    f.order.status = 'DELIVERED';
    await expect((f.service as any).assertOrderStopsEligible(pickups)).rejects.toBeInstanceOf(ConflictException);
  });
});


describe('C6 atomic manifest/stops persistence (offline transactional state)', () => {
  afterEach(() => jest.restoreAllMocks());
  function setup(kind: 'AUTO' | 'MANUAL', failure?: string) {
    const f = buildService();
    let committed: any[] = []; let staged: any[] = [];
    const state = { inTransaction: false, committed: false, rollback: false, writes: 0 };
    const save = (entity: any) => async (input: any) => {
      expect(state.inTransaction).toBe(true);
      const outputs: any[] = [];
      for (const value of Array.isArray(input) ? input : [input]) {
        state.writes++;
        if ((failure === 'manifest' && entity === Manifest)
          || (failure === 'stop' && state.writes === 3)) throw new Error('write failed');
        if (failure === 'constraint' && state.writes === 3) throw Object.assign(new Error('unique constraint'), { code: '23505' });
        const row = { ...value, id: value.id || `row-${state.writes}` };
        staged.push({ entity: entity.name, row: structuredClone(row) }); outputs.push(row);
      }
      return Array.isArray(input) ? outputs : outputs[0];
    };
    const repositories = new Map<any, any>([[Manifest, { save: save(Manifest) }],
      [ManifestStop, { create: (value: any) => value, save: save(ManifestStop) }]]);
    const transaction = jest.fn(async (work: any) => {
      staged = structuredClone(committed); state.inTransaction = true;
      try {
        const result = await work({ getRepository: (entity: any) => repositories.get(entity) });
        if (failure === 'commit') throw new Error('commit failed');
        committed = structuredClone(staged); state.committed = true; return result;
      } catch (error) { staged = []; state.rollback = true; throw error; }
      finally { state.inTransaction = false; }
    });
    (f.manifestRepo as any).manager = { transaction };
    // Global repositories must never receive writes from either operation.
    f.manifestRepo.save.mockImplementation(() => { throw new Error('global manifest write'); });
    f.stopRepo.save.mockImplementation(() => { throw new Error('global stop write'); });
    f.manifestRepo.find.mockResolvedValue([]); f.manifestRepo.findOne.mockResolvedValue(null);
    f.orderRepo.count.mockResolvedValue(0); f.addonOfferRepo.find.mockResolvedValue([]);
    jest.spyOn(f.service as any, 'assertAcceptancePrerequisites').mockImplementation(async () => { expect(state.inTransaction).toBe(false); });
    jest.spyOn(f.service as any, 'assertOrderStopsEligible').mockImplementation(async () => { expect(state.inTransaction).toBe(false); });
    jest.spyOn(f.service as any, 'findRecentlyDeclinedOffers').mockResolvedValue(new Map());
    const order = { id: 'order', orderId: 'order', status: 'CREATED', orderCode: 'ORD', items: [ITEM()],
      contact: { senderAddress: 'A', receiverAddress: 'B', senderLat: 10.8, senderLng: 106.7, receiverLat: 10.7, receiverLng: 106.6 } };
    const vehicle = { id: 'vehicle', currentDriverId: 'driver', status: 'ACTIVE', maxWeight: 100,
      boxLength: 200, boxWidth: 200, boxHeight: 200 };
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (url: any) => {
      expect(state.inTransaction).toBe(false);
      return { ok: true, json: async () => String(url).includes('/orders/') ? order : vehicle } as Response;
    }) as any;
    const snapshots = [{ orderId: 'order', sequence: 1, type: 'PICKUP', lat: 10.8, lng: 106.7 },
      { orderId: 'order', sequence: 2, type: 'DELIVERY', lat: 10.7, lng: 106.6 }];
    jest.spyOn(f.service as any, 'buildStopSnapshots').mockReturnValue(snapshots);
    const socket = f.gateway.emitManifestOffered.mockImplementation(() => {
      expect(state.inTransaction).toBe(false); expect(state.committed).toBe(true); expect(committed).toHaveLength(3);
    });
    const event = jest.spyOn(f.service as any, 'announceManifestOffer').mockImplementation(() => {
      expect(state.inTransaction).toBe(false); expect(state.committed).toBe(true);
    });
    const run = async () => {
      try {
        if (kind === 'MANUAL') return await f.service.manualAssignOrder('order', 'vehicle');
        const result = await (f.service as any).persistNewManifest({ driverId: 'driver', vehicleId: 'vehicle', orderIds: ['order'] },
          [order], [], {}, { attempt: 1, excludedDriverIds: [], excludedVehicleIds: [] });
        if (result) (f.service as any).notifyCommittedManifestOffer(result);
        return result;
      } finally { global.fetch = originalFetch; }
    };
    return { ...f, state, socket, event, run, transaction, rows: () => committed };
  }

  describe.each(['AUTO', 'MANUAL'] as const)('%s', kind => {
    it('commits manifest and all stops through the same transactional manager', async () => {
      const f = setup(kind); const result = await f.run();
      expect(result.stops).toHaveLength(2); expect(f.rows()).toHaveLength(3);
      expect(f.transaction).toHaveBeenCalledTimes(1);
      expect(f.manifestRepo.save).not.toHaveBeenCalled(); expect(f.stopRepo.save).not.toHaveBeenCalled();
      expect(f.socket).toHaveBeenCalledTimes(1); expect(f.event).toHaveBeenCalledTimes(1);
    });
    it.each(['manifest', 'stop', 'commit', 'constraint'])('rolls back %s failure without orphan/partial rows or side effects', async failure => {
      const f = setup(kind, failure);
      if (kind === 'AUTO' && failure === 'constraint') await expect(f.run()).resolves.toBeNull();
      else await expect(f.run()).rejects.toThrow();
      expect(f.state.rollback).toBe(true); expect(f.rows()).toEqual([]);
      if (failure === 'stop' || failure === 'constraint') expect(f.state.writes).toBe(3);
      expect(f.socket).not.toHaveBeenCalled(); expect(f.event).not.toHaveBeenCalled();
    });
    it('socket failure after commit preserves rows and still attempts offer publication', async () => {
      const f = setup(kind); f.socket.mockImplementation(() => { throw new Error('socket unavailable'); });
      const error = jest.spyOn((f.service as any).logger, 'error').mockImplementation(() => undefined);
      await expect(f.run()).resolves.toBeTruthy(); expect(f.rows()).toHaveLength(3);
      expect(f.state.rollback).toBe(false); expect(f.event).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('committed; post-commit socket failed'));
    });
    it('offer publication failure after commit never reports a DB rollback', async () => {
      const f = setup(kind); f.event.mockImplementation(() => { throw new Error('publisher unavailable'); });
      const error = jest.spyOn((f.service as any).logger, 'error').mockImplementation(() => undefined);
      await expect(f.run()).resolves.toBeTruthy(); expect(f.rows()).toHaveLength(3);
      expect(f.state.rollback).toBe(false);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('committed; post-commit offer event failed'));
    });
  });
});


describe('C5 fail-closed local VRP fallback', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });
  const order = (extra: any = {}) => ({ orderId: 'unit', parentOrderId: 'parent', shipmentUnitId: 'unit',
    weightKg: 10, volumeCbm: 0.008, lengthCm: 20, widthCm: 20, heightCm: 20,
    pickup: { lat: 10.8, lng: 106.7 }, delivery: { lat: 10.7, lng: 106.6 }, ...extra });
  const vehicle = { vehicleId: 'vehicle', driverId: 'driver', maxWeightKg: 100, maxVolumeCbm: 1,
    boxLengthM: 1, boxWidthM: 1, boxHeightM: 1, currentLocation: { lat: 10.8, lng: 106.7 } };

  it('returns authoritative successful VRP result and supplies an HTTP timeout', async () => {
    const { service } = buildService(); const result = { success: true, manifests: [], unassignedOrders: ['unit'] };
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => result })) as any;
    await expect((service as any).callAiRoutingVrp([order()], [vehicle])).resolves.toBe(result);
    expect((global.fetch as jest.Mock).mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it.each(['timeout', 'unavailable', 'malformed reply'])('VRP %s never invokes the unverified solver', async failure => {
    const { service } = buildService();
    global.fetch = jest.fn(async () => {
      if (failure === 'timeout') throw new Error('TimeoutError');
      return { ok: failure === 'malformed reply', status: 503, json: async () => { throw new Error('Invalid JSON'); } };
    }) as any;
    const solver = jest.spyOn(service as any, 'solveLocalVrpFallback');
    await expect((service as any).callAiRoutingVrp([order()], [vehicle])).rejects.toMatchObject({ status: 503 });
    expect(solver).not.toHaveBeenCalled();
  });

  it.each([
    ['oversize parcel', [order({ lengthCm: 200 })]],
    ['packing infeasible despite volume', [order(), order({ orderId: 'u2', lengthCm: 90, widthCm: 90, heightCm: 90 })]],
    ['missing dimensions', [order({ lengthCm: undefined, widthCm: undefined, heightCm: undefined })]],
    ['valid-looking time window', [order({ pickupTimeWindow: { startMin: 0, endMin: 60 }, deliveryTimeWindow: { startMin: 0, endMin: 120 } })]],
    ['impossible time window', [order({ pickupTimeWindow: { startMin: 120, endMin: 130 }, deliveryTimeWindow: { startMin: 0, endMin: 1 } })]],
    ['valid-looking physical data', [order()]],
  ])('auto planning rejects unverified fallback: %s without persistence or offer/attention side effects', async (_name, orders) => {
    const f = buildService();
    jest.spyOn(f.service as any, 'gatherCandidateOrders').mockResolvedValue(orders);
    jest.spyOn(f.service as any, 'findRecentlyDeclinedOffers').mockResolvedValue(new Map());
    jest.spyOn(f.service as any, 'parentOrdersOnLiveManifests').mockResolvedValue(new Set());
    jest.spyOn(f.service as any, 'groupExpressOrdersByParent').mockReturnValue([]);
    jest.spyOn(f.service as any, 'clusterOrdersByPickup').mockReturnValue([]);
    jest.spyOn(f.service as any, 'offerAddonInsertions').mockResolvedValue({ offers: [], acceptedOrderIds: new Set() });
    jest.spyOn(f.service as any, 'gatherAvailableVehicles').mockResolvedValue([vehicle]);
    const persist = jest.spyOn(f.service as any, 'persistNewManifest');
    const announce = jest.spyOn(f.service as any, 'announceManifestOffer');
    const attention = jest.spyOn(f.service as any, 'notifyManualInterventionRequired');
    global.fetch = jest.fn(async () => ({ ok: false, status: 503 })) as any;
    await expect(f.service.planAutoDispatch({ orders } as any)).rejects.toMatchObject({ status: 503 });
    expect(persist).not.toHaveBeenCalled(); expect(f.manifestRepo.save).not.toHaveBeenCalled();
    expect(f.stopRepo.save).not.toHaveBeenCalled(); expect(f.addonOfferRepo.save).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled(); expect(f.gateway.emitManifestOffered).not.toHaveBeenCalled();
    expect(attention).not.toHaveBeenCalled();
    expect((global.fetch as jest.Mock).mock.calls.every(([url]: any[]) => String(url).includes('optimize-vrp'))).toBe(true);
  });

  it('diagnostic local solver output is fenced at the persistence boundary', async () => {
    const f = buildService();
    const diagnostic = (f.service as any).solveLocalVrpFallback([order()], [vehicle]);
    expect(diagnostic.manifests).toHaveLength(1);
    await expect((f.service as any).persistNewManifest(diagnostic.manifests[0], [order()], [vehicle], {}, {})).rejects.toMatchObject({ status: 503 });
    expect((f.manifestRepo as any).manager.transaction).not.toHaveBeenCalled();
    expect(f.manifestRepo.save).not.toHaveBeenCalled(); expect(f.stopRepo.save).not.toHaveBeenCalled();
  });
});
