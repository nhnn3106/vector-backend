import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { ManifestEtaService } from './manifest-eta.service';

const MANIFEST_ID = '11111111-1111-4111-8111-111111111111';
const BUSINESS_ID = 'business-user-1';
const ADMIN_VIEWER = { userId: 'admin-user', roles: ['SUPER_ADMIN'] };
const BUSINESS_VIEWER = { userId: BUSINESS_ID, roles: ['BUSINESS'] };
const BUSINESS_B_VIEWER = { userId: 'business-user-2', roles: ['BUSINESS'] };

const response = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn().mockResolvedValue(body),
  }) as unknown as Response;

const stop = (
  id: string,
  sequenceOrder: number,
  stopType: string,
  status: string,
  overrides: Partial<ManifestStop> = {},
): ManifestStop =>
  ({
    id,
    manifestId: MANIFEST_ID,
    orderId: `order-${id}`,
    shipmentUnitIds: null,
    orderCode: `ORD-${id}`,
    sequenceOrder,
    stopType,
    address: `Address ${id}`,
    lat: 10.77 + sequenceOrder / 100,
    lng: 106.67 + sequenceOrder / 100,
    weightKg: 10,
    volumeCbm: 1,
    shippingFee: null,
    paymentMethod: null,
    declaredValue: null,
    businessUserId: BUSINESS_ID,
    customerName: null,
    customerPhone: null,
    status,
    evidenceImageUrl: null,
    completionNotes: null,
    createdAt: new Date('2026-09-10T01:00:00Z'),
    updatedAt: new Date('2026-09-10T02:00:00Z'),
    ...overrides,
  }) as ManifestStop;

const manifest = (
  stops: ManifestStop[],
  overrides: Partial<Manifest> = {},
): Manifest =>
  ({
    id: MANIFEST_ID,
    manifestCode: 'MNF-ETA',
    driverId: 'driver-1',
    vehicleId: 'vehicle-1',
    zoneId: 'HCM-ALL',
    status: 'IN_PROGRESS',
    offerExpiresAt: null,
    offerAttempt: 1,
    excludedVehicleIds: [],
    excludedDriverIds: [],
    offerResolution: null,
    totalWeight: 20,
    totalVolume: 2,
    totalOrders: 1,
    totalDistanceKm: 10,
    estimatedDurationMinutes: 30,
    weightUtilizationPercent: 20,
    volumeUtilizationPercent: 20,
    stops,
    createdAt: new Date('2026-09-10T01:00:00Z'),
    updatedAt: new Date('2026-09-10T02:00:00Z'),
    version: 3,
    ...overrides,
  }) as Manifest;

const buildService = (currentManifest: Manifest) => {
  let activeManifest = currentManifest;
  const repo = {
    findOne: jest.fn(async (options: { select?: unknown }) =>
      options.select
        ? { id: activeManifest.id, version: activeManifest.version }
        : activeManifest,
    ),
  } as unknown as jest.Mocked<Repository<Manifest>>;
  const service = new ManifestEtaService(repo);
  return {
    service,
    repo,
    setManifest: (next: Manifest) => {
      activeManifest = next;
    },
  };
};

const mockFreshGpsAndOsrm = (durationsSeconds = [600, 900]) => {
  jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/locations/drivers/')) {
      return response({
        success: true,
        data: {
          driverId: 'driver-1',
          latitude: 10.78,
          longitude: 106.68,
          lastSeenAt: '2026-09-10T02:59:50Z',
          ageSeconds: 10,
          isStale: false,
        },
      });
    }
    return response({ success: true, data: { durationsSeconds } });
  });
};

