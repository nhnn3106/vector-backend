import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { DemandService } from './demand.service';

describe('DemandService.refreshDemand window', () => {
  const FIVE_HOURS_MS = 5 * 60 * 60_000;

  it('filters orders to the last 5 hours only', async () => {
    let cutoff: Date | null = null;
    const queryBuilder: any = {
      select: () => queryBuilder,
      where: () => queryBuilder,
      andWhere: (_sql: string, params: { cutoff: Date }) => {
        cutoff = params.cutoff;
        return queryBuilder;
      },
      getMany: async () => [],
    };
    const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        DemandService,
        {
          provide: getRepositoryToken(DispatcherOrder),
          useValue: { createQueryBuilder: () => queryBuilder },
        },
        { provide: 'REDIS_CLIENT', useValue: redis },
      ],
    }).compile();
    const service = moduleRef.get(DemandService);

    const before = Date.now();
    await service.refreshDemand();
    const after = Date.now();

    expect(cutoff).not.toBeNull();
    const cutoffMs = (cutoff as unknown as Date).getTime();
    expect(before - cutoffMs).toBeGreaterThanOrEqual(FIVE_HOURS_MS - 1_000);
    expect(after - cutoffMs).toBeLessThanOrEqual(FIVE_HOURS_MS + 1_000);
  });
});

describe('DemandService.getPricingPressure', () => {
  const PICKUP = { lat: 10.7769, lng: 106.7009 };
  const originalFetch = global.fetch;

  async function build(orders: any[], drivers: any[] | 'down') {
    const find = jest.fn().mockResolvedValue(orders);
    global.fetch = jest.fn().mockImplementation(async () =>
      drivers === 'down'
        ? { ok: false, json: async () => ({}) }
        : { ok: true, json: async () => ({ data: drivers }) },
    ) as any;
    const moduleRef = await Test.createTestingModule({
      providers: [
        DemandService,
        { provide: getRepositoryToken(DispatcherOrder), useValue: { find } },
        { provide: 'REDIS_CLIENT', useValue: { get: jest.fn(), set: jest.fn() } },
      ],
    }).compile();
    return { service: moduleRef.get(DemandService), find };
  }

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('weights waiting orders double, ignores far pickups and divides by drivers + 1', async () => {
    const { service } = await build(
      [
        { pickupLat: 10.778, pickupLng: 106.701, dispatchStatus: 'PENDING' },
        { pickupLat: 10.779, pickupLng: 106.702, dispatchStatus: 'PENDING' },
        { pickupLat: 10.776, pickupLng: 106.699, dispatchStatus: 'WAITING_FOR_DRIVER' },
        // ~11km away: outside the 3km pricing radius.
        { pickupLat: 10.88, pickupLng: 106.7, dispatchStatus: 'WAITING_FOR_DRIVER' },
      ],
      [{ latitude: 10.777, longitude: 106.7 }],
    );

    const pressure = await service.getPricingPressure(PICKUP.lat, PICKUP.lng);

    expect(pressure.pendingOrders).toBe(2);
    expect(pressure.waitingOrders).toBe(1);
    expect(pressure.onlineDrivers).toBe(1);
    // (2 + 1 × 2) / (1 + 1) = 2
    expect(pressure.demandRatio).toBe(2);
  });

  it('reports an unknown ratio instead of zero drivers when location-service is down', async () => {
    const { service } = await build(
      [{ pickupLat: 10.778, pickupLng: 106.701, dispatchStatus: 'WAITING_FOR_DRIVER' }],
      'down',
    );

    const pressure = await service.getPricingPressure(PICKUP.lat, PICKUP.lng);

    expect(pressure.onlineDrivers).toBeNull();
    expect(pressure.demandRatio).toBeNull();
  });

  it('caches the result per ~1km cell for a short time', async () => {
    const { service, find } = await build([], []);

    await service.getPricingPressure(PICKUP.lat, PICKUP.lng);
    await service.getPricingPressure(PICKUP.lat + 0.001, PICKUP.lng);

    expect(find).toHaveBeenCalledTimes(1);
  });
});

describe('peak-hour-batch-dispatch DemandService.getFleetPressure', () => {
  const originalFetch = global.fetch;

  async function build(orders: any[], drivers: any[] | 'down') {
    const find = jest.fn().mockResolvedValue(orders);
    global.fetch = jest
      .fn()
      .mockImplementation(async () =>
        drivers === 'down'
          ? { ok: false, json: async () => ({}) }
          : { ok: true, json: async () => ({ data: drivers }) },
      ) as any;
    const moduleRef = await Test.createTestingModule({
      providers: [
        DemandService,
        { provide: getRepositoryToken(DispatcherOrder), useValue: { find } },
        {
          provide: 'REDIS_CLIENT',
          useValue: { get: jest.fn(), set: jest.fn() },
        },
      ],
    }).compile();
    return { service: moduleRef.get(DemandService), find };
  }

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const driver = { latitude: 10.8, longitude: 106.7 };

  it('weights waiting orders x2 over all online drivers + 1, with no radius filter', async () => {
    const { service } = await build(
      [
        { pickupLat: 10.7, pickupLng: 106.6, dispatchStatus: 'PENDING' },
        {
          pickupLat: 11.5,
          pickupLng: 107.5,
          dispatchStatus: 'WAITING_FOR_DRIVER',
        },
        { pickupLat: null, pickupLng: null, dispatchStatus: 'PENDING' },
      ],
      [driver],
    );
    // (1 + 2) / (1 + 1)
    await expect(service.getFleetPressure()).resolves.toEqual({
      demandRatio: 1.5,
    });
    expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toContain(
      'radius=1000',
    );
  });

  it('returns null when location-service is down (never treated as zero supply)', async () => {
    const { service } = await build(
      [{ pickupLat: 10.7, pickupLng: 106.6, dispatchStatus: 'PENDING' }],
      'down',
    );
    await expect(service.getFleetPressure()).resolves.toEqual({
      demandRatio: null,
    });
  });

  it('returns 0 without calling location-service when nothing is pending', async () => {
    const { service } = await build([], [driver]);
    await expect(service.getFleetPressure()).resolves.toEqual({
      demandRatio: 0,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('caches the result for 30 seconds', async () => {
    const { service, find } = await build(
      [{ pickupLat: 10.7, pickupLng: 106.6, dispatchStatus: 'PENDING' }],
      [],
    );
    await service.getFleetPressure();
    await service.getFleetPressure();
    expect(find).toHaveBeenCalledTimes(1);
  });
});
