import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { AppModule } from '../app.module';
import { DockerLogsClient } from './docker-logs.client';

// Như proxy.middleware.spec: nạp bản ESM thật của http-proxy-middleware.
jest.mock('http-proxy-middleware', () => {
  const { createRequire } = process.getBuiltinModule('module');
  return createRequire(__filename)('http-proxy-middleware');
});

const secret = 'admin-logs-route-test-secret';

function bearer(roles: string[]): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
    'base64url',
  );
  const claims = Buffer.from(
    JSON.stringify({
      sub: 'admin-1',
      roles,
      exp: Math.floor(Date.now() / 1000) + 300,
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', secret)
    .update(`${header}.${claims}`)
    .digest('base64url');
  return `Bearer ${header}.${claims}.${signature}`;
}

/**
 * Hồi quy: ProxyMiddleware ghi đè req.url trước khi gọi next(), làm router của
 * Nest không khớp AdminLogsController (404). Kiểm qua cả chuỗi middleware thật.
 */
describe('GET /api/v1/admin/logs qua AppModule', () => {
  let app: INestApplication;
  const savedSecret = process.env.JWT_SECRET;

  beforeAll(async () => {
    process.env.JWT_SECRET = secret;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DockerLogsClient)
      .useValue({
        isConfigured: () => true,
        listContainers: () =>
          Promise.resolve([
            {
              Id: 'iam',
              Names: ['/vector_iam_service'],
              State: 'running',
              Status: 'Up',
              Labels: { 'com.docker.compose.service': 'iam-service' },
            },
          ]),
        getLogs: () =>
          Promise.resolve([
            { stream: 'stdout', time: null, text: 'ERROR boom' },
          ]),
      })
      .compile();
    app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.env.JWT_SECRET = savedSecret;
  });

  it('SUPER_ADMIN đọc được danh sách và log, không bị proxy sang fleet', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/logs')
      .set('Authorization', bearer(['SUPER_ADMIN']))
      .expect(200)
      .expect(({ body }) =>
        expect(body.services[0].service).toBe('iam-service'),
      );

    await request(app.getHttpServer())
      .get('/api/v1/admin/logs/iam-service?level=ERROR')
      .set('Authorization', bearer(['SUPER_ADMIN']))
      .expect(200)
      .expect(({ body }) =>
        expect(body.lines).toEqual([
          { stream: 'stdout', time: null, level: 'ERROR', text: 'ERROR boom' },
        ]),
      );
  });

  it('chặn thiếu token và vai trò khác, kể cả tự gửi X-Roles', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/logs').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/admin/logs')
      .set('Authorization', bearer(['BUSINESS']))
      .set('X-Roles', 'SUPER_ADMIN')
      .expect(403);
  });
});
