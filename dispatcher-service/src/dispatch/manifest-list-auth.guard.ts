import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { DriverAuthGuard } from './driver-auth.guard';

/** Ai đang xem danh sách chuyến: quản trị viên thấy tất cả, tài xế chỉ thấy phần của mình. */
export type ManifestListViewer =
  | { kind: 'ADMIN'; userId: string }
  | { kind: 'DRIVER'; userId: string; driverId: string };

export type ManifestListRequest = Request & { manifestListViewer: ManifestListViewer };

/**
 * GET /manifests trước đây không kiểm quyền: token tài xế đọc được chuyến của mọi
 * tài xế (điểm dừng, tên, SĐT người nhận) vì app chỉ lọc ở phía client. Guard
 * này cho SUPER_ADMIN xem toàn bộ, tài xế chỉ được phần do service lọc theo
 * driverId, còn mọi vai trò khác bị 403.
 */
@Injectable()
export class ManifestListAuthGuard extends DriverAuthGuard {
  private static readonly ADMIN_ROLES = new Set(['SUPER_ADMIN', 'ROLE_SUPER_ADMIN']);

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ManifestListRequest>();
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!token) {
      throw new UnauthorizedException('A Bearer access token is required.');
    }
    const claims = this.verifyToken(token);
    if (typeof claims.sub !== 'string' || !claims.sub.trim()) {
      throw new UnauthorizedException('Access token has no valid subject.');
    }
    const roles = Array.isArray(claims.roles) ? claims.roles : [];
    if (roles.some((role) => ManifestListAuthGuard.ADMIN_ROLES.has(role))) {
      request.manifestListViewer = { kind: 'ADMIN', userId: claims.sub };
      return true;
    }
    if (this.hasDriverRole(roles)) {
      const driver = await this.resolveDriver(claims.sub);
      request.manifestListViewer = { kind: 'DRIVER', userId: claims.sub, driverId: driver.id };
      return true;
    }
    throw new ForbiddenException('Only SUPER_ADMIN or DRIVER accounts can list manifests.');
  }
}
