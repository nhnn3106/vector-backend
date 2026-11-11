import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, from } from 'rxjs';
import { finalize } from 'rxjs/operators';
import { DriverManifestListCache } from './driver-manifest-list.cache';

/**
 * Tài xế vừa ghi (nhận/từ chối chuyến, cập nhật điểm dừng, ...) thì danh sách
 * chuyến của chính họ phải mới ngay ở lần GET /manifests kế tiếp. Bỏ đệm SAU khi
 * handler chạy xong (kể cả lỗi) để không có lần đọc nào chen vào giữa lấy lại dữ
 * liệu trước khi ghi. `request.driver` do DriverAuthGuard gắn.
 */
@Injectable()
export class DriverManifestListInvalidationInterceptor implements NestInterceptor {
  constructor(private readonly cache: DriverManifestListCache) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest();
    if (!request || request.method === 'GET' || request.method === 'HEAD') {
      return next.handle();
    }
    return next.handle().pipe(
      finalize(() => {
        const driverId: string | undefined = request.driver?.id;
        if (driverId) void from(this.cache.invalidate(driverId)).subscribe();
      }),
    );
  }
}
