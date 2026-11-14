import { of, throwError, lastValueFrom } from 'rxjs';
import { DriverManifestListCache } from './driver-manifest-list.cache';
import { DriverManifestListInvalidationInterceptor } from './driver-manifest-list-invalidation.interceptor';
import { DriverAuthGuard, clearDriverIdentityCache } from './driver-auth.guard';
import { Test } from '@nestjs/testing';
import { ManifestListAuthGuard } from './manifest-list-auth.guard';
import { DispatchGateway } from './dispatch.gateway';

/** Redis giả đủ cho get/set/incr/expire/multi. */
function fakeRedis() {
  const store = new Map<string, string>();
  const redis: any = {
    store,
    get: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
    set: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
      return 'OK';
    }),
    multi: jest.fn(() => {
      const ops: Array<() => void> = [];
      const chain: any = {
        incr: (k: string) => {
          ops.push(() => store.set(k, String(Number(store.get(k) ?? '0') + 1)));
          return chain;
        },
        expire: () => chain,
        exec: async () => ops.forEach((op) => op()),
      };
      return chain;
    }),
  };
  return redis;
}

describe('DriverManifestListCache', () => {
  it('serves the second read from Redis', async () => {
    const cache = new DriverManifestListCache(fakeRedis());
    const load = jest.fn(async () => [{ id: 'm1' }]);
    expect(await cache.get('d1', load)).toEqual([{ id: 'm1' }]);
    await Promise.resolve();
    expect(await cache.get('d1', load)).toEqual([{ id: 'm1' }]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('reloads after invalidate, and drivers do not share entries', async () => {
    const cache = new DriverManifestListCache(fakeRedis());
    let version = 1;
    const load = jest.fn(async () => [{ v: version }]);
    await cache.get('d1', load);
    await cache.get('d2', load);
    version = 2;
    await cache.invalidate('d1');
    expect(await cache.get('d1', load)).toEqual([{ v: 2 }]);
    expect(await cache.get('d2', load)).toEqual([{ v: 1 }]);
  });

  it('a read that started before invalidate cannot put stale data back', async () => {
    const redis = fakeRedis();
    const cache = new DriverManifestListCache(redis);
    let release!: () => void;
    const slowStale = cache.get('d1', () => new Promise((r) => (release = () => r([{ v: 'stale' }]))));
    await new Promise((r) => setImmediate(r)); // đã đọc gen, đang chờ DB
    await cache.invalidate('d1');
    release();
    await slowStale;
    await new Promise((r) => setImmediate(r));
    expect(await cache.get('d1', async () => [{ v: 'fresh' }])).toEqual([{ v: 'fresh' }]);
  });

  it('falls back to the database when Redis fails or is missing', async () => {
    const broken: any = { get: jest.fn().mockRejectedValue(new Error('down')) };
    expect(await new DriverManifestListCache(broken).get('d1', async () => 'db')).toBe('db');
    expect(await new DriverManifestListCache(undefined).get('d1', async () => 'db')).toBe('db');
    await expect(new DriverManifestListCache(broken).invalidate('d1')).resolves.toBeUndefined();
  });
});

describe('DriverManifestListInvalidationInterceptor', () => {
  const ctx = (method: string, driverId?: string) =>
    ({
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => ({ method, driver: driverId ? { id: driverId } : undefined }) }),
    }) as any;

  it('invalidates the acting driver after a write, even when it fails', async () => {
    const cache: any = { invalidate: jest.fn().mockResolvedValue(undefined) };
    const interceptor = new DriverManifestListInvalidationInterceptor(cache);
    await lastValueFrom(interceptor.intercept(ctx('PATCH', 'd1'), { handle: () => of('ok') }));
    await expect(
      lastValueFrom(interceptor.intercept(ctx('POST', 'd2'), { handle: () => throwError(() => new Error('x')) })),
    ).rejects.toThrow('x');
    expect(cache.invalidate.mock.calls.map((c: any[]) => c[0])).toEqual(['d1', 'd2']);
  });

  it('ignores reads and non-driver requests', async () => {
    const cache: any = { invalidate: jest.fn() };
    const interceptor = new DriverManifestListInvalidationInterceptor(cache);
    await lastValueFrom(interceptor.intercept(ctx('GET', 'd1'), { handle: () => of('ok') }));
    await lastValueFrom(interceptor.intercept(ctx('POST'), { handle: () => of('ok') }));
    expect(cache.invalidate).not.toHaveBeenCalled();
  });
});

describe('DriverAuthGuard driver identity cache', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    clearDriverIdentityCache();
  });

  it('asks fleet-service once per user and shares the answer through Redis', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: { id: 'drv-1', userId: 'user-1' } }),
    }));
    global.fetch = fetchMock as any;
    const redis = fakeRedis();

    const guard: any = new DriverAuthGuard(redis);
    expect(await guard.resolveDriver('user-1')).toEqual({ id: 'drv-1', userId: 'user-1' });
    expect(await guard.resolveDriver('user-1')).toEqual({ id: 'drv-1', userId: 'user-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Tiến trình khác (bộ nhớ trong trống) vẫn lấy được từ Redis.
    await Promise.resolve();
    clearDriverIdentityCache();
    expect(await new (DriverAuthGuard as any)(redis).resolveDriver('user-1')).toEqual({ id: 'drv-1', userId: 'user-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not remember a failed lookup', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'drv-1', userId: 'user-1' }) });
    global.fetch = fetchMock as any;
    const guard: any = new DriverAuthGuard(fakeRedis());
    await expect(guard.resolveDriver('user-1')).rejects.toThrow();
    expect(await guard.resolveDriver('user-1')).toEqual({ id: 'drv-1', userId: 'user-1' });
  });
});

describe('cache providers resolve through Nest DI', () => {
  it('injects Redis into the guards, cache, interceptor and gateway', async () => {
    const redis = fakeRedis();
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: 'REDIS_CLIENT', useValue: redis },
        DriverAuthGuard,
        ManifestListAuthGuard,
        DriverManifestListCache,
        DriverManifestListInvalidationInterceptor,
        DispatchGateway,
      ],
    }).compile();

    expect((moduleRef.get(DriverAuthGuard) as any).redis).toBe(redis);
    expect((moduleRef.get(ManifestListAuthGuard) as any).redis).toBe(redis);
    expect(moduleRef.get(DriverManifestListCache).enabled).toBe(true);
    expect((moduleRef.get(DispatchGateway) as any).manifestListCache).toBe(
      moduleRef.get(DriverManifestListCache),
    );
  });
});
