import { ExecutionContext, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { InternalApiKeyGuard } from './internal-api-key.guard';

function contextWithKey(key?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        header: (name: string) => (name === 'X-Internal-Api-Key' ? key : undefined),
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('InternalApiKeyGuard', () => {
  const originalKey = process.env.INTERNAL_API_KEY;

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.INTERNAL_API_KEY;
    } else {
      process.env.INTERNAL_API_KEY = originalKey;
    }
  });

  it('allows only the configured service key', () => {
    process.env.INTERNAL_API_KEY = 'location-internal-key';
    const guard = new InternalApiKeyGuard();

    expect(guard.canActivate(contextWithKey('location-internal-key'))).toBe(true);
    expect(() => guard.canActivate(contextWithKey('wrong-key'))).toThrow(
      UnauthorizedException,
    );
    expect(() => guard.canActivate(contextWithKey())).toThrow(UnauthorizedException);
  });

  it('fails closed when the internal key is not configured', () => {
    delete process.env.INTERNAL_API_KEY;

    expect(() => new InternalApiKeyGuard().canActivate(contextWithKey('anything'))).toThrow(
      ServiceUnavailableException,
    );
  });
});
