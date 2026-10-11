import { createHmac } from 'node:crypto';
import { AuthMiddleware } from './auth.middleware';

const SECRET = 'test-secret-for-gateway-auth';

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signToken(claims: Record<string, unknown>, secret = SECRET, alg = 'HS256'): string {
  const header = base64url({ alg, typ: 'JWT' });
  const payload = base64url(claims);
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

function validClaims(overrides: Record<string, unknown> = {}) {
  return {
    sub: 'user-42',
    exp: Math.floor(Date.now() / 1000) + 3600,
    roles: ['DRIVER'],
    ...overrides,
  };
}

type MockResponse = {
  status: jest.Mock;
  json: jest.Mock;
  statusCode?: number;
  body?: unknown;
};

function makeRes(): MockResponse {
  const res: MockResponse = {
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockImplementation((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json.mockImplementation((body: unknown) => {
    res.body = body;
    return res;
  });
  return res;
}

function makeReq(originalUrl: string, headers: Record<string, unknown> = {}, method = 'GET') {
  return { originalUrl, method, headers } as any;
}

describe('AuthMiddleware', () => {
  let middleware: AuthMiddleware;
  const originalSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    middleware = new AuthMiddleware();
    process.env.JWT_SECRET = SECRET;
  });

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalSecret;
    }
  });

  it('cho qua và gắn danh tính khi token hợp lệ', async () => {
    const req = makeReq('/api/v1/wallets/user/42', {
      authorization: `Bearer ${signToken(validClaims())}`,
    });
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-id']).toBe('user-42');
    expect(req.headers['x-roles']).toBe('DRIVER');
  });

  it('xoá header danh tính do client tự gửi, kể cả trên đường dẫn công khai', async () => {
    const req = makeReq('/v1/auth/login', {
      'x-user-id': 'ke-mao-danh',
      'x-roles': 'SUPER_ADMIN',
    });
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-id']).toBeUndefined();
    expect(req.headers['x-roles']).toBeUndefined();
  });

  it('xoá khoá nội bộ do client tự gửi', async () => {
    const req = makeReq('/api/v1/orders', {
      'x-internal-api-key': 'khoa-doan-mo',
      authorization: `Bearer ${signToken(validClaims())}`,
    });
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).toHaveBeenCalled();
    expect(req.headers['x-internal-api-key']).toBeUndefined();
  });

  it('giữ nguyên khoá nội bộ trên đúng path simulator-token cho driver-simulator', async () => {
    const req = makeReq(
      '/v1/auth/simulator-token',
      { 'x-internal-api-key': 'khoa-that' },
      'POST',
    );
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).toHaveBeenCalled();
    expect(req.headers['x-internal-api-key']).toBe('khoa-that');
  });

  it('vẫn xoá khoá nội bộ trên các path /v1/auth khác (vd login)', async () => {
    const req = makeReq(
      '/v1/auth/login',
      { 'x-internal-api-key': 'khoa-doan-mo' },
      'POST',
    );
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).toHaveBeenCalled();
    expect(req.headers['x-internal-api-key']).toBeUndefined();
  });

  it('không cho client tự khai danh tính rồi ghi đè bằng token thật', async () => {
    const req = makeReq('/api/v1/orders', {
      'x-user-id': 'ke-mao-danh',
      'x-roles': 'SUPER_ADMIN',
      authorization: `Bearer ${signToken(validClaims())}`,
    });
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(req.headers['x-user-id']).toBe('user-42');
    expect(req.headers['x-roles']).toBe('DRIVER');
  });

  it.each([
    ['thiếu Authorization', {}],
    ['sai định dạng', { authorization: 'Bearer khong-phai-jwt' }],
    ['ký bằng secret khác', { authorization: `Bearer ${signToken(validClaims(), 'secret-khac')}` }],
    ['đã hết hạn', { authorization: `Bearer ${signToken(validClaims({ exp: Math.floor(Date.now() / 1000) - 60 }))}` }],
    ['alg none', { authorization: `Bearer ${signToken(validClaims(), SECRET, 'none')}` }],
  ])('trả 401 khi %s', async (_label, headers) => {
    const req = makeReq('/api/v1/wallets/user/42', headers);
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it.each([
    '/v1/auth/login',
    '/api/v1/auth/refresh',
    '/api/v1/sepay/webhook',
    '/api/v1/payments/sepay-webhook',
    '/socket.io/?EIO=4',
    '/location/socket.io/',
    '/dispatch/socket.io/',
    '/ws/orders/info',
    '/api/v1/upload/registration/business-license/presigned-url?fileName=a.pdf',
    '/api/v1/documents/scan',
    '/v1/documents/scan',
    '/',
  ])('cho qua đường dẫn công khai %s mà không cần token', async (url) => {
    const req = makeReq(url);
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/upload/driver/license/presigned-url',
    '/api/v1/upload/driver/evidence/delivery/presigned-url',
    '/api/v1/upload/enterprise/business-license/presigned-url',
  ])('vẫn chặn nhánh upload %s vì chỉ nhánh registration được mở', async (url) => {
    // Mở cả /api/v1/upload là biếu không quyền ký URL cho mọi thư mục S3.
    const req = makeReq(url);
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  describe('link theo dõi đơn công khai cho người nhận', () => {
    const TOKEN = 'Q2xhdWRlVHJhY2tUb2tlbg';

    it('cho qua đúng /api/v1/orders/track/{token} mà không cần token đăng nhập', async () => {
      const req = makeReq(`/api/v1/orders/track/${TOKEN}?t=1`, {
        'x-user-id': 'ke-mao-danh',
        'x-roles': 'SUPER_ADMIN',
        'x-internal-api-key': 'khoa-doan-mo',
      });
      const res = makeRes();
      const next = jest.fn();

      await middleware.use(req, res as any, next);

      expect(next).toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalled();
      // Path công khai vẫn không được mang danh tính/khoá nội bộ tự khai xuống order-service.
      expect(req.headers['x-user-id']).toBeUndefined();
      expect(req.headers['x-roles']).toBeUndefined();
      expect(req.headers['x-internal-api-key']).toBeUndefined();
    });

    it.each([
      '/api/v1/orders',
      '/api/v1/orders/track',
      '/api/v1/orders/track/',
      '/api/v1/orders/track/ngan',
      `/api/v1/orders/track/${TOKEN}/histories`,
      `/api/v1/orders/track/${TOKEN}/../../internal/cod-collection`,
      '/api/v1/orders/track/%2e%2e/internal/cod-collection',
      `/api/v1/orders/tracking/${TOKEN}`,
      `/api/v1/orders/code/${TOKEN}`,
      '/api/v1/orders/1f0c8a52-3b4d-4c7e-9a1b-2c3d4e5f6a7b/tracking-link',
    ])('vẫn bắt đăng nhập với %s', async (url) => {
      const req = makeReq(url);
      const res = makeRes();
      const next = jest.fn();

      await middleware.use(req, res as any, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(401);
    });
  });

  it('không nhầm đường dẫn chỉ trùng tiền tố', async () => {
    const req = makeReq('/api/v1/authorizations');
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('cho qua preflight OPTIONS', async () => {
    const req = makeReq('/api/v1/orders', {}, 'OPTIONS');
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).toHaveBeenCalled();
  });

  it('fail closed khi thiếu JWT_SECRET', async () => {
    delete process.env.JWT_SECRET;
    const req = makeReq('/api/v1/orders', {
      authorization: `Bearer ${signToken(validClaims())}`,
    });
    const res = makeRes();
    const next = jest.fn();

    await middleware.use(req, res as any, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(500);
  });
});
