import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { Request } from 'express';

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

  protected async resolveDriver(
    userId: string,
  ): Promise<{ id: string; userId: string }> {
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
