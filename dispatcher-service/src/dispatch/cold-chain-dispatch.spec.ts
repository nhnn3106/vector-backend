import { ConflictException } from '@nestjs/common';
import { DispatchService } from './dispatch.service';
import {
  canCarry,
  lotTemperature,
  unitCargoRequirements,
  unitSpecsOf,
} from './cargo-requirements';
import { ManifestStopPackageNamesSubscriber } from '../entities/manifest-stop-package-names.subscriber';

/** Lớp Compatibility xe lạnh trong dispatch (PLAN_XeChuyenDung_HangDacThu.md, Phase 4). */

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

function buildService() {
  const manifestRepo = makeRepo();
  const stopRepo = makeRepo();
  const orderRepo = makeRepo();
  const addonOfferRepo = makeRepo();
  const gateway = {
    emitManifestOffered: jest.fn(),
    emitManifestAddonOffered: jest.fn(),
    broadcastManifestUpdated: jest.fn(),
    broadcastManualInterventionRequired: jest.fn(),
  };
  const service = new DispatchService(
    manifestRepo as any,
    stopRepo as any,
    orderRepo as any,
    addonOfferRepo as any,
    gateway as any,
    { verifyArrival: jest.fn() } as any,
    { transition: jest.fn() } as any,
  );
  return { service, manifestRepo, stopRepo, orderRepo, gateway };
}

const unit = (orderId: string, temperatureRequirement: string, over: Partial<any> = {}) =>
  ({
    orderId,
    parentOrderId: `parent-${orderId}`,
    serviceType: 'STANDARD',
    temperatureRequirement,
    pickup: { lat: 10.8, lng: 106.7 },
    delivery: { lat: 10.75, lng: 106.68 },
    weightKg: 5,
    ...over,
  }) as any;

afterEach(() => jest.restoreAllMocks());

describe('cargo-requirements — compatibility helpers', () => {
  it('a vehicle carries cargo up to its refrigeration level', () => {
    expect(canCarry('NONE', 'AMBIENT')).toBe(true);
    expect(canCarry('NONE', 'CHILLED')).toBe(false);
    expect(canCarry('CHILLED', 'CHILLED')).toBe(true);
    expect(canCarry('CHILLED', 'FROZEN')).toBe(false);
    expect(canCarry('FROZEN', 'CHILLED')).toBe(true);
    expect(canCarry(undefined, undefined)).toBe(true);
  });

  it('a lot runs at its coldest unit', () => {
    expect(lotTemperature([unit('a', 'AMBIENT'), unit('c', 'CHILLED')])).toBe('CHILLED');
    expect(lotTemperature([])).toBe('AMBIENT');
  });

  it('reads cargo flags and specs from the order.created units', () => {
    const units = [{ shipmentUnitId: 'u1', fragile: true, keepUpright: true, temperatureRequirement: 'FROZEN', weightKg: 3, lengthCm: 40, widthCm: 30, heightCm: 20 }];
    expect(unitCargoRequirements(units[0])).toEqual({ fragile: true, keepUpright: true, temperatureRequirement: 'FROZEN' });
    expect(unitSpecsOf(units)).toEqual({
      u1: { fragile: true, keepUpright: true, temperatureRequirement: 'FROZEN', weightKg: 3, lengthCm: 40, widthCm: 30, heightCm: 20 },
    });
    expect(unitSpecsOf(undefined)).toBeNull();
  });
});

