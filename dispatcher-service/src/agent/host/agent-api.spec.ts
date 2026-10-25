import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { AgentModule } from './agent.module';
import {
  AGENT_HOST_DEPENDENCIES,
  AgentHostService,
} from './agent-host.service';
const id = '00000000-0000-4000-8000-000000000001';
const secret = 'synthetic-agent-api-test';
function bearer(
  roles = ['SUPER_ADMIN'],
  sub: unknown = id,
  exp = Math.floor(Date.now() / 1000) + 60,
) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
    'base64url',
  );
  const claims = Buffer.from(JSON.stringify({ roles, sub, exp })).toString(
    'base64url',
  );
  return `Bearer ${header}.${claims}.${createHmac('sha256', secret).update(`${header}.${claims}`).digest('base64url')}`;
}
describe('authenticated Agent read-only HTTP API offline', () => {
  let app: INestApplication;
  let host: AgentHostService;
  const open = jest.fn();
  const saved = process.env.JWT_SECRET;
  beforeAll(async () => {
    process.env.JWT_SECRET = secret;
    const module = await Test.createTestingModule({ imports: [AgentModule] })
      .overrideProvider(AGENT_HOST_DEPENDENCIES)
      .useValue({ settings: () => null, open })
      .compile();
    app = module.createNestApplication();
    await app.init();
    host = app.get(AgentHostService);
  });
  afterAll(async () => {
    await app.close();
    if (saved === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = saved;
  });
  afterEach(() => jest.restoreAllMocks());
  it('rejects missing/spoofed identity before unavailable handling', async () => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/agent/cases')
      .set('X-Roles', 'SUPER_ADMIN')
      .expect(401);
    expect(open).not.toHaveBeenCalled();
  });
  it.each(['BUSINESS', 'DRIVER', 'DISPATCHER'])('rejects %s', async (role) => {
    await request(app.getHttpServer() as Server)
      .get('/api/v1/agent/status')
      .set('Authorization', bearer([role]))
      .expect(403);
  });
  it.each(['SUPER_ADMIN', 'ROLE_SUPER_ADMIN'])(
    'allows %s to see disabled state without IO',
    async (role) => {
      const response = await request(app.getHttpServer() as Server)
        .get('/api/v1/agent/status')
        .set('Authorization', bearer([role]))
        .expect(200);
      expect(response.body).toEqual({
        available: false,
        code: 'AGENT_DISABLED',
      });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(open).not.toHaveBeenCalled();
    },
  );
  it('returns explicit disabled 503 and rejects mutation methods', async () => {
    const response = await request(app.getHttpServer() as Server)
      .get('/api/v1/agent/cases')
      .set('Authorization', bearer())
      .expect(503);
    expect(response.body).toMatchObject({ code: 'AGENT_DISABLED' });
    await request(app.getHttpServer() as Server)
      .post('/api/v1/agent/cases')
      .set('Authorization', bearer())
      .send({})
      .expect(404);
  });
  it('rejects expired, malformed and invalid-principal tokens', async () => {
    for (const token of [
      bearer(['SUPER_ADMIN'], id, 1),
      bearer(['SUPER_ADMIN'], true),
      'Bearer malformed',
    ])
      await request(app.getHttpServer() as Server)
        .get('/api/v1/agent/status')
        .set('Authorization', token)
        .expect(401);
  });
  it('bounds list requests and validates IDs before repository access', async () => {
    const recent = jest.spyOn(host, 'recent');
    const read = jest.spyOn(host, 'read');
    await request(app.getHttpServer() as Server)
      .get('/api/v1/agent/cases?limit=11')
      .set('Authorization', bearer())
      .expect(400);
    await request(app.getHttpServer() as Server)
      .get('/api/v1/agent/cases/invalid')
      .set('Authorization', bearer())
      .expect(400);
    expect(recent).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
  it('returns repository views and scoped missing cases without enabling the host', async () => {
    jest.spyOn(host, 'recent').mockResolvedValue([]);
    jest.spyOn(host, 'byManifest').mockResolvedValue(null);
    const response = await request(app.getHttpServer() as Server)
      .get('/api/v1/agent/cases?limit=2')
      .set('Authorization', bearer())
      .expect(200);
    expect(response.body).toEqual({ data: [] });
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/agent/cases/by-manifest/${id}`)
      .set('Authorization', bearer())
      .expect(404);
    expect(open).not.toHaveBeenCalled();
  });
  it('serves by-episode reads with no-store and validates the key first', async () => {
    const warning = '11111111-1111-4111-8111-111111111111';
    const byEpisode = jest.spyOn(host, 'byEpisode');
    await request(app.getHttpServer() as Server)
      .get('/api/v1/agent/cases/by-episode/redispatch-exhausted:x')
      .set('Authorization', bearer())
      .expect(400);
    expect(byEpisode).not.toHaveBeenCalled();
    byEpisode.mockResolvedValueOnce(null);
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/agent/cases/by-episode/cascading-rejection:${warning}`)
      .set('Authorization', bearer())
      .expect(404);
    byEpisode.mockResolvedValueOnce({ caseId: id } as never);
    const response = await request(app.getHttpServer() as Server)
      .get(`/api/v1/agent/cases/by-episode/cascading-rejection:${warning}`)
      .set('Authorization', bearer())
      .expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ data: { caseId: id } });
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/agent/cases/by-episode/cascading-rejection:${warning}`)
      .expect(401);
  });
});
