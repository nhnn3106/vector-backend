import {
  ArrivalGeofenceException,
  ArrivalGeofenceService,
  calculateHaversineDistanceMeters,
} from './arrival-geofence.service';

const DRIVER_ID = 'driver-1';

const stop = (overrides: Record<string, unknown> = {}) => ({
  id: 'stop-1',
  manifestId: 'manifest-1',
  stopType: 'DELIVERY',
  lat: 10.7769,
  lng: 106.7009,
  ...overrides,
});

const locationResponse = (data: Record<string, unknown> | null) =>
  ({ ok: true, json: async () => ({ data }) }) as Response;

describe('ArrivalGeofenceService', () => {
  const originalEnvironment = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env = {
      ...originalEnvironment,
      INTERNAL_API_KEY: 'test-internal-key',
      ARRIVAL_GEOFENCE_PICKUP_METERS: '150',
      ARRIVAL_GEOFENCE_DELIVERY_METERS: '100',
      ARRIVAL_GEOFENCE_RETURN_METERS: '100',
      ARRIVAL_GPS_MAX_AGE_SECONDS: '60',
    };
  });

  afterEach(() => {
    process.env = { ...originalEnvironment };
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('calculates metres with Haversine without rounding before comparison', () => {
    expect(calculateHaversineDistanceMeters(0, 0, 0, 0)).toBe(0);
    expect(calculateHaversineDistanceMeters(0, 0, 0, 0.001)).toBeCloseTo(
      111.195,
      2,
    );
  });

  it.each([
    ['PICKUP', 150],
    ['DELIVERY', 100],
    ['RETURN', 100],
  ])(
    'accepts %s at its configured radius boundary',
    async (stopType, radius) => {
      const degreesAtRadius = (radius / 6_371_000) * (180 / Math.PI);
      const service = new ArrivalGeofenceService();
      global.fetch = jest.fn(async () =>
        locationResponse({
          driverId: DRIVER_ID,
          latitude: degreesAtRadius,
          longitude: 0,
          lastSeenAt: new Date().toISOString(),
        }),
      ) as any;

      await expect(
        service.verifyArrival(
          stop({ stopType, lat: 0, lng: 0 }) as any,
          DRIVER_ID,
        ),
      ).resolves.toBeUndefined();
    },
  );

  it('rejects a driver one metre outside the delivery radius', async () => {
    const degreesAt101Metres = (101 / 6_371_000) * (180 / Math.PI);
    const service = new ArrivalGeofenceService();
    global.fetch = jest.fn(async () =>
      locationResponse({
        driverId: DRIVER_ID,
        latitude: degreesAt101Metres,
        longitude: 0,
        lastSeenAt: new Date().toISOString(),
      }),
    ) as any;

    await expect(
      service.verifyArrival(stop({ lat: 0, lng: 0 }) as any, DRIVER_ID),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'OUTSIDE_ARRIVAL_GEOFENCE' }),
    } as Partial<ArrivalGeofenceException>);
  });

  it.each([
    ['missing GPS', null, 'DRIVER_LOCATION_UNAVAILABLE'],
    [
      'stale GPS',
      {
        driverId: DRIVER_ID,
        latitude: 10.7769,
        longitude: 106.7009,
        lastSeenAt: new Date(Date.now() - 61_000).toISOString(),
      },
      'DRIVER_LOCATION_STALE',
    ],
    [
      'invalid GPS coordinate',
      {
        driverId: DRIVER_ID,
        latitude: 91,
        longitude: 106.7009,
        lastSeenAt: new Date().toISOString(),
      },
      'DRIVER_LOCATION_UNAVAILABLE',
    ],
    [
      'GPS owned by another driver',
      {
        driverId: 'driver-2',
        latitude: 10.7769,
        longitude: 106.7009,
        lastSeenAt: new Date().toISOString(),
      },
      'DRIVER_LOCATION_UNAVAILABLE',
    ],
  ])('fails closed for %s', async (_description, data, code) => {
    const service = new ArrivalGeofenceService();
    global.fetch = jest.fn(async () => locationResponse(data as any)) as any;

    await expect(
      service.verifyArrival(stop() as any, DRIVER_ID),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code }),
    } as Partial<ArrivalGeofenceException>);
  });

  it('fails closed when Location times out or returns an error response', async () => {
    const service = new ArrivalGeofenceService();
    global.fetch = jest.fn(async () => {
      throw new Error('timeout');
    }) as any;

    await expect(
      service.verifyArrival(stop() as any, DRIVER_ID),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DRIVER_LOCATION_UNAVAILABLE',
      }),
    } as Partial<ArrivalGeofenceException>);
  });
});
