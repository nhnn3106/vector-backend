import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { createHmac } from 'crypto';
import { ManifestViewerAuthGuard } from './manifest-viewer-auth.guard';

const SECRET = 'manifest-eta-test-secret';

const token = (claims: Record<string, unknown>) => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
    'base64url',
  );
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = createHmac('sha256', SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
};

const context = (authorization?: string) => {
  const request = { headers: { authorization } } as Record<string, unknown>;
  return {
    request,
    executionContext: {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext,
  };
};

describe('ManifestViewerAuthGuard', () => {
  const previousSecret = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = SECRET;
  });

  afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  it.each(['BUSINESS', 'DISPATCHER', 'SUPER_ADMIN'])(
    'accepts a signed %s token and exposes its principal',
    (role) => {
      const guard = new ManifestViewerAuthGuard();
      const { request, executionContext } = context(
        `Bearer ${token({
          sub: 'user-1',
          roles: [role],
          exp: Math.floor(Date.now() / 1000) + 60,
        })}`,
      );

      expect(guard.canActivate(executionContext)).toBe(true);
      expect(request.manifestViewer).toEqual({
        userId: 'user-1',
        roles: [role],
      });
    },
  );

  it('rejects a missing token', () => {
    const guard = new ManifestViewerAuthGuard();
    expect(() => guard.canActivate(context().executionContext)).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a role outside the ETA audience', () => {
    const guard = new ManifestViewerAuthGuard();
    const { executionContext } = context(
      `Bearer ${token({
        sub: 'driver-1',
        roles: ['DRIVER'],
        exp: Math.floor(Date.now() / 1000) + 60,
      })}`,
    );

    expect(() => guard.canActivate(executionContext)).toThrow(
      ForbiddenException,
    );
  });

  it('rejects an expired token', () => {
    const guard = new ManifestViewerAuthGuard();
    const { executionContext } = context(
      `Bearer ${token({
        sub: 'user-1',
        roles: ['BUSINESS'],
        exp: Math.floor(Date.now() / 1000) - 1,
      })}`,
    );

    expect(() => guard.canActivate(executionContext)).toThrow(
      UnauthorizedException,
    );
  });
});
