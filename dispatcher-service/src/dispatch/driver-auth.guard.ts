import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { Request } from 'express';
import type Redis from 'ioredis';

type DriverIdentity = { id: string; userId: string };

/**
 * userId (IAM) -> hồ sơ tài xế (fleet) không bao giờ đổi, nhưng trước đây MỌI
 * request của tài xế (hỏi chuyến, nhận chuyến, cập nhật điểm dừng) đều gọi HTTP
 * sang fleet-service để tra (kiểm thử tải 11/11/2026: 200 tài xế hỏi chuyến liên
 * tục). Giờ nhớ trong tiến trình + Redis. Chỉ nhớ kết quả tra được; tài khoản bị
 * khoá/thu hồi vẫn bị chặn ở token (iam) chứ không ở bước tra này.
 */
const DRIVER_CACHE_TTL_SECONDS = Math.max(
  0,
  Number.parseInt(process.env.DRIVER_IDENTITY_CACHE_TTL_SEC || '', 10) || 600,
);
const DRIVER_CACHE_PREFIX = 'dispatch:driver-of-user:';
const MAX_LOCAL_ENTRIES = 5_000;
const localDriverCache = new Map<string, { driver: DriverIdentity; expiresAt: number }>();

/** Chỉ dùng trong test. */
export function clearDriverIdentityCache(): void {
  localDriverCache.clear();
}

export type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
};

export type AuthenticatedDriverRequest = Request & {
  driver: { id: string; userId: string };
};

@Injectable()
export class DriverAuthGuard implements CanActivate {
  private readonly cacheLogger = new Logger('DriverAuthGuard');

  constructor(
    @Optional() @Inject('REDIS_CLIENT') private readonly redis?: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedDriverRequest>();
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice(7)
      : undefined;
    if (!token) {
      throw new UnauthorizedException('A Bearer access token is required.');
    }

    const claims = this.verifyToken(token);
    if (!claims.sub || !this.hasDriverRole(claims.roles)) {
      throw new ForbiddenException(
        'Only DRIVER accounts can perform manifest operations.',
      );
    }

    const driver = await this.resolveDriver(claims.sub);
    request.driver = driver;
    return true;
  }

  protected verifyToken(token: string): JwtClaims {
    const [encodedHeader, encodedClaims, encodedSignature, ...extra] =
      token.split('.');
    if (!encodedHeader || !encodedClaims || !encodedSignature || extra.length) {
      throw new UnauthorizedException('Malformed access token.');
    }

    let header: { alg?: string };
    let claims: JwtClaims;
    try {
      header = JSON.parse(
        Buffer.from(encodedHeader, 'base64url').toString('utf8'),
      );
      claims = JSON.parse(
        Buffer.from(encodedClaims, 'base64url').toString('utf8'),
      );
    } catch {
      throw new UnauthorizedException('Malformed access token.');
    }

    const algorithms: Record<string, string> = {
      HS256: 'sha256',
      HS384: 'sha384',
      HS512: 'sha512',
    };
    const digest = header.alg ? algorithms[header.alg] : undefined;
    const secret = process.env.JWT_SECRET;
    if (!digest || !secret) {
      throw new UnauthorizedException(
        'Access-token verification is not configured.',
      );
    }

    const expected = createHmac(digest, secret)
      .update(`${encodedHeader}.${encodedClaims}`)
      .digest();
    const actual = Buffer.from(encodedSignature, 'base64url');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new UnauthorizedException('Invalid access token signature.');
    }
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) {
      throw new UnauthorizedException('Access token has expired.');
    }
    return claims;
  }

  protected hasDriverRole(roles?: string[]): boolean {
    return (
      Array.isArray(roles) &&
      roles.some((role) => role === 'DRIVER' || role === 'ROLE_DRIVER')
    );
  }

  protected async resolveDriver(userId: string): Promise<DriverIdentity> {
    if (DRIVER_CACHE_TTL_SECONDS === 0) return this.fetchDriver(userId);
    const now = Date.now();
    const local = localDriverCache.get(userId);
    if (local && local.expiresAt > now) return local.driver;

    const key = DRIVER_CACHE_PREFIX + userId;
    try {
      const cached = this.redis ? await this.redis.get(key) : null;
      if (cached) {
        const driver = JSON.parse(cached) as DriverIdentity;
        if (driver?.id && driver.userId === userId) {
          this.rememberLocally(userId, driver, now);
          return driver;
        }
      }
    } catch (error: any) {
      this.cacheLogger.warn(`Driver identity cache read failed: ${error.message}`);
    }

    const driver = await this.fetchDriver(userId);
    this.rememberLocally(userId, driver, now);
    if (this.redis) {
      this.redis
        .set(key, JSON.stringify(driver), 'EX', DRIVER_CACHE_TTL_SECONDS)
        .catch((error: any) =>
          this.cacheLogger.warn(`Driver identity cache write failed: ${error.message}`),
        );
    }
    return driver;
  }

  private rememberLocally(userId: string, driver: DriverIdentity, now: number): void {
    if (localDriverCache.size >= MAX_LOCAL_ENTRIES) localDriverCache.clear();
    localDriverCache.set(userId, {
      driver,
      expiresAt: now + DRIVER_CACHE_TTL_SECONDS * 1000,
    });
  }

  private async fetchDriver(userId: string): Promise<DriverIdentity> {
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    const internalApiKey = process.env.INTERNAL_API_KEY;
    let response: Response;
    try {
      response = await fetch(
        `${fleetUrl}/api/v1/drivers/user/${encodeURIComponent(userId)}`,
        {
          // Fleet requires authentication; this is a service-to-service call.
          headers: internalApiKey
            ? { 'X-Internal-Api-Key': internalApiKey }
            : {},
          signal: AbortSignal.timeout(5_000),
        },
      );
    } catch {
      throw new ServiceUnavailableException(
        'Cannot verify the authenticated driver.',
      );
    }

    if (response.status === 404) {
      throw new ForbiddenException(
        'No Fleet driver profile is linked to this account.',
      );
    }
    if (!response.ok) {
      throw new ServiceUnavailableException(
        'Cannot verify the authenticated driver.',
      );
    }

    const payload = (await response.json()) as {
      id?: string;
      userId?: string;
      data?: { id?: string; userId?: string };
    };
    const driver = payload.data ?? payload;
    if (!driver.id || driver.userId !== userId) {
      throw new UnauthorizedException(
        'Fleet driver identity does not match the access token.',
      );
    }
    return { id: driver.id, userId: driver.userId };
  }
}