describe('DispatchService — temperature lots', () => {
  function stubPlanning(service: any) {
    const vrpBatches: string[][] = [];
    jest.spyOn(service, 'offerAddonInsertions').mockResolvedValue({ offers: [], acceptedOrderIds: new Set() });
    jest.spyOn(service, 'gatherAvailableVehicles').mockResolvedValue([{ vehicleId: 'veh-1', driverId: 'drv-1' }]);
    jest.spyOn(service, 'callAiRoutingVrp').mockImplementation(async (orders: any) => {
      vrpBatches.push(orders.map((order: any) => order.orderId));
      return {
        manifests: [{ vehicleId: `veh-${vrpBatches.length}`, driverId: `drv-${vrpBatches.length}`, orderIds: orders.map((o: any) => o.orderId), stops: [] }],
        unassignedOrders: [],
      };
    });
    jest.spyOn(service, 'persistNewManifest').mockImplementation(async (plan: any) => ({ id: `mnf-${plan.vehicleId}`, driverId: plan.driverId }));
    jest.spyOn(service, 'announceManifestOffer').mockImplementation(() => undefined);
    jest.spyOn(service, 'markOrdersDispatched').mockResolvedValue(undefined);
    jest.spyOn(service, 'markOrdersWaitingForDriver').mockResolvedValue(undefined);
    return { vrpBatches };
  }

  it('plans each temperature separately, coldest first, so no trip mixes temperatures', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue(null);
    const { vrpBatches } = stubPlanning(service);

    await service.planAutoDispatch({
      orders: [unit('amb-1', 'AMBIENT'), unit('frz-1', 'FROZEN'), unit('chl-1', 'CHILLED'), unit('frz-2', 'FROZEN')],
    });

    expect(vrpBatches).toEqual([['frz-1', 'frz-2'], ['chl-1'], ['amb-1']]);
  });

  it('flags a cold lot with no suitable reefer in the fleet as NO_COMPATIBLE_VEHICLE', async () => {
    const { service, manifestRepo } = buildService();
    manifestRepo.findOne.mockResolvedValue(null);
    stubPlanning(service);
    (service as any).gatherAvailableVehicles.mockImplementation(async () => {
      (service as any).lastVehicleSearchDiagnostics = {
        availableDrivers: 3, busyDriversWithActiveManifest: 0, freshLocationDrivers: 3, compatibleFleetVehicles: 0,
      };
      return [];
    });
    const notify = jest.spyOn(service as any, 'notifyManualInterventionRequired').mockResolvedValue(undefined);

    const result: any = await service.planAutoDispatch({ orders: [unit('frz-1', 'FROZEN')] });

    expect(result.waitingReason).toBe('NO_COMPATIBLE_VEHICLE');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ reason: expect.stringContaining('hàng đông') }));
  });
});

describe('DispatchService — gatherAvailableVehicles filters by refrigeration', () => {
  const vehicle = (id: string, driverId: string, over: Partial<any> = {}) => ({
    id, currentDriverId: driverId, status: 'ACTIVE', plateNumber: id,
    maxWeight: 1000, boxLength: 300, boxWidth: 160, boxHeight: 160, ...over,
  });

  function mockFleet(vehicles: any[], drivers: any[]) {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/vehicles')) return { ok: true, json: async () => vehicles } as any;
      if (u.includes('/drivers')) return { ok: true, json: async () => drivers } as any;
      if (u.includes('/locations/nearest')) {
        return {
          ok: true,
          json: async () => ({ data: drivers.map((d) => ({ driverId: d.id, latitude: 10.8, longitude: 106.7, distanceKm: 1 })) }),
        } as any;
      }
      return { ok: false, status: 500, json: async () => ({}) } as any;
    }) as any;
  }

  const fleet = [
    vehicle('truck', 'drv-truck'),
    vehicle('reefer', 'drv-reefer', { refrigeration: 'FROZEN', refrigerationVerified: true }),
    vehicle('pending', 'drv-pending', { refrigeration: 'FROZEN', refrigerationVerified: false }),
  ];
  const idleDrivers = fleet.map((v) => ({ id: v.currentDriverId, status: 'AVAILABLE', verifyStatus: 'APPROVED', currentVehicleId: v.id }));

  it('a frozen lot only sees admin-verified reefers', async () => {
    const { service, manifestRepo } = buildService();
    mockFleet(fleet, idleDrivers);
    manifestRepo.find.mockResolvedValue([]);

    const idle = await (service as any).gatherAvailableVehicles({ orders: [unit('f', 'FROZEN')] }, 106.7, 10.8, 15);

    expect(idle.map((v: any) => v.vehicleId)).toEqual(['reefer']);
    expect(idle[0].refrigeration).toBe('FROZEN');
    expect((service as any).lastVehicleSearchDiagnostics.compatibleFleetVehicles).toBe(1);
  });

  it('ordinary cargo may use any vehicle, reefers included', async () => {
    const { service, manifestRepo } = buildService();
    mockFleet(fleet, idleDrivers);
    manifestRepo.find.mockResolvedValue([]);

    const idle = await (service as any).gatherAvailableVehicles({ orders: [unit('a', 'AMBIENT')] }, 106.7, 10.8, 15);

    expect(idle.map((v: any) => v.vehicleId).sort()).toEqual(['pending', 'reefer', 'truck']);
  });

  it('a running reefer only takes add-ons of its own trip temperature', async () => {
    const { service, manifestRepo } = buildService();
    const reefer = vehicle('reefer', 'drv-reefer', { refrigeration: 'FROZEN', refrigerationVerified: true });
    mockFleet([reefer], [{ id: 'drv-reefer', status: 'BUSY', verifyStatus: 'APPROVED', currentVehicleId: 'reefer' }]);
    manifestRepo.find.mockResolvedValue([
      { id: 'm', status: 'IN_PROGRESS', driverId: 'drv-reefer', vehicleId: 'reefer', serviceType: 'STANDARD', temperatureMode: 'FROZEN', stops: [] },
    ]);

    const forAmbient = await (service as any).gatherAvailableVehicles({ orders: [unit('a', 'AMBIENT')] }, 106.7, 10.8, 15, [], [], 'BUSY');
    const forFrozen = await (service as any).gatherAvailableVehicles({ orders: [unit('f', 'FROZEN')] }, 106.7, 10.8, 15, [], [], 'BUSY');

    expect(forAmbient).toEqual([]);
    expect(forFrozen.map((v: any) => [v.vehicleId, v.currentTemperatureMode])).toEqual([['reefer', 'FROZEN']]);
  });
});

