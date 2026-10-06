import express from 'express';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AuthMiddleware } from './auth.middleware';
import { ProxyMiddleware } from './proxy.middleware';

// Load the real ESM proxy through Node's native loader; the project's CommonJS
// Jest runtime cannot parse it. No proxy behavior is mocked in these tests.
jest.mock('http-proxy-middleware', () => {
  const { createRequire } = process.getBuiltinModule('module');
  return createRequire(__filename)('http-proxy-middleware');
});

describe('Enterprise ownership gateway route', () => {
  const secret = 'gateway-ownership-test-secret';
  const enterpriseId = '4351c65c-71ce-4a52-92cc-d37389880db4';
  const ownerId = '5c56cb11-5d31-473f-a62b-ac2f6ee9f4ce';
  const savedEnv = {
    IAM_SERVICE_URL: process.env.IAM_SERVICE_URL,
    FLEET_SERVICE_URL: process.env.FLEET_SERVICE_URL,
    AI_ROUTING_SERVICE_URL: process.env.AI_ROUTING_SERVICE_URL,
    JWT_SECRET: process.env.JWT_SECRET,
  };
  let iam: Server;
  let fleet: Server;
  let aiRouting: Server;
  let app: express.Express;
  let iamRequests: number;
  let aiRoutingRequests: number;

  async function listen(server: Server): Promise<string> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  function bearer(): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({
      sub: ownerId, roles: ['BUSINESS'], exp: Math.floor(Date.now() / 1000) + 60,
    })).toString('base64url');
    const signature = createHmac('sha256', secret).update(`${header}.${claims}`).digest('base64url');
    return `Bearer ${header}.${claims}.${signature}`;
  }

  beforeAll(async () => {
    iam = createServer((req, res) => {
      iamRequests++;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ upstream: 'iam', path: req.url, headers: req.headers }));
    });
    fleet = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ upstream: 'fleet' }));
    });
    aiRouting = createServer((req, res) => {
      aiRoutingRequests++;
      res.statusCode = req.headers['x-internal-api-key'] ? 200 : 401;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        upstream: 'ai-routing',
        internalApiKey: req.headers['x-internal-api-key'],
      }));
    });
    process.env.IAM_SERVICE_URL = await listen(iam);
    process.env.FLEET_SERVICE_URL = await listen(fleet);
    process.env.AI_ROUTING_SERVICE_URL = await listen(aiRouting);
    process.env.JWT_SECRET = secret;
    const auth = new AuthMiddleware();
    const proxy = new ProxyMiddleware();
    app = express();
    app.use(auth.use.bind(auth));
    app.use(proxy.use.bind(proxy));
  });

  beforeEach(() => {
    iamRequests = 0;
    aiRoutingRequests = 0;
  });

  afterAll(async () => {
    await Promise.all([iam, fleet, aiRouting].filter(Boolean).map((server) => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    })));
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('rewrites the gateway prefix and forwards the bearer token with verified identity', async () => {
    const authorization = bearer();
    const response = await request(app).get(`/api/v1/enterprises/${enterpriseId}/owner?check=1`)
      .set('Authorization', authorization).set('X-User-Id', 'spoofed')
      .set('X-Roles', 'SUPER_ADMIN').set('X-Internal-Api-Key', 'spoofed').expect(200);
    expect(response.body.upstream).toBe('iam');
    expect(response.body.path).toBe(`/v1/enterprises/${enterpriseId}/owner?check=1`);
    expect(response.body.headers.authorization).toBe(authorization);
    expect(response.body.headers['x-user-id']).toBe(ownerId);
    expect(response.body.headers['x-roles']).toBe('BUSINESS');
    expect(response.body.headers['x-internal-api-key']).toBeUndefined();
  });

  it('blocks unauthenticated ownership lookup before proxying', async () => {
    await request(app).get(`/api/v1/enterprises/${enterpriseId}/owner`)
      .set('X-Roles', 'SUPER_ADMIN').expect(401);
    expect(iamRequests).toBe(0);
  });

  it('supports the existing v1 gateway alias without adding another prefix', async () => {
    const response = await request(app).get(`/v1/enterprises/${enterpriseId}/owner`)
      .set('Authorization', bearer()).expect(200);
    expect(response.body.upstream).toBe('iam');
    expect(response.body.path).toBe(`/v1/enterprises/${enterpriseId}/owner`);
  });

  it('keeps malformed ownership IDs on IAM even when they resemble another service route', async () => {
    const response = await request(app).get('/api/v1/enterprises/orders/owner')
      .set('Authorization', bearer()).expect(200);
    expect(response.body.upstream).toBe('iam');
    expect(response.body.path).toBe('/v1/enterprises/orders/owner');
  });

  it('does not capture a similarly named path segment', async () => {
    const response = await request(app).get('/api/v1/enterprises-extra')
      .set('Authorization', bearer()).expect(200);
    expect(response.body.upstream).toBe('fleet');
    expect(iamRequests).toBe(0);
  });

  it('routes admin user management to IAM instead of the fleet fallback', async () => {
    const response = await request(app).get('/api/v1/admin/users?q=0901&role=DRIVER')
      .set('Authorization', bearer()).expect(200);
    expect(response.body.upstream).toBe('iam');
    expect(response.body.path).toBe('/v1/admin/users?q=0901&role=DRIVER');
  });

  it('keeps admin user sub-paths on IAM even when they resemble another service route', async () => {
    const lock = await request(app).post(`/api/v1/admin/users/${ownerId}/lock`)
      .set('Authorization', bearer()).send({ reason: 'Gian lận' }).expect(200);
    expect(lock.body.upstream).toBe('iam');
    expect(lock.body.path).toBe(`/v1/admin/users/${ownerId}/lock`);

    const orders = await request(app).get(`/api/v1/admin/users/${ownerId}/orders`)
      .set('Authorization', bearer()).expect(200);
    expect(orders.body.upstream).toBe('iam');
    expect(orders.body.path).toBe(`/v1/admin/users/${ownerId}/orders`);
  });

  it('blocks unauthenticated admin user requests before proxying', async () => {
    await request(app).get('/api/v1/admin/users').expect(401);
    expect(iamRequests).toBe(0);
  });

  it('does not capture a similarly named admin path segment and keeps KYC on IAM', async () => {
    const lookalike = await request(app).get('/api/v1/admin/users-export')
      .set('Authorization', bearer()).expect(200);
    expect(lookalike.body.upstream).toBe('fleet');
    expect(iamRequests).toBe(0);

    const kyc = await request(app).get('/api/v1/admin/kyc/drivers?status=PENDING')
      .set('Authorization', bearer()).expect(200);
    expect(kyc.body.upstream).toBe('iam');
    expect(kyc.body.path).toBe('/v1/admin/kyc/drivers?status=PENDING');
  });

  it('rejects an unauthenticated external route-durations request before proxying', async () => {
    await request(app).post('/api/v1/routing/route-durations')
      .set('X-Internal-Api-Key', 'client-spoofed-key')
      .send({ locations: [{ longitude: 106.6, latitude: 10.7 }, { longitude: 106.7, latitude: 10.8 }] })
      .expect(401);
    expect(aiRoutingRequests).toBe(0);
  });

  it('removes a client-supplied internal key before proxying route-durations', async () => {
    const response = await request(app).post('/api/v1/routing/route-durations')
      .set('Authorization', bearer())
      .set('X-Internal-Api-Key', 'client-spoofed-key')
      .send({ locations: [{ longitude: 106.6, latitude: 10.7 }, { longitude: 106.7, latitude: 10.8 }] })
      .expect(401);
    expect(aiRoutingRequests).toBe(1);
    expect(response.body.upstream).toBe('ai-routing');
    expect(response.body.internalApiKey).toBeUndefined();
  });

  it('does not expose the internal COD collection contract through the gateway', async () => {
    await request(app)
      .get(`/api/v1/orders/internal/${enterpriseId}/cod-collection?fleetDriverId=${ownerId}`)
      .set('Authorization', bearer())
      .set('X-Internal-Api-Key', 'client-spoofed-key')
      .expect(404, { message: 'Not found' });
  });
});
