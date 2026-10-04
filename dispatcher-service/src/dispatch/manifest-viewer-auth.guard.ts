import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { Request } from 'express';
import type { ManifestEtaViewer } from './dto/manifest-eta.dto';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
};

export type ManifestViewerRequest = Request & {
  manifestViewer: ManifestEtaViewer;
};

@Injectable()
export class ManifestViewerAuthGuard implements CanActivate {
  private static readonly ALLOWED_ROLES = new Set([
    'BUSINESS',
    'ROLE_BUSINESS',
    'DISPATCHER',
    'ROLE_DISPATCHER',
    'SUPER_ADMIN',
    'ROLE_SUPER_ADMIN',
  ]);

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<ManifestViewerRequest>();
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice(7)
      : undefined;
    if (!token) {
      throw new UnauthorizedException('A Bearer access token is required.');
    }

    const claims = this.verifyToken(token);
    const roles = Array.isArray(claims.roles) ? claims.roles : [];
    if (!claims.sub) {
      throw new UnauthorizedException('Access token subject is missing.');
    }
    if (
      !roles.some((role) => ManifestViewerAuthGuard.ALLOWED_ROLES.has(role))
    ) {
      throw new ForbiddenException(
        'Only BUSINESS, DISPATCHER, or SUPER_ADMIN accounts can view manifest ETA.',
      );
    }

    request.manifestViewer = { userId: claims.sub, roles };
    return true;
  }

  private verifyToken(token: string): JwtClaims {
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
}
