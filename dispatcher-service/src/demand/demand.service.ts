import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Repository } from 'typeorm';
import type Redis from 'ioredis';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { haversineKm } from '../dispatch/geo.util';
import {
  bucketDemand,
  CELL_SIZE_DEG,
  DemandBucket,
  DemandCell,
  scoreCells,
} from './demand-grid.util';

/** cellSizeDeg: cạnh ô lưới (độ) để client vẽ đúng ô vuông quanh tâm lat/lng. */
export type DemandHeatmap = {
  generatedAt: string;
  cellSizeDeg: number;
  cells: DemandCell[];
};

/**
 * Áp lực cung – cầu quanh một điểm lấy hàng, dùng để tính phụ phí báo giá.
 * demandRatio = null khi không đếm được tài xế (location-service lỗi): phía
 * định giá phải coi là "không biết" và không thu phụ phí, chứ không được hiểu
 * thành "0 tài xế" rồi đẩy giá lên kịch trần.
 */
export type DemandPressure = {
  generatedAt: string;
  radiusKm: number;
  windowMinutes: number;
  pendingOrders: number;
  waitingOrders: number;
  onlineDrivers: number | null;
  demandRatio: number | null;
};

const CACHE_KEY = 'demand:buckets';
const CACHE_TTL_SECONDS = 120;
const DEMAND_WINDOW_MS = 5 * 60 * 60_000;
const WAITING_WEIGHT = 2;
const MAX_RADIUS_KM = 30;
const MAX_CELLS = 300;
const PRESSURE_CACHE_MS = 30_000;
const FLEET_PRESSURE_RADIUS_KM = 1000;

const readPositiveNumberEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

@Injectable()
export class DemandService {
  private readonly logger = new Logger(DemandService.name);
  private readonly minOrders = Number(process.env.DEMAND_MIN_ORDERS) > 0
    ? Number(process.env.DEMAND_MIN_ORDERS)
    : 2;
  /** Bán kính quanh điểm lấy dùng để đo cung – cầu cho báo giá. */
  private readonly pressureRadiusKm = readPositiveNumberEnv('DEMAND_PRICING_RADIUS_KM', 3);
  /** Chỉ đếm đơn còn chờ được tạo trong ngần này phút — đơn kẹt lâu hơn là việc của điều phối viên. */
  private readonly pressureWindowMinutes = readPositiveNumberEnv('DEMAND_PRICING_WINDOW_MINUTES', 60);
  private readonly pressureCache = new Map<string, { expiresAt: number; value: DemandPressure }>();
  private fleetPressureCache: {
    expiresAt: number;
    value: { demandRatio: number | null };
  } | null = null;

  constructor(
    @InjectRepository(DispatcherOrder)
    private readonly orderRepo: Repository<DispatcherOrder>,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
  ) {}