describe('ManifestEtaService', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('returns increasing per-stop ETA and adds pickup service time before delivery', async () => {
    const route = manifest([
      stop('pickup', 1, 'PICKUP', 'IN_PROGRESS'),
      stop('delivery', 2, 'DELIVERY', 'PENDING'),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([600, 900]);

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.routeVersion).toBe(3);
    expect(result.etaSource).toBe('CURRENT_GPS');
    expect(result.routingProvider).toBe('OSRM');
    expect(result.stops[0].estimatedDurationRemainingSeconds).toBe(600);
    expect(result.stops[1].estimatedDurationRemainingSeconds).toBe(2100);
    expect(Date.parse(result.stops[1].estimatedArrivalAt!)).toBeGreaterThan(
      Date.parse(result.stops[0].estimatedArrivalAt!),
    );
  });

  it('keeps the official pickup-before-delivery sequence', async () => {
    const route = manifest([
      stop('delivery', 2, 'DELIVERY', 'PENDING'),
      stop('pickup', 1, 'PICKUP', 'IN_PROGRESS'),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([60, 60]);

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.stops.map((item) => item.stopId)).toEqual([
      'pickup',
      'delivery',
    ]);
  });

  it('does not calculate a new ETA for a completed stop', async () => {
    const route = manifest([
      stop('pickup', 1, 'PICKUP', 'SUCCESS'),
      stop('delivery', 2, 'DELIVERY', 'IN_PROGRESS'),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([120]);

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.stops[0].estimatedArrivalAt).toBeNull();
    expect(result.stops[1].estimatedDurationRemainingSeconds).toBe(120);
  });

  it('omits canceled stops', async () => {
    const route = manifest([
      stop('canceled', 1, 'PICKUP', 'CANCELED'),
      stop('delivery', 2, 'DELIVERY', 'IN_PROGRESS'),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([120]);

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.stops.map((item) => item.stopId)).toEqual(['delivery']);
  });

  it('returns actual arrival state without a countdown for ARRIVED and adds its service time to the next stop', async () => {
    const route = manifest([
      stop('arrived', 1, 'PICKUP', 'ARRIVED'),
      stop('delivery', 2, 'DELIVERY', 'PENDING'),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([300]);

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.stops[0].actualArrivalAt).toBeNull();
    expect(result.stops[0].estimatedArrivalAt).toBeNull();
    expect(result.stops[1].estimatedDurationRemainingSeconds).toBe(900);
  });

  it('returns only the recorded ARRIVED event timestamp, never the generic update time', async () => {
    const arrivedAt = new Date('2026-09-10T02:30:00Z');
    const route = manifest([
      stop('arrived', 1, 'PICKUP', 'ARRIVED', {
        actualArrivalAt: arrivedAt,
        updatedAt: new Date('2026-09-10T02:59:59Z'),
      }),
      stop('delivery', 2, 'DELIVERY', 'PENDING'),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([300]);

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.stops[0].actualArrivalAt).toBe(arrivedAt.toISOString());
    expect(result.stops[0].actualArrivalAt).not.toBe(
      route.stops[0].updatedAt.toISOString(),
    );
  });

  it('sends the internal API key to AI Routing for a service-to-service ETA call', async () => {
    const originalKey = process.env.INTERNAL_API_KEY;
    process.env.INTERNAL_API_KEY = 'dispatcher-eta-test-key';
    try {
      const route = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
      const { service } = buildService(route);
      mockFreshGpsAndOsrm([120]);

      await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

      const routingCall = (global.fetch as jest.Mock).mock.calls.find(
        ([input]) => String(input).includes('/route-durations'),
      );
      expect(routingCall).toBeDefined();
      expect((routingCall![1] as RequestInit).headers).toMatchObject({
        'X-Internal-Api-Key': 'dispatcher-eta-test-key',
      });
    } finally {
      if (originalKey === undefined) delete process.env.INTERNAL_API_KEY;
      else process.env.INTERNAL_API_KEY = originalKey;
    }
  });

  it('marks stale GPS as a fallback while still using OSRM durations', async () => {
    const route = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
    const { service } = buildService(route);
    jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/locations/drivers/')) {
        return response({
          data: {
            latitude: 10.78,
            longitude: 106.68,
            lastSeenAt: '2026-09-10T01:00:00Z',
            isStale: true,
          },
        });
      }
      return response({ data: { durationsSeconds: [120] } });
    });

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.etaSource).toBe('FALLBACK');
    expect(result.etaStale).toBe(true);
    expect(result.routingProvider).toBe('OSRM');
  });

  it('uses the latest reached route stop when GPS is missing', async () => {
    const route = manifest([
      stop('pickup', 1, 'PICKUP', 'SUCCESS'),
      stop('delivery', 2, 'DELIVERY', 'IN_PROGRESS'),
    ]);
    const { service } = buildService(route);
    jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/locations/drivers/')) {
        return response({ data: null });
      }
      return response({ data: { durationsSeconds: [240] } });
    });

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.etaSource).toBe('ROUTE_PLAN');
    expect(result.etaStale).toBe(true);
    expect(result.stops[1].estimatedDurationRemainingSeconds).toBe(240);
  });

  it('returns unavailable ETA instead of inventing an origin when no GPS or reached stop exists', async () => {
    const route = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
    const { service } = buildService(route);
    jest.spyOn(global, 'fetch').mockResolvedValue(response({ data: null }));

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.etaSource).toBe('UNAVAILABLE');
    expect(result.routingProvider).toBe('NONE');
    expect(result.stops[0].estimatedArrivalAt).toBeNull();
  });

  it('falls back to configured-speed Haversine when OSRM is unavailable', async () => {
    const route = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
    const { service } = buildService(route);
    jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/locations/drivers/')) {
        return response({
          data: {
            latitude: 10.7,
            longitude: 106.6,
            lastSeenAt: '2026-09-10T02:59:50Z',
            isStale: false,
          },
        });
      }
      throw new Error('OSRM timeout');
    });

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.etaSource).toBe('FALLBACK');
    expect(result.etaStale).toBe(true);
    expect(result.routingProvider).toBe('HAVERSINE');
    expect(result.stops[0].estimatedDurationRemainingSeconds).toBeGreaterThan(
      0,
    );
  });

  it('does not call Location or OSRM for a terminal manifest', async () => {
    const route = manifest([stop('delivery', 1, 'DELIVERY', 'SUCCESS')], {
      status: 'COMPLETED',
    });
    const { service } = buildService(route);
    const fetchSpy = jest.spyOn(global, 'fetch');

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.etaSource).toBe('UNAVAILABLE');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('shares one network calculation across concurrent requests', async () => {
    const route = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([120]);

    await Promise.all([
      service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER),
      service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER),
    ]);

    const urls = (global.fetch as jest.Mock).mock.calls.map(([input]) =>
      String(input),
    );
    expect(urls.filter((url) => url.includes('/route-durations'))).toHaveLength(
      1,
    );
  });

  it('keeps a pending add-on from changing cached ETA while the official route version is unchanged', async () => {
    const route = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([120]);

    const first = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);
    const second = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(second).toEqual(first);
    const urls = (global.fetch as jest.Mock).mock.calls.map(([input]) =>
      String(input),
    );
    expect(urls.filter((url) => url.includes('/route-durations'))).toHaveLength(
      1,
    );
  });

  it('does not return an in-progress ETA after the stop arrives within the cache TTL', async () => {
    const inProgress = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
    const arrived = manifest([
      stop('pickup', 1, 'PICKUP', 'ARRIVED', {
        updatedAt: new Date('2026-09-10T02:01:00Z'),
        actualArrivalAt: new Date('2026-09-10T02:01:00Z'),
      }),
    ]);
    const { service, setManifest } = buildService(inProgress);
    mockFreshGpsAndOsrm([120]);

    const first = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);
    setManifest(arrived);
    const second = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(first.stops[0].estimatedArrivalAt).not.toBeNull();
    expect(second.routeVersion).toBe(first.routeVersion);
    expect(second.stops[0].status).toBe('ARRIVED');
    expect(second.stops[0].estimatedArrivalAt).toBeNull();
    const urls = (global.fetch as jest.Mock).mock.calls.map(([input]) =>
      String(input),
    );
    expect(urls.filter((url) => url.includes('/route-durations'))).toHaveLength(
      1,
    );
  });

  it('recalculates after an accepted add-on advances the route version', async () => {
    const versionThree = manifest([stop('pickup', 1, 'PICKUP', 'IN_PROGRESS')]);
    const versionFour = manifest(
      [
        stop('pickup', 1, 'PICKUP', 'IN_PROGRESS'),
        stop('addon', 2, 'DELIVERY', 'PENDING'),
      ],
      { version: 4 },
    );
    const { service, setManifest } = buildService(versionThree);
    mockFreshGpsAndOsrm([120]);
    await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    setManifest(versionFour);
    (global.fetch as jest.Mock).mockImplementation(async (input: unknown) => {
      if (String(input).includes('/locations/drivers/')) {
        return response({
          data: {
            latitude: 10.78,
            longitude: 106.68,
            lastSeenAt: '2026-09-10T02:59:50Z',
            isStale: false,
          },
        });
      }
      return response({ data: { durationsSeconds: [120, 180] } });
    });

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.routeVersion).toBe(4);
    expect(result.stops).toHaveLength(2);
  });

  it('discards an old calculation when route version changes during the network call', async () => {
    const versionThree = manifest([stop('old', 1, 'PICKUP', 'IN_PROGRESS')]);
    const versionFour = manifest([stop('new', 1, 'DELIVERY', 'IN_PROGRESS')], {
      version: 4,
    });
    const { service, repo, setManifest } = buildService(versionThree);
    mockFreshGpsAndOsrm([120]);
    let versionReadCount = 0;
    repo.findOne.mockImplementation(async (options: { select?: unknown }) => {
      if (options.select) {
        versionReadCount += 1;
        if (versionReadCount === 1) setManifest(versionFour);
        return { id: MANIFEST_ID, version: 4 } as Manifest;
      }
      return versionReadCount === 0 ? versionThree : versionFour;
    });

    const result = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);

    expect(result.routeVersion).toBe(4);
    expect(result.stops.map((item) => item.stopId)).toEqual(['new']);
    const urls = (global.fetch as jest.Mock).mock.calls.map(([input]) =>
      String(input),
    );
    expect(urls.filter((url) => url.includes('/route-durations'))).toHaveLength(
      2,
    );
  });

  it('returns only the authenticated business stops', async () => {
    const route = manifest([
      stop('owned', 1, 'PICKUP', 'IN_PROGRESS'),
      stop('other', 2, 'DELIVERY', 'PENDING', {
        businessUserId: 'another-business',
      }),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([120, 180]);

    const result = await service.getManifestEtas(MANIFEST_ID, BUSINESS_VIEWER);

    expect(result.stops.map((item) => item.stopId)).toEqual(['owned']);
  });

  it('caches the complete route, then filters it independently for business A, admin, and business B', async () => {
    const route = manifest([
      stop('business-a', 1, 'PICKUP', 'IN_PROGRESS'),
      stop('business-b', 2, 'DELIVERY', 'PENDING', {
        businessUserId: BUSINESS_B_VIEWER.userId,
      }),
    ]);
    const { service } = buildService(route);
    mockFreshGpsAndOsrm([120, 180]);

    const businessA = await service.getManifestEtas(
      MANIFEST_ID,
      BUSINESS_VIEWER,
    );
    const admin = await service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER);
    const businessB = await service.getManifestEtas(
      MANIFEST_ID,
      BUSINESS_B_VIEWER,
    );

    expect(businessA.stops.map((item) => item.stopId)).toEqual(['business-a']);
    expect(admin.stops.map((item) => item.stopId)).toEqual([
      'business-a',
      'business-b',
    ]);
    expect(businessB.stops.map((item) => item.stopId)).toEqual(['business-b']);
    const urls = (global.fetch as jest.Mock).mock.calls.map(([input]) =>
      String(input),
    );
    expect(urls.filter((url) => url.includes('/route-durations'))).toHaveLength(
      1,
    );
  });

  it('hides a manifest from a business that owns no stop', async () => {
    const route = manifest([
      stop('other', 1, 'PICKUP', 'IN_PROGRESS', {
        businessUserId: 'another-business',
      }),
    ]);
    const { service } = buildService(route);
    const fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      service.getManifestEtas(MANIFEST_ID, BUSINESS_VIEWER),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects duplicate stop sequences instead of silently reordering the route', async () => {
    const route = manifest([
      stop('pickup', 1, 'PICKUP', 'IN_PROGRESS'),
      stop('delivery', 1, 'DELIVERY', 'PENDING'),
    ]);
    const { service } = buildService(route);

    await expect(
      service.getManifestEtas(MANIFEST_ID, ADMIN_VIEWER),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
