import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type Redis from 'ioredis';

/**
 * Bộ nhớ đệm Redis cho GET /manifests của từng tài xế (kiểm thử tải 11/11/2026:
 * 200 tài xế hỏi chuyến liên tục, mỗi lần một truy vấn manifest + điểm dừng).
 *
 * Mỗi tài xế có một số thế hệ (`gen`). Mọi thay đổi liên quan tới tài xế (server
 * đẩy sự kiện qua socket, hoặc chính tài xế gửi request ghi) tăng `gen`; dữ liệu
 * lưu dưới khoá có `gen` nên một lần đọc bắt đầu trước khi thay đổi không thể ghi
 * đè dữ liệu cũ vào thế hệ mới. TTL ngắn chỉ là lưới an toàn cho thay đổi không đi
 * qua hai đường trên. Redis lỗi thì đọc thẳng DB như trước.
 */
@Injectable()
export class DriverManifestListCache {
  private readonly logger = new Logger('DriverManifestListCache');
  private readonly ttlSeconds = DriverManifestListCache.readTtl();

  constructor(@Optional() @Inject('REDIS_CLIENT') private readonly redis?: Redis) {}

  private static readTtl(): number {
    const parsed = Number.parseInt(process.env.DRIVER_MANIFEST_LIST_CACHE_TTL_SEC || '', 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 10;
  }

  private static genKey(driverId: string): string {
    return `dispatch:manifests:gen:${driverId}`;
  }

  private static dataKey(driverId: string, gen: string): string {
    return `dispatch:manifests:driver:${driverId}:${gen}`;
  }

  get enabled(): boolean {
    return Boolean(this.redis) && this.ttlSeconds > 0;
  }

  async get<T>(driverId: string, load: () => Promise<T>): Promise<T> {
    if (!this.enabled) return load();
    let gen: string;
    try {
      gen = (await this.redis!.get(DriverManifestListCache.genKey(driverId))) ?? '0';
      const cached = await this.redis!.get(DriverManifestListCache.dataKey(driverId, gen));
      if (cached !== null) return JSON.parse(cached) as T;
    } catch (error: any) {
      this.logger.warn(`Manifest list cache read failed: ${error.message}`);
      return load();
    }
    const fresh = await load();
    this.redis!
      .set(DriverManifestListCache.dataKey(driverId, gen), JSON.stringify(fresh), 'EX', this.ttlSeconds)
      .catch((error: any) => this.logger.warn(`Manifest list cache write failed: ${error.message}`));
    return fresh;
  }

  /** Bỏ dữ liệu đệm của tài xế; lần đọc sau lấy từ DB. Không bao giờ ném lỗi. */
  async invalidate(driverId: string | null | undefined): Promise<void> {
    if (!driverId || !this.enabled) return;
    try {
      const key = DriverManifestListCache.genKey(driverId);
      await this.redis!.multi().incr(key).expire(key, 24 * 3600).exec();
    } catch (error: any) {
      this.logger.warn(`Manifest list cache invalidate failed: ${error.message}`);
    }
  }
}
