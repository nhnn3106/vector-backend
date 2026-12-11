import express from 'express';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AuthMiddleware } from './auth.middleware';
import { ProxyMiddleware } from './proxy.middleware';

// Load the real ESM proxy through Node's native loader; the project's CommonJS
// Jest runtime cannot parse it. No proxy behavior is mocked in these tests.
jest.mock('http-proxy-middleware', () => {
  const { createRequire } = process.getBuiltinModule('module');
  return createRequire(__filename)('http-proxy-middleware');
});

/**
 * Web admin chạy trên Vercel gọi cửa ngõ khác gốc. Cửa ngõ lo CORS; dịch vụ
 * phía sau (fleet-service chỉ cho localhost) không được thấy Origin của trình
 * duyệt, nếu không mọi lệnh ghi bị "403 Invalid CORS request".
 */
describe('Gateway strips browser Origin before proxying', () => {
  const secret = 'gateway-origin-test-secret';
  const savedEnv = {
    FLEET_SERVICE_URL: process.env.FLEET_SERVICE_URL,
    JWT_SECRET: process.env.JWT_SECRET,
  };
  let fleet: Server;
  let app: express.Express;
  let upstreamHeaders: IncomingHttpHeaders | undefined;
  let upstreamMethod: string | undefined;

  function bearer(): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({
      sub: '5c56cb11-5d31-473f-a62b-ac2f6ee9f4ce', roles: ['SUPER_ADMIN'], exp: Math.floor(Date.now() / 1000) + 60,
    })).toString('base64url');
    const signature = createHmac('sha256', secret).update(`${header}.${claims}`).digest('base64url');
    return `Bearer ${header}.${claims}.${signature}`;
  }

  beforeAll(async () => {
    fleet = createServer((req, res) => {
      upstreamHeaders = req.headers;
      upstreamMethod = req.method;
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ upstream: 'fleet' }));
      });
    });
    await new Promise<void>((resolve) => fleet.listen(0, '127.0.0.1', resolve));
    process.env.FLEET_SERVICE_URL = `http://127.0.0.1:${(fleet.address() as AddressInfo).port}`;
    process.env.JWT_SECRET = secret;
    const auth = new AuthMiddleware();
    const proxy = new ProxyMiddleware();
    app = express();
    app.use(auth.use.bind(auth));
    app.use(proxy.use.bind(proxy));
  });

  beforeEach(() => {
    upstreamHeaders = undefined;
    upstreamMethod = undefined;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => fleet.close(() => resolve()));
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('forwards an admin PATCH from the Vercel origin to fleet without the Origin header', async () => {
    const token = bearer();
    const response = await request(app)
      .patch('/api/v1/incidents/6146f843-40c2-4787-b97e-1a429e3dc279/status')
      .set('Origin', 'https://vector-admin-web-eta.vercel.app')
      .set('Authorization', token)
      .send({ incidentStatus: 'PROCESSING' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ upstream: 'fleet' });
    expect(upstreamMethod).toBe('PATCH');
    expect(upstreamHeaders?.origin).toBeUndefined();
    // Chỉ bỏ Origin: token vẫn phải tới fleet để kiểm quyền SUPER_ADMIN.
    expect(upstreamHeaders?.authorization).toBe(token);
  });

  it('also strips Origin on reads', async () => {
    await request(app)
      .get('/api/v1/incidents')
      .set('Origin', 'https://vector-admin-web-eta.vercel.app')
      .set('Authorization', bearer())
      .expect(200);

    expect(upstreamHeaders?.origin).toBeUndefined();
  });
});
