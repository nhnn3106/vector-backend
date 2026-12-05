import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { createHmac } from 'crypto';
import request from 'supertest';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { DriverAuthGuard } from '../dispatch/driver-auth.guard';
import { DemandController } from './demand.controller';
import { DemandService } from './demand.service';

const SECRET = 'test-secret';
const token = (roles: string[], sub = 'user-1') => {
  const b64 = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub, roles, exp: Math.floor(Date.now() / 1000) + 600 });
  const sig = createHmac('sha256', SECRET)
    .update(`${head}.${body}`)
    .digest('base64url');
  return `${head}.${body}.${sig}`;
};

describe('GET /api/v1/dispatch/demand-heatmap', () => {
  let app: INestApplication;
  let store: Record<string, string>;
  const orders = [
    // 2 new orders in one cell (hot, no drivers) + 1 lone order elsewhere (must be hidden)
    { pickupLat: 10.7761, pickupLng: 106.7001, dispatchStatus: 'PENDING' },
    {
      pickupLat: 10.7762,
      pickupLng: 106.7002,
      dispatchStatus: 'WAITING_FOR_DRIVER',
    },
    { pickupLat: 10.7905, pickupLng: 106.7301, dispatchStatus: 'PENDING' },
  ];
  const queryBuilder: any = {
    select: () => queryBuilder,
    where: () => queryBuilder,
    andWhere: () => queryBuilder,
    getMany: async () => orders,
  };
  const redis = {
    get: jest.fn(async (k: string) => store[k] ?? null),
    set: jest.fn(async (k: string, v: string) => {
      store[k] = v;
    }),
  };
  const originalFetch = global.fetch;
  const originalSecret = process.env.JWT_SECRET;

  beforeAll(async () => {
    process.env.JWT_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({
      controllers: [DemandController],
      providers: [
        DemandService,
        DriverAuthGuard,
        {
          provide: getRepositoryToken(DispatcherOrder),
          useValue: { createQueryBuilder: () => queryBuilder },
        },
        { provide: 'REDIS_CLIENT', useValue: redis },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    store = {};
    global.fetch = jest.fn(async (url: any) => {
      if (String(url).includes('/drivers/user/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'driver-1', userId: 'user-1' }),
        } as Response;
      }
      // location-service nearest: no drivers around
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      } as Response;
    }) as any;
  });

  afterAll(async () => {
    global.fetch = originalFetch;
    process.env.JWT_SECRET = originalSecret;
    await app.close();
  });

  it('rejects requests without a token (401)', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/dispatch/demand-heatmap?lat=10.77&lng=106.7')
      .expect(401);
  });

  it('rejects non-driver roles (403)', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/dispatch/demand-heatmap?lat=10.77&lng=106.7')
      .set('Authorization', `Bearer ${token(['ENTERPRISE'])}`)
      .expect(403);
  });

  it('rejects invalid coordinates (400)', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/dispatch/demand-heatmap?lat=abc&lng=106.7')
      .set('Authorization', `Bearer ${token(['DRIVER'])}`)
      .expect(400);
  });

  it('returns aggregated cells only, hides single-order cells, no order details', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/dispatch/demand-heatmap?lat=10.77&lng=106.7&radiusKm=5')
      .set('Authorization', `Bearer ${token(['DRIVER'])}`)
      .expect(200);

    expect(res.body.cells).toHaveLength(1);
    expect(res.body.cells[0]).toEqual({
      lat: expect.any(Number),
      lng: expect.any(Number),
      orders: 2,
      drivers: 0,
    });
    expect(res.body.generatedAt).toEqual(expect.any(String));
    expect(res.body.cellSizeDeg).toBe(0.01);
    expect(res.body.windowHours).toBe(5);
    expect(res.body.bands).toEqual([
      { min: 2, max: 3 },
      { min: 4, max: 6 },
      { min: 7, max: 9 },
      { min: 10, max: null },
    ]);
    expect(res.body.drivers).toEqual([]);
  });

  it('caches demand in Redis and excludes cells outside the radius', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/dispatch/demand-heatmap?lat=10.77&lng=106.7&radiusKm=5')
      .set('Authorization', `Bearer ${token(['DRIVER'])}`)
      .expect(200);
    expect(store['demand:buckets']).toBeDefined();

    const far = await request(app.getHttpServer())
      .get('/api/v1/dispatch/demand-heatmap?lat=21.03&lng=105.85&radiusKm=5')
      .set('Authorization', `Bearer ${token(['DRIVER'])}`)
      .expect(200);
    expect(far.body.cells).toEqual([]);
  });

  it('returns other drivers as bare positions, without the viewer or any id', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: any) => {
      if (String(url).includes('/drivers/user/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'driver-1', userId: 'user-1' }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { driverId: 'd1', latitude: 10.7763, longitude: 106.7003 },
            // Chính người xem: không được trả lại.
            { driverId: 'driver-1', latitude: 10.7701, longitude: 106.7001 },
          ],
        }),
      } as Response;
    });
    const res = await request(app.getHttpServer())
      .get('/api/v1/dispatch/demand-heatmap?lat=10.77&lng=106.7&radiusKm=5')
      .set('Authorization', `Bearer ${token(['DRIVER'])}`)
      .expect(200);
    // Số tài xế trong ô vẫn tính cả người xem; chỉ danh sách icon là bỏ người xem.
    expect(res.body.cells[0]).toMatchObject({ orders: 2, drivers: 2 });
    expect(res.body.drivers).toEqual([{ lat: 10.7763, lng: 106.7003 }]);
  });
});