describe('DispatchService — manual assign / append respect temperature', () => {
  const ORDER = (temperatureRequirement: string) => ({
    id: 'order-uuid', orderCode: 'ORD-1', customerId: 'biz-1', shippingFee: 15000, paymentMethod: 'PREPAID',
    contact: { senderLat: 10.8, senderLng: 106.6, senderAddress: 'A', receiverLat: 10.7, receiverLng: 106.7, receiverAddress: 'B' },
    items: [{ id: 'item-1', weight: 10, length: 20, width: 20, height: 20, quantity: 1, declaredValue: 100000, itemName: 'Kem', temperatureRequirement }],
    shipmentUnits: [{ id: 'unit-1', orderItemId: 'item-1', status: 'CREATED', unitCode: 'U1' }],
  });
  const VEHICLE = (over: Partial<any> = {}) => ({
    id: 'veh-1', plateNumber: '51K-1', currentDriverId: 'drv-1', status: 'ACTIVE',
    maxWeight: 1000, boxLength: 200, boxWidth: 200, boxHeight: 200, ...over,
  });
  function mockFetch(order: any, vehicle: any) {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/orders/')) return { ok: true, json: async () => order } as any;
      if (u.includes('/vehicles/')) return { ok: true, json: async () => vehicle } as any;
      return { ok: false, status: 500, json: async () => ({}) } as any;
    }) as any;
  }

  it('refuses to drop frozen cargo onto an ordinary truck', async () => {
    const { service, manifestRepo } = buildService();
    mockFetch(ORDER('FROZEN'), VEHICLE());
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);

    await expect(service.manualAssignOrder('order-uuid', 'veh-1')).rejects.toThrow(ConflictException);
  });

  it('a verified reefer gets a FROZEN trip', async () => {
    const { service, manifestRepo } = buildService();
    mockFetch(ORDER('FROZEN'), VEHICLE({ refrigeration: 'FROZEN', refrigerationVerified: true }));
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);
    manifestRepo.save.mockImplementation(async (m: any) => ({ ...m, id: 'mnf-1' }));

    const manifest = await service.manualAssignOrder('order-uuid', 'veh-1');

    expect(manifest.temperatureMode).toBe('FROZEN');
  });

  it('refuses to append ordinary cargo onto a running frozen trip', async () => {
    const { service, manifestRepo, orderRepo } = buildService();
    mockFetch(ORDER('AMBIENT'), VEHICLE({ refrigeration: 'FROZEN', refrigerationVerified: true }));
    manifestRepo.findOne.mockResolvedValue({
      id: 'mnf-1', manifestCode: 'MNF-1', status: 'IN_PROGRESS', driverId: 'drv-1', vehicleId: 'veh-1',
      serviceType: 'STANDARD', temperatureMode: 'FROZEN', stops: [],
    });
    manifestRepo.find.mockResolvedValue([]);
    orderRepo.findOne.mockResolvedValue(null);
    (service as any).addonOfferRepo.findOne.mockResolvedValue(null);

    await expect(service.manualAppendToManifest('mnf-1', 'order-uuid')).rejects.toThrow(/một mức nhiệt/);
  });
});

