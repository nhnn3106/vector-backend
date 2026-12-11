import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Logger,
  NotFoundException,
  Param,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AdminLogsService,
  LogViewerNotConfiguredError,
  MAX_TAIL,
  UnknownServiceError,
  type LogLevel,
} from './admin-logs.service';

const LEVELS: LogLevel[] = ['ERROR', 'WARN', 'INFO', 'DEBUG', 'OTHER'];
const MAX_SINCE_MINUTES = 7 * 24 * 60;

/**
 * Đọc log container của hệ thống cho trang /admin/logs.
 *
 * Không có service phía sau: gateway tự trả lời (ProxyMiddleware để lọt
 * `/api/v1/admin/logs`). Danh tính lấy từ `x-roles` do AuthMiddleware đặt sau
 * khi kiểm chữ ký JWT — header client tự gửi đã bị xoá ở đó.
 */
@Controller('api/v1/admin/logs')
export class AdminLogsController {
  private readonly logger = new Logger(AdminLogsController.name);

  constructor(private readonly logs: AdminLogsService) {}

  @Get()
  async services(
    @Headers('x-roles') roles?: string,
    @Headers('x-user-id') userId?: string,
  ) {
    this.requireSuperAdmin(roles);
    return { services: await this.run(() => this.logs.listServices(), userId) };
  }

  @Get(':service')
  async read(
    @Param('service') service: string,
    @Query('tail') tail?: string,
    @Query('sinceMinutes') sinceMinutes?: string,
    @Query('level') level?: string,
    @Query('q') search?: string,
    @Headers('x-roles') roles?: string,
    @Headers('x-user-id') userId?: string,
  ) {
    this.requireSuperAdmin(roles);
    const levels = (level ?? '')
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean);
    if (levels.some((value) => !LEVELS.includes(value as LogLevel))) {
      throw new BadRequestException(`level chỉ nhận: ${LEVELS.join(', ')}`);
    }
    const query = {
      tail: clampInt(tail, 300, 1, MAX_TAIL),
      sinceMinutes: sinceMinutes
        ? clampInt(sinceMinutes, 60, 1, MAX_SINCE_MINUTES)
        : undefined,
      levels: levels as LogLevel[],
      search: search?.trim().slice(0, 200) || undefined,
    };
    this.logger.log(
      `Admin ${userId ?? '?'} đọc log ${service} (tail=${query.tail}, since=${query.sinceMinutes ?? '-'})`,
    );
    return this.run(() => this.logs.readLogs(service, query), userId);
  }

  private requireSuperAdmin(roles?: string) {
    const list = (roles ?? '').split(',').map((role) => role.trim());
    if (!list.includes('SUPER_ADMIN') && !list.includes('ROLE_SUPER_ADMIN')) {
      throw new ForbiddenException('Chỉ quản trị viên được xem log hệ thống.');
    }
  }

  private async run<T>(action: () => Promise<T>, userId?: string): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof UnknownServiceError) {
        throw new NotFoundException(
          `Không có service "${error.message}" để xem log.`,
        );
      }
      if (error instanceof LogViewerNotConfiguredError) {
        throw new ServiceUnavailableException(
          'Gateway chưa cấu hình DOCKER_API_URL để đọc log.',
        );
      }
      this.logger.error(
        `Đọc log thất bại (admin ${userId ?? '?'}): ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'Không đọc được log từ Docker, thử lại sau.',
      );
    }
  }
}

function clampInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
