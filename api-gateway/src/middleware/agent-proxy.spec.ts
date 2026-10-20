import express from 'express';
import request from 'supertest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';
import { AuthMiddleware } from './auth.middleware';
import { ProxyMiddleware } from './proxy.middleware';
jest.mock('http-proxy-middleware', () => {
  const { createRequire } = process.getBuiltinModule('module');
  return createRequire(__filename)(
    'http-proxy-middleware',
  ) as typeof import('http-proxy-middleware');
});
describe('Agent gateway route offline with local synthetic upstreams', () => {
  const saved = {
    DISPATCHER_SERVICE_URL: process.env.DISPATCHER_SERVICE_URL,
    DISPATCHER_AGENT_SERVICE_URL: process.env.DISPATCHER_AGENT_SERVICE_URL,
    FLEET_SERVICE_URL: process.env.FLEET_SERVICE_URL,
    JWT_SECRET: process.env.JWT_SECRET,
  };
  let dispatcher: Server, fleet: Server, app: express.Express;
  let count = 0;
  const secret = 'synthetic-agent-gateway';
  const bearer = () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
      'base64url',
    );
    const claims = Buffer.from(
      JSON.stringify({
        sub: '00000000-0000-4000-8000-000000000001',
        roles: ['SUPER_ADMIN'],
        exp: Math.floor(Date.now() / 1000) + 60,
      }),
    ).toString('base64url');
    return `Bearer ${header}.${claims}.${createHmac('sha256', secret).update(`${header}.${claims}`).digest('base64url')}`;
  };
  const listen = async (server: Server) => {
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  beforeAll(async () => {
    dispatcher = createServer((req, res) => {
      count++;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          upstream: 'dispatcher',
          path: req.url,
          hasBearer: !!req.headers.authorization,
          roles: req.headers['x-roles'],
        }),
      );
    });
    fleet = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ upstream: 'fleet' }));
    });
    process.env.DISPATCHER_SERVICE_URL = await listen(dispatcher);
    process.env.FLEET_SERVICE_URL = await listen(fleet);
    process.env.JWT_SECRET = secret;
    delete process.env.DISPATCHER_AGENT_SERVICE_URL;
    const auth = new AuthMiddleware(),
      proxy = new ProxyMiddleware();
    app = express();
    app.use(auth.use.bind(auth));
    app.use(proxy.use.bind(proxy));
  });
  afterAll(async () => {
    await Promise.all(
      [dispatcher, fleet].map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
            server.closeAllConnections();
          }),
      ),
    );
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  it('forwards the full Agent path and bearer to Dispatcher', async () => {
    const response = await request(app)
      .get('/api/v1/agent/cases?limit=2')
      .set('Authorization', bearer())
      .set('X-Roles', 'BUSINESS')
      .expect(200);
    expect(response.body).toMatchObject({
      upstream: 'dispatcher',
      path: '/api/v1/agent/cases?limit=2',
      hasBearer: true,
      roles: 'SUPER_ADMIN',
    });
  });
  it('rejects no-token requests before any upstream', async () => {
    const before = count;
    await request(app).get('/api/v1/agent/status').expect(401);
    expect(count).toBe(before);
  });
  it('routes human approval to business Dispatcher with authentication intact', async () => {
    const response = await request(app)
      .post('/api/v1/dispatch/agent-proposals/' + 'a'.repeat(64) + '/approval')
      .set('Authorization', bearer())
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000002')
      .expect(200);
    expect(response.body).toMatchObject({
      upstream: 'dispatcher',
      hasBearer: true,
    });
    await request(app)
      .post('/api/v1/dispatch/agent-proposals/' + 'a'.repeat(64) + '/approval')
      .expect(401);
  });
  it('does not match a neighboring agent prefix', async () => {
    const response = await request(app)
      .get('/api/v1/agent-other')
      .set('Authorization', bearer())
      .expect(200);
    expect(response.body).toMatchObject({ upstream: 'fleet' });
  });
  it('isolates only approval writes when an explicit E2E target is configured', async () => {
    process.env.DISPATCHER_AGENT_APPROVAL_SERVICE_URL =
      process.env.FLEET_SERVICE_URL;
    try {
      const isolated = express(),
        auth = new AuthMiddleware(),
        proxy = new ProxyMiddleware();
      isolated.use(auth.use.bind(auth));
      isolated.use(proxy.use.bind(proxy));
      const approval = await request(isolated)
        .post(
          '/api/v1/dispatch/agent-proposals/' + 'a'.repeat(64) + '/approval',
        )
        .set('Authorization', bearer())
        .expect(200);
      expect(approval.body.upstream).toBe('fleet');
      const readback = await request(isolated)
        .get('/api/v1/dispatch/agent-proposals/' + 'a'.repeat(64) + '/approval?decisionId=00000000-0000-4000-8000-000000000001')
        .set('Authorization', bearer()).expect(200);
      expect(readback.body.upstream).toBe('fleet');
      await request(isolated).get('/api/v1/dispatch/agent-proposals/' + 'a'.repeat(64) + '/approval').expect(401);
      const business = await request(isolated)
        .get('/api/v1/manifests')
        .set('Authorization', bearer())
        .expect(200);
      expect(business.body.upstream).toBe('dispatcher');
    } finally {
      delete process.env.DISPATCHER_AGENT_APPROVAL_SERVICE_URL;
    }
  });
  it('allows an isolated Agent target without redirecting business Dispatcher routes', async () => {
    process.env.DISPATCHER_AGENT_SERVICE_URL = process.env.FLEET_SERVICE_URL;
    try {
      const auth = new AuthMiddleware();
      const proxy = new ProxyMiddleware();
      const isolatedApp = express();
      isolatedApp.use(auth.use.bind(auth));
      isolatedApp.use(proxy.use.bind(proxy));
      const agentResponse = await request(isolatedApp)
        .get('/api/v1/agent/status')
        .set('Authorization', bearer())
        .expect(200);
      expect(agentResponse.body).toMatchObject({ upstream: 'fleet' });
      const businessResponse = await request(isolatedApp)
        .get('/api/v1/manifests')
        .set('Authorization', bearer())
        .expect(200);
      expect(businessResponse.body).toMatchObject({ upstream: 'dispatcher' });
    } finally {
      delete process.env.DISPATCHER_AGENT_SERVICE_URL;
    }
  });
});