describe('DispatchService — local fallback solver', () => {
  it('never loads frozen cargo onto an ordinary truck nor mixes temperatures on one trip', () => {
    const { service } = buildService();
    const result = (service as any).solveLocalVrpFallback(
      [unit('frz-1', 'FROZEN'), unit('amb-1', 'AMBIENT')],
      [
        { vehicleId: 'truck', driverId: 'd1', refrigeration: 'NONE', maxWeightKg: 1000, maxVolumeCbm: 10, currentLocation: { lat: 10.8, lng: 106.7 } },
      ],
    );
    const loaded = result.manifests.flatMap((m: any) => m.orderIds);
    expect(loaded).toEqual(['amb-1']);
    expect(result.unassignedOrders).toEqual(['frz-1']);
  });
});

describe('Accident redispatch keeps cargo flags (manifest_stops.unit_specs)', () => {
  it('rebuilds a picked-up frozen fragile unit with its own flags and size', () => {
    const { service } = buildService();
    const spec = { fragile: true, keepUpright: true, temperatureRequirement: 'FROZEN', lengthCm: 40, widthCm: 30, heightCm: 20, weightKg: 3 };
    const stop = (id: string, stopType: string, status: string) => ({
      id, orderId: 'order-1', orderCode: 'ORD-1', shipmentUnitIds: ['unit-1'], stopType, status,
      lat: 10.78, lng: 106.7, address: 'X', weightKg: 3, volumeCbm: 0.024,
      shippingFee: 12000, paymentMethod: 'PREPAID', declaredValue: 50000, unitSpecs: { 'unit-1': spec },
    });
    const stops = [stop('p', 'PICKUP', 'SUCCESS'), stop('d', 'DELIVERY', 'IN_PROGRESS')];
    const original = new Map(stops.map((s) => [s.id, s.status]));
    stops[1].status = 'CANCELED';

    const { redispatchable } = (service as any).splitAccidentStopsByPickupState(stops, [stops[1]], { lat: 10.77, lng: 106.69 }, original);

    expect(redispatchable[0]).toMatchObject({
      fragile: true, keepUpright: true, temperatureRequirement: 'FROZEN', lengthCm: 40, widthCm: 30, heightCm: 20,
    });
  });
});

describe('ManifestStopPackageNamesSubscriber — unit specs', () => {
  it('copies only the specs of the units handled at that stop', async () => {
    const subscriber = new ManifestStopPackageNamesSubscriber();
    const order = {
      id: 'o', unitItemNames: { u1: 'Kem', u2: 'Bánh' },
      unitSpecs: { u1: { temperatureRequirement: 'FROZEN', fragile: false, keepUpright: false }, u2: { temperatureRequirement: 'FROZEN', fragile: true, keepUpright: false } },
    };
    const stop: any = { orderId: 'order-1', shipmentUnitIds: ['u2'], packageNames: null, unitSpecs: null };
    const manager = { getRepository: () => ({ findOne: async () => order }) };

    await subscriber.beforeInsert({ entity: stop, manager } as any);

    expect(stop.unitSpecs).toEqual({ u2: order.unitSpecs.u2 });
    expect(stop.packageNames).toEqual(['Bánh']);
  });
});

