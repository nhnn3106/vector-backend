import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import request from 'supertest';
import { DispatchController } from './dispatch.controller';
import { DispatchService } from './dispatch.service';
import { DispatcherAuthGuard } from './dispatcher-auth.guard';
import { ManifestEtaService } from './manifest-eta.service';
import { HttpAutoDispatchPlanRequest, OrderInputDto } from './dto/dispatch.dto';

jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));
jest.mock('amqplib', () => ({
  connect: jest
    .fn()
    .mockRejectedValue(new Error('Offline test: broker disabled')),
}));

const SECRET = 'auto-plan-regression-test-secret';
const PATH = '/api/v1/dispatch/auto-plan';
const claims = (roles: string[]) => ({
  sub: 'dispatcher-1',
  roles,
  exp: Math.floor(Date.now() / 1000) + 60,
});
function token(
  payload: unknown,
  secret = SECRET,
  header: unknown = { alg: 'HS256' },
) {
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString(
    'base64url',
  );
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
    'base64url',
  );
  const signature = createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64url');
  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

describe('C7 HTTP auto-plan boundary (offline)', () => {
  let app: INestApplication;
  let service: DispatchService;
  let plan: jest.SpyInstance;
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  const previousSecret = process.env.JWT_SECRET;
  const trustedOrder = {
    id: 'trusted-order',
    status: 'CREATED',
    serviceType: 'STANDARD',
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
        weight: 5,
        length: 20,
        width: 20,
        height: 20,
        quantity: 1,
        declaredValue: 10000,
      },
    ],
    shipmentUnits: [
      { id: 'trusted-unit', orderItemId: 'item-1', status: 'CREATED' },
    ],
  };

  beforeEach(async () => {
    process.env.JWT_SECRET = SECRET;
    const repo = () => ({ find: jest.fn().mockResolvedValue([]) });
    service = new DispatchService(
      repo() as any,
      repo() as any,
      repo() as any,
      repo() as any,
      repo() as any,
      {} as any,
      {} as any,
      {} as any,
    );
    plan = jest.spyOn(service, 'planAutoDispatch').mockResolvedValue({
      success: true,
      totalManifests: 1,
      manifests: [{ id: 'trusted-manifest' }],
    } as any);
    fetchMock = jest.spyOn(global, 'fetch').mockImplementation(
      async (url) =>
        ({
          ok: true,
          json: async () => ({
            data: {
              content: String(url).endsWith('status=CREATED')
                ? [trustedOrder]
                : [],
            },
          }),
        }) as Response,
    );
    const module = await Test.createTestingModule({
      controllers: [DispatchController],
      providers: [
        DispatcherAuthGuard,
        // Expose only the HTTP entry point, without application lifecycle hooks,
        // schedulers, DB modules or broker startup.
        {
          provide: DispatchService,
          useValue: {
            planAutoDispatchFromHttp:
              service.planAutoDispatchFromHttp.bind(service),
          },
        },
        { provide: ManifestEtaService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useLogger(false);
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  it('returns 401 without JWT even with spoofed role headers and snapshots', async () => {
    await request(app.getHttpServer())
      .post(PATH)
      .set('X-Roles', 'SUPER_ADMIN')
      .set('X-User-Id', 'dispatcher-1')
      .send({ orders: [{ orderId: 'forged' }] })
      .expect(401);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed', () => 'not-a-jwt'],
    ['wrong signature', () => token(claims(['DISPATCHER']), 'wrong-secret')],
    ['expired', () => token({ ...claims(['DISPATCHER']), exp: 1 })],
    [
      'missing expiry',
      () => token({ sub: 'dispatcher-1', roles: ['DISPATCHER'] }),
    ],
    [
      'missing subject',
      () =>
        token({
          roles: ['DISPATCHER'],
          exp: Math.floor(Date.now() / 1000) + 60,
        }),
    ],
    ['invalid subject', () => token({ ...claims(['DISPATCHER']), sub: 123 })],
    ['null claims', () => token(null)],
    ['null header', () => token(claims(['DISPATCHER']), SECRET, null)],
    [
      'unsupported algorithm',
      () => token(claims(['DISPATCHER']), SECRET, { alg: 'RS256' }),
    ],
    [
      'inherited algorithm name',
      () => token(claims(['DISPATCHER']), SECRET, { alg: 'toString' }),
    ],
  ])('returns 401 for %s JWT', async (_name, makeToken) => {
    await request(app.getHttpServer())
      .post(PATH)
      .set('Authorization', `Bearer ${makeToken()}`)
      .send({})
      .expect(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['BUSINESS', 'DRIVER', 'DISPATCHER_FAKE'])(
    'returns 403 for valid JWT with role %s',
    async (role) => {
      await request(app.getHttpServer())
        .post(PATH)
        .set('Authorization', `Bearer ${token(claims([role]))}`)
        .set('X-Roles', 'SUPER_ADMIN')
        .send({})
        .expect(403);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(plan).not.toHaveBeenCalled();
    },
  );

  it('returns 403 for a valid JWT without an allowed role', async () => {
    await request(app.getHttpServer())
      .post(PATH)
      .set('Authorization', `Bearer ${token(claims([]))}`)
      .send({})
      .expect(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['DISPATCHER', 'SUPER_ADMIN', 'ROLE_DISPATCHER', 'ROLE_SUPER_ADMIN'])(
    'accepts %s and loads eligible orders from Order Service',
    async (role) => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .set('Authorization', `Bearer ${token(claims([role]))}`)
        .send({ zoneId: 'HCM-ALL', maxOrders: 50 })
        .expect(201);
      expect(response.body.manifests).toEqual([{ id: 'trusted-manifest' }]);
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(
        expect.arrayContaining([
          expect.stringContaining('/api/v1/orders?status=CREATED'),
          expect.stringContaining('/api/v1/orders?status=DELAYED'),
        ]),
      );
      expect(plan).toHaveBeenCalledWith(
        expect.objectContaining({
          zoneId: 'HCM-ALL',
          maxOrders: 50,
          orders: [
            expect.objectContaining({
              orderId: 'trusted-unit',
              parentOrderId: 'trusted-order',
              weightKg: 5,
              declaredValue: 10000,
              lengthCm: 20,
            }),
          ],
        }),
      );
      expect(plan.mock.calls[0][0]).not.toHaveProperty('vehicles');
    },
  );

  it.each([
    { orders: [{ orderId: 'forged', weightKg: 0, declaredValue: 0 }] },
    { vehicles: [{ vehicleId: 'forged', maxWeightKg: 999999 }] },
    { snapshots: [{ orderId: 'forged' }] },
    { orderIds: [123] },
    { zoneId: 123 },
    { maxOrders: -1 },
    { maxOrders: 0.5 },
    { maxOrders: '50' },
  ])(
    'rejects forged or invalid HTTP body %j before loading/planning',
    async (body) => {
      await request(app.getHttpServer())
        .post(PATH)
        .set('Authorization', `Bearer ${token(claims(['DISPATCHER']))}`)
        .send(body)
        .expect(400);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(plan).not.toHaveBeenCalled();
    },
  );

  it('does not dispatch terminal units returned in a trusted pending order', async () => {
    fetchMock.mockImplementation(
      async (url) =>
        ({
          ok: true,
          json: async () => ({
            data: {
              content: String(url).endsWith('status=CREATED')
                ? [
                    {
                      ...trustedOrder,
                      shipmentUnits: [
                        {
                          ...trustedOrder.shipmentUnits[0],
                          status: 'DELIVERED',
                        },
                      ],
                    },
                  ]
                : [],
            },
          }),
        }) as Response,
    );
    const response = await request(app.getHttpServer())
      .post(PATH)
      .set('Authorization', `Bearer ${token(claims(['DISPATCHER']))}`)
      .send({})
      .expect(201);
    expect(response.body.totalManifests).toBe(0);
    expect(plan).not.toHaveBeenCalled();
  });

  it('has no client snapshot fallback when Order Service fails', async () => {
    fetchMock.mockRejectedValue(new Error('Offline dependency failure'));
    await request(app.getHttpServer())
      .post(PATH)
      .set('Authorization', `Bearer ${token(claims(['DISPATCHER']))}`)
      .send({})
      .expect(201);
    expect(plan).not.toHaveBeenCalled();
  });

  it('rejects snapshots even when the HTTP service entry point is called directly', async () => {
    await expect(
      service.planAutoDispatchFromHttp({ orders: [trustedOrder] }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves trusted internal event/recovery snapshots without reloading Order Service', async () => {
    const snapshots: OrderInputDto[] = [
      {
        orderId: 'internal-unit',
        parentOrderId: 'internal-order',
        returnLeg: true,
        pickup: { lat: 10.78, lng: 106.7 },
        delivery: { lat: 10.77, lng: 106.69 },
        declaredValue: 10000,
      },
    ];
    const gathered = await (service as any).gatherCandidateOrders({
      orders: snapshots,
    });
    expect(gathered).toBe(snapshots);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([{ input: null }, { input: [] }, { input: 'invalid' }])(
    'rejects non-object contract input %j',
    ({ input }) => {
      expect(() => HttpAutoDispatchPlanRequest.parse(input)).toThrow();
    },
  );
});
