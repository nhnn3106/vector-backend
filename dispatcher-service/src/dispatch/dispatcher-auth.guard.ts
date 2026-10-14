import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { Request } from 'express';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
};

export type AuthenticatedDispatcherRequest = Request & {
  dispatcher: { userId: string; roles: string[] };
};

/**
 * Chỉ điều phối viên (DISPATCHER) hoặc quản trị tối cao (SUPER_ADMIN) mới được
 * gọi các thao tác gán thủ công. Khác DriverAuthGuard, guard này không tra hồ
 * sơ Fleet — người gán không phải là một tài xế — chỉ cần chữ ký JWT hợp lệ và
 * đúng vai trò. Gateway đã xoá mọi header danh tính giả từ client nên ta tự
 * kiểm chữ ký thay vì tin X-Roles.
 */
@Injectable()
export class DispatcherAuthGuard implements CanActivate {
  private static readonly ALLOWED_ROLES = [
    'DISPATCHER',
    'ROLE_DISPATCHER',
    'SUPER_ADMIN',
    'ROLE_SUPER_ADMIN',
  ];

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedDispatcherRequest>();
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice(7)
      : undefined;
    if (!token) {
      throw new UnauthorizedException('A Bearer access token is required.');
    }

    const claims = this.verifyToken(token);
    if (typeof claims.sub !== 'string' || !claims.sub.trim()) {
      throw new UnauthorizedException('Access token has no valid subject.');
    }
    if (!this.hasDispatcherRole(claims.roles)) {
      throw new ForbiddenException(
        'Only DISPATCHER or SUPER_ADMIN accounts can dispatch.',
      );
    }

    request.dispatcher = { userId: claims.sub, roles: claims.roles || [] };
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

    if (
      !header ||
      typeof header !== 'object' ||
      Array.isArray(header) ||
      !claims ||
      typeof claims !== 'object' ||
      Array.isArray(claims)
    ) {
      throw new UnauthorizedException('Malformed access token.');
    }

    const algorithms: Record<string, string> = {
      HS256: 'sha256',
      HS384: 'sha384',
      HS512: 'sha512',
    };
    const digest =
      typeof header.alg === 'string' ? algorithms[header.alg] : undefined;
    const secret = process.env.JWT_SECRET;
    if (typeof digest !== 'string' || !secret) {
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
    if (
      typeof claims.exp !== 'number' ||
      !Number.isFinite(claims.exp) ||
      claims.exp * 1000 <= Date.now()
    ) {
      throw new UnauthorizedException('Access token has expired.');
    }
    return claims;
  }

  private hasDispatcherRole(roles?: string[]): boolean {
    return (
      Array.isArray(roles) &&
      roles.some((role) => DispatcherAuthGuard.ALLOWED_ROLES.includes(role))
    );
  }
}