describe('Packing data for add-ons (Phase 5)', () => {
  it('sends the size and handling flags of the units on board with each pending stop', () => {
    const { service } = buildService();
    const spec = { fragile: true, keepUpright: false, temperatureRequirement: 'AMBIENT', lengthCm: 50, widthCm: 50, heightCm: 50, weightKg: 4 };
    const { pendingStops } = (service as any).summarizeActiveManifest({
      stops: [{ id: 's1', status: 'PENDING', sequenceOrder: 1, orderId: 'o', stopType: 'DELIVERY', lat: 1, lng: 1,
        weightKg: 4, volumeCbm: 0.125, shipmentUnitIds: ['u1'], unitSpecs: { u1: spec } }],
    });
    expect(pendingStops[0].units).toEqual([
      { unitId: 'u1', weightKg: 4, lengthCm: 50, widthCm: 50, heightCm: 50, fragile: true, keepUpright: false },
    ]);
  });

  it('an upright item cannot lie down to fit a low box in manual assign', () => {
    const { service } = buildService();
    const tall = { length: 60, width: 60, height: 190 };
    expect((service as any).itemFitsBox(tall, 400, 180, 180)).toBe(true);
    expect((service as any).itemFitsBox({ ...tall, keepUpright: true }, 400, 180, 180)).toBe(false);
    expect((service as any).itemFitsBox({ ...tall, keepUpright: true }, 400, 180, 200)).toBe(true);
  });
});

describe('Manual assign runs a real packing check (Phase 6)', () => {
  const ORDER = {
    id: 'order-uuid', orderCode: 'ORD-1', customerId: 'biz-1', shippingFee: 15000, paymentMethod: 'PREPAID',
    contact: { senderLat: 10.8, senderLng: 106.6, senderAddress: 'A', receiverLat: 10.7, receiverLng: 106.7, receiverAddress: 'B' },
    items: [
      { id: 'i1', weight: 5, length: 50, width: 50, height: 50, quantity: 1, declaredValue: 1, itemName: 'Bình gốm', isFragile: true },
      { id: 'i2', weight: 5, length: 50, width: 50, height: 50, quantity: 1, declaredValue: 1, itemName: 'Thùng' },
    ],
    shipmentUnits: [
      { id: 'u1', orderItemId: 'i1', status: 'CREATED', unitCode: 'U1' },
      { id: 'u2', orderItemId: 'i2', status: 'CREATED', unitCode: 'U2' },
    ],
  };
  // Thùng 50×50×100: hai kiện chỉ vừa khi chồng lên nhau.
  const VEHICLE = { id: 'veh-1', plateNumber: '51K-1', currentDriverId: 'drv-1', status: 'ACTIVE', maxWeight: 1000, boxLength: 50, boxWidth: 50, boxHeight: 100 };

  function mockFetch(packingAnswer: any | null) {
    const calls: any[] = [];
    global.fetch = jest.fn(async (url: any, init?: any) => {
      const u = String(url);
      if (u.includes('/orders/')) return { ok: true, json: async () => ORDER } as any;
      if (u.includes('/vehicles/')) return { ok: true, json: async () => VEHICLE } as any;
      if (u.includes('/optimize-vrp')) {
        calls.push(JSON.parse(init.body));
        return packingAnswer ? ({ ok: true, json: async () => packingAnswer } as any) : ({ ok: false, status: 503, json: async () => ({}) } as any);
      }
      return { ok: false, status: 500, json: async () => ({}) } as any;
    }) as any;
    return calls;
  }

  it('rejects when AI Routing cannot arrange the units (nothing may rest on the fragile one)', async () => {
    const { service, manifestRepo } = buildService();
    const calls = mockFetch({ unassignedOrders: ['u2'], manifests: [] });
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);

    await expect(service.manualAssignOrder('order-uuid', 'veh-1')).rejects.toThrow(/Không xếp được 1 kiện/);
    expect(calls[0].orders.map((o: any) => [o.orderId, o.fragile])).toEqual([['u1', true], ['u2', false]]);
    expect(calls[0].vehicles[0]).toMatchObject({ boxLengthM: 0.5, boxWidthM: 0.5, boxHeightM: 1 });
  });

  it('still assigns when AI Routing is unreachable (the simple checks already passed)', async () => {
    const { service, manifestRepo } = buildService();
    mockFetch(null);
    manifestRepo.findOne.mockResolvedValue(null);
    manifestRepo.find.mockResolvedValue([]);
    manifestRepo.save.mockImplementation(async (m: any) => ({ ...m, id: 'mnf-1' }));

    const manifest = await service.manualAssignOrder('order-uuid', 'veh-1');
    expect(manifest.status).toBe('OFFERED');
  });
});
