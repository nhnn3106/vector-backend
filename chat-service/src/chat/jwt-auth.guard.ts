import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Request } from 'express';

export type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
};

export type AuthenticatedUser = {
  id: string;
  roles: string[];
};

export type AuthenticatedRequest = Request & { user: AuthenticatedUser };

/** Xac thuc chu ky HS256/384/512 thu cong, cung logic voi location-service va dispatcher-service. */
export function verifyAccessToken(token: string): JwtClaims {
  const [encodedHeader, encodedClaims, encodedSignature, ...extra] = token.split('.');
  if (!encodedHeader || !encodedClaims || !encodedSignature || extra.length) {
    throw new UnauthorizedException('Malformed access token.');
  }

  let header: { alg?: string };
  let claims: JwtClaims;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8'));
  } catch {
    throw new UnauthorizedException('Malformed access token.');
  }

  const algorithms: Record<string, string> = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' };
  const digest = header.alg ? algorithms[header.alg] : undefined;
  const secret = process.env.JWT_SECRET;
  if (!digest || !secret || !claims.sub) {
    throw new UnauthorizedException('Invalid access token.');
  }

  const expected = createHmac(digest, secret).update(`${encodedHeader}.${encodedClaims}`).digest();
  const actual = Buffer.from(encodedSignature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new UnauthorizedException('Invalid access token signature.');
  }
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) {
    throw new UnauthorizedException('Access token has expired.');
  }
  return claims;
}

export function extractBearerToken(authorization?: string): string {
  if (authorization?.startsWith('Bearer ')) {
    return authorization.slice(7);
  }
  throw new UnauthorizedException('A Bearer access token is required.');
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request.headers.authorization);
    const claims = verifyAccessToken(token);
    request.user = { id: claims.sub as string, roles: claims.roles ?? [] };
    return true;
  }
}
