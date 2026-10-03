import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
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

const CACHE_KEY = 'demand:buckets';
const CACHE_TTL_SECONDS = 120;
const DEMAND_WINDOW_MS = 5 * 60 * 60_000;
const WAITING_WEIGHT = 2;
const MAX_RADIUS_KM = 30;
const MAX_CELLS = 300;

@Injectable()
export class DemandService {
  private readonly logger = new Logger(DemandService.name);
  private readonly minOrders =
    Number(process.env.DEMAND_MIN_ORDERS) > 0
      ? Number(process.env.DEMAND_MIN_ORDERS)
      : 2;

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

    const drivers = await this.fetchFreshDrivers(lat, lng, radius);
    const cells = scoreCells(cached.buckets, drivers, this.minOrders)
      .filter((cell) => haversineKm(lat, lng, cell.lat, cell.lng) <= radius)
      .slice(0, MAX_CELLS);
    return {
      generatedAt: cached.generatedAt,
      cellSizeDeg: CELL_SIZE_DEG,
      cells,
    };
  }

  private async readCache(): Promise<{
    generatedAt: string;
    buckets: DemandBucket[];
  } | null> {
    const raw = await this.redis.get(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  }

  /** Supply = drivers with a fresh location (Redis GEO) around the viewer. */
  private async fetchFreshDrivers(lat: number, lng: number, radiusKm: number) {
    const locationUrl =
      process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
    const key = process.env.INTERNAL_API_KEY;
    try {
      const response = await fetch(
        `${locationUrl}/api/v1/locations/nearest?longitude=${lng}&latitude=${lat}&radius=${radiusKm}&limit=500`,
        {
          headers: key ? { 'X-Internal-Api-Key': key } : {},
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!response.ok) return [];
      const payload = await response.json();
      return (Array.isArray(payload?.data) ? payload.data : []).map(
        (d: any) => ({
          lat: d.latitude,
          lng: d.longitude,
        }),
      );
    } catch {
      this.logger.warn(
        'Could not load driver supply; heatmap falls back to demand only.',
      );
      return [];
    }
  }
}