  /** Recomputes the demand grid and caches it; the endpoint only reads the cache. */
  @Cron('0 * * * * *')
  async refreshDemand(): Promise<void> {
    try {
      const now = Date.now();
      const orders = await this.orderRepo
        .createQueryBuilder('o')
        .select(['o.pickupLat', 'o.pickupLng', 'o.dispatchStatus'])
        .where('o.pickupLat IS NOT NULL AND o.pickupLng IS NOT NULL')
        .andWhere('o.createdAt >= :cutoff', {
          cutoff: new Date(now - DEMAND_WINDOW_MS),
        })
        .getMany();

      const buckets = bucketDemand(
        orders.map((order) => ({
          lat: order.pickupLat as number,
          lng: order.pickupLng as number,
          weight:
            order.dispatchStatus === 'WAITING_FOR_DRIVER' ? WAITING_WEIGHT : 1,
        })),
      );
      await this.redis.set(
        CACHE_KEY,
        JSON.stringify({ generatedAt: new Date(now).toISOString(), buckets }),
        'EX',
        CACHE_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.error('Demand refresh failed', error as Error);
    }
  }

  async getHeatmap(
    lat: number,
    lng: number,
    radiusKm: number,
  ): Promise<DemandHeatmap> {
    const radius = Math.min(Math.max(radiusKm, 1), MAX_RADIUS_KM);
    let cached = await this.readCache();
    if (!cached) {
      await this.refreshDemand();
      cached = await this.readCache();
    }
    if (!cached)
      return {
        generatedAt: new Date().toISOString(),
        cellSizeDeg: CELL_SIZE_DEG,
        cells: [],
      };

    const drivers = (await this.fetchFreshDrivers(lat, lng, radius)) ?? [];
    const cells = scoreCells(cached.buckets, drivers, this.minOrders)
      .filter((cell) => haversineKm(lat, lng, cell.lat, cell.lng) <= radius)
      .slice(0, MAX_CELLS);
    return {
      generatedAt: cached.generatedAt,
      cellSizeDeg: CELL_SIZE_DEG,
      cells,
    };
  }

  /**
   * demandRatio = (đơn PENDING × 1 + đơn WAITING_FOR_DRIVER × 2) / (tài xế online + 1)
   * trong bán kính quanh điểm lấy. Kết quả cache 30 giây theo ô ~1,1km để báo
   * giá liên tục không dội DB và location-service.
   */
  async getPricingPressure(lat: number, lng: number): Promise<DemandPressure> {
    const key = `${lat.toFixed(2)}:${lng.toFixed(2)}`;
    const now = Date.now();
    const cached = this.pressureCache.get(key);
    if (cached && cached.expiresAt > now) return cached.value;

    const radiusKm = this.pressureRadiusKm;
    const cutoff = new Date(now - this.pressureWindowMinutes * 60_000);
    const orders = await this.orderRepo.find({
      select: { pickupLat: true, pickupLng: true, dispatchStatus: true },
      where: {
        dispatchStatus: In(['PENDING', 'WAITING_FOR_DRIVER']),
        createdAt: MoreThanOrEqual(cutoff),
      },
    });
    let pendingOrders = 0;
    let waitingOrders = 0;
    for (const order of orders) {
      if (order.pickupLat == null || order.pickupLng == null) continue;
      if (haversineKm(lat, lng, order.pickupLat, order.pickupLng) > radiusKm) continue;
      if (order.dispatchStatus === 'WAITING_FOR_DRIVER') waitingOrders += 1;
      else pendingOrders += 1;
    }

    const drivers = await this.fetchFreshDrivers(lat, lng, radiusKm);
    const onlineDrivers = drivers ? drivers.length : null;
    const weightedDemand = pendingOrders + waitingOrders * WAITING_WEIGHT;
    const demandRatio =
      onlineDrivers === null ? null : Number((weightedDemand / (onlineDrivers + 1)).toFixed(3));

    const value: DemandPressure = {
      generatedAt: new Date(now).toISOString(),
      radiusKm,
      windowMinutes: this.pressureWindowMinutes,
      pendingOrders,
      waitingOrders,
      onlineDrivers,
      demandRatio,
    };
    this.pressureCache.set(key, { expiresAt: now + PRESSURE_CACHE_MS, value });
    if (this.pressureCache.size > 2_000) {
      for (const [cacheKey, entry] of this.pressureCache) {
        if (entry.expiresAt <= now) this.pressureCache.delete(cacheKey);
      }
    }
    return value;
  }

  /**
   * Same ratio as getPricingPressure but over the whole fleet: every pending /
   * waiting order in the window against every online driver around their
   * pickup centroid. demandRatio = null when supply is unknown.
   */
  async getFleetPressure(): Promise<{ demandRatio: number | null }> {
    const now = Date.now();
    if (this.fleetPressureCache && this.fleetPressureCache.expiresAt > now) {
      return this.fleetPressureCache.value;
    }
    const cutoff = new Date(now - this.pressureWindowMinutes * 60_000);
    const orders = await this.orderRepo.find({
      select: { pickupLat: true, pickupLng: true, dispatchStatus: true },
      where: {
        dispatchStatus: In(['PENDING', 'WAITING_FOR_DRIVER']),
        createdAt: MoreThanOrEqual(cutoff),
      },
    });
    const located = orders.filter(
      (o) => o.pickupLat != null && o.pickupLng != null,
    );
    let value: { demandRatio: number | null } = { demandRatio: 0 };
    if (located.length > 0) {
      const lat =
        located.reduce((s, o) => s + (o.pickupLat as number), 0) /
        located.length;
      const lng =
        located.reduce((s, o) => s + (o.pickupLng as number), 0) /
        located.length;
      const weightedDemand = located.reduce(
        (s, o) =>
          s + (o.dispatchStatus === 'WAITING_FOR_DRIVER' ? WAITING_WEIGHT : 1),
        0,
      );
      const drivers = await this.fetchFreshDrivers(
        lat,
        lng,
        FLEET_PRESSURE_RADIUS_KM,
      );
      value = {
        demandRatio:
          drivers === null
            ? null
            : Number((weightedDemand / (drivers.length + 1)).toFixed(3)),
      };
    }
    this.fleetPressureCache = { expiresAt: now + PRESSURE_CACHE_MS, value };
    return value;
  }

  private async readCache(): Promise<{ generatedAt: string; buckets: DemandBucket[] } | null> {
    const raw = await this.redis.get(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  }

  /**
   * Supply = drivers with a fresh location (Redis GEO) around the viewer.
   * null = location-service could not be reached (unknown, not zero).
   */
  private async fetchFreshDrivers(
    lat: number,
    lng: number,
    radiusKm: number,
  ): Promise<{ lat: number; lng: number }[] | null> {
    const locationUrl = process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
    const key = process.env.INTERNAL_API_KEY;
    try {
      const response = await fetch(
        `${locationUrl}/api/v1/locations/nearest?longitude=${lng}&latitude=${lat}&radius=${radiusKm}&limit=500`,
        {
          headers: key ? { 'X-Internal-Api-Key': key } : {},
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!response.ok) return null;
      const payload = await response.json();
      return (Array.isArray(payload?.data) ? payload.data : []).map(
        (d: any) => ({
          lat: d.latitude,
          lng: d.longitude,
        }),
      );
    } catch {
      this.logger.warn('Could not load driver supply from location-service.');
      return null;
    }
  }
}
