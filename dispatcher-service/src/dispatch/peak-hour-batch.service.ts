import {
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { DemandService } from '../demand/demand.service';
import { DispatchGateway } from './dispatch.gateway';
import { DispatchService } from './dispatch.service';
import type { OrderInputDto } from './dto/dispatch.dto';
import {
  isWithinWindows,
  readPeakHourBatchConfig,
} from './dto/peak-hour-batch.config';
import type { PeakHourBatchConfig } from './dto/peak-hour-batch.config';
import type {
  BatchResult,
  BatchSource,
  BatchState,
  BatchStatusResponse,
  LastBatchSummary,
  TriggerBatchDto,
} from './dto/peak-hour-batch.dto';

export const PEAK_HOUR_BATCH_CONFIG = 'PEAK_HOUR_BATCH_CONFIG';

const STATE_KEY = 'dispatch:peak_batch:state';
const LOCK_KEY = 'dispatch:peak_batch:lock';
const LAST_KEY = 'dispatch:peak_batch:last';
const LAST_TTL_SECONDS = 24 * 60 * 60;

export type InterceptResult = {
  /** Dispatch these through planAutoDispatch now (EXPRESS, or everything off-peak). */
  dispatchNow: OrderInputDto[];
  /** The accumulation window is over: call dispatchDueBatch() after dispatchNow. */
  batchDue: boolean;
};

type ChunkOutcome = {
  manifests: number;
  unassigned: string[];
  vehicles: number;
  usedGlobalVrp: boolean;
};

@Injectable()
export class PeakHourBatchService implements OnModuleInit {
  private readonly logger = new Logger(PeakHourBatchService.name);
  private readonly config: PeakHourBatchConfig;
  /** Overridable clock for tests. */
  now: () => Date = () => new Date();

  constructor(
    @Inject(forwardRef(() => DispatchService))
    private readonly dispatch: DispatchService,
    private readonly demand: DemandService,
    private readonly gateway: DispatchGateway,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    @Optional() @Inject(PEAK_HOUR_BATCH_CONFIG) config?: PeakHourBatchConfig,
  ) {
    if (config) {
      this.config = config;
    } else {
      const read = readPeakHourBatchConfig(process.env);
      if (read.error)
        this.logger.error(
          `Invalid PEAK_HOUR_BATCH_* config, feature disabled: ${read.error}`,
        );
      this.config = read.config;
    }
  }

  /** A DISPATCHING state whose lock expired belongs to a crashed run (E1). */
  async onModuleInit(): Promise<void> {
    if (!this.config.enabled) return;
    const state = await this.loadState();
    if (state?.status === 'DISPATCHING' && !(await this.redis.get(LOCK_KEY))) {
      this.logger.warn(
        `Clearing batch ${state.batchId} left DISPATCHING by a previous process.`,
      );
      await this.clearState();
    }
  }

  async isActive(now = this.now()): Promise<boolean> {
    return (await this.activeSource(now)) !== null;
  }

  /**
   * Called by recoverUnassignedOrders with the orders it just gathered. Never
   * dispatches itself, so the caller can run EXPRESS first and the batch
   * second within one tick.
   */
  async intercept(orders: OrderInputDto[]): Promise<InterceptResult> {
    if (!this.config.enabled) return { dispatchNow: orders, batchDue: false };

    const now = this.now();
    const express = orders.filter((o) => o.serviceType === 'EXPRESS');
    const standard = orders.filter((o) => o.serviceType !== 'EXPRESS');
    let state = await this.loadState();

    if (state?.status === 'DISPATCHING')
      return { dispatchNow: express, batchDue: false };

    if (!state) {
      const source = await this.activeSource(now);
      if (!source) return { dispatchNow: orders, batchDue: false };
      if (standard.length === 0)
        return { dispatchNow: express, batchDue: false };
      state = this.openWindow(now, source);
    }

    state.accumulatedOrders = standard.length;
    await this.saveState(state);
    this.gateway.emitBatchAccumulating({
      batchId: state.batchId,
      windowClosesAt: state.windowClosesAt,
      accumulatedOrders: state.accumulatedOrders,
    });
    this.logger.log(`Batch accumulating: ${standard.length} orders queued.`);

    return { dispatchNow: express, batchDue: this.shouldClose(state, now) };
  }

  /** Run the accumulated batch if one is open. Returns null when nothing ran. */
  async dispatchDueBatch(): Promise<BatchResult | null> {
    const state = await this.loadState();
    if (!state || state.status !== 'ACCUMULATING') return null;
    return this.runBatch(state, {});
  }

  async triggerManual(dto: TriggerBatchDto): Promise<BatchResult> {
    const now = this.now();
    const state = (await this.loadState()) ?? this.newState(now, 'MANUAL');
    if (state.status === 'DISPATCHING') {
      throw new ConflictException('A batch dispatch is already running.');
    }
    this.logger.log(`Manual batch trigger: ${dto.reason}`);
    const result = await this.runBatch(state, {
      maxOrders: dto.maxOrders,
      manual: true,
    });
    if (!result)
      throw new ConflictException('A batch dispatch is already running.');
    return result;
  }

  async getStatus(): Promise<BatchStatusResponse> {
    const now = this.now();
    const [active, state, lastRaw] = await Promise.all([
      this.config.enabled ? this.isActive(now) : Promise.resolve(false),
      this.loadState(),
      this.redis.get(LAST_KEY),
    ]);
    return {
      mode: active ? 'PEAK_BATCH' : 'GREEDY_SEQUENTIAL',
      isPeakHour:
        this.config.enabled && isWithinWindows(now, this.config.windows),
      currentBatch: state
        ? {
            batchId: state.batchId,
            status: state.status,
            accumulatedOrders: state.accumulatedOrders,
            windowOpensAt: state.windowOpensAt,
            windowClosesAt: state.windowClosesAt,
            nextDispatchAt: state.windowClosesAt,
          }
        : null,
      lastBatch: lastRaw ? (JSON.parse(lastRaw) as LastBatchSummary) : null,
    };
  }

  private async activeSource(now: Date): Promise<BatchSource | null> {
    if (!this.config.enabled) return null;
    if (isWithinWindows(now, this.config.windows)) return 'TIME_WINDOW';
    if (!this.config.useDemandPressure) return null;
    try {
      const { demandRatio } = await this.demand.getFleetPressure();
      return demandRatio !== null &&
        demandRatio >= this.config.demandPressureThreshold
        ? 'DEMAND_PRESSURE'
        : null;
    } catch (error) {
      this.logger.warn(
        `Fleet pressure unavailable, staying greedy: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** Window over, batch full, or the time window that opened it has ended (17a). Pressure drops never close early (E9). */
  private shouldClose(state: BatchState, now: Date): boolean {
    if (now.getTime() >= Date.parse(state.windowClosesAt)) return true;
    if (state.accumulatedOrders >= this.config.maxOrdersPerBatch) return true;
    return (
      state.source === 'TIME_WINDOW' &&
      !isWithinWindows(now, this.config.windows)
    );
  }

  private newState(now: Date, source: BatchSource): BatchState {
    return {
      batchId: randomUUID(),
      status: 'ACCUMULATING',
      source,
      windowOpensAt: now.toISOString(),
      windowClosesAt: new Date(
        now.getTime() + this.config.accumulationWindowSeconds * 1000,
      ).toISOString(),
      accumulatedOrders: 0,
    };
  }

  private openWindow(now: Date, source: BatchSource): BatchState {
    const state = this.newState(now, source);
    this.logger.log(
      `Opening peak batch ${state.batchId} (${source}) until ${state.windowClosesAt}.`,
    );
    return state;
  }

  private async runBatch(
    state: BatchState,
    opts: { maxOrders?: number; manual?: boolean },
  ): Promise<BatchResult | null> {
    const lockTtl = Math.ceil(this.config.vrpBatchTimeoutMs / 1000) + 60;
    if (!(await this.acquireLock(lockTtl))) {
      if (opts.manual)
        throw new ConflictException('A batch dispatch is already running.');
      return null;
    }
    const startedAt = Date.now();
    const maxPerBatch = opts.maxOrders ?? this.config.maxOrdersPerBatch;
    let ordersIncluded = 0;
    const outcomes: ChunkOutcome[] = [];
    try {
      await this.saveState({ ...state, status: 'DISPATCHING' });
      const orders = (await this.dispatch.listDispatchableOrders()).filter(
        (o) => o.serviceType !== 'EXPRESS',
      );
      ordersIncluded = orders.length;
      this.gateway.emitBatchDispatching({
        batchId: state.batchId,
        totalOrders: orders.length,
        totalVehicles: null,
      });

      if (orders.length > 0 && orders.length < this.config.minOrdersForBatch) {
        this.logger.log('Batch too small, falling back to greedy dispatch.');
        outcomes.push(await this.greedy(orders));
      } else {
        for (const chunk of this.chunk(orders, maxPerBatch)) {
          outcomes.push(...(await this.dispatchChunk(chunk, state.batchId)));
        }
      }
    } finally {
      await this.clearState();
      await this.releaseLock();
    }

    const result: BatchResult = {
      batchId: state.batchId,
      ordersIncluded,
      vehiclesConsidered: Math.max(0, ...outcomes.map((o) => o.vehicles)),
      manifestsCreated: outcomes.reduce((sum, o) => sum + o.manifests, 0),
      unassignedOrderIds: outcomes.flatMap((o) => o.unassigned),
      durationMs: Date.now() - startedAt,
      strategy: outcomes.some((o) => o.usedGlobalVrp)
        ? 'GLOBAL_VRP'
        : 'GREEDY_FALLBACK',
    };
    await this.finish(result);
    return result;
  }

  /** Global VRP; on failure halve by pickup cluster and retry once; then greedy (E3). */
  private async dispatchChunk(
    chunk: OrderInputDto[],
    batchId: string,
  ): Promise<ChunkOutcome[]> {
    try {
      return await this.globalVrp(chunk);
    } catch (error) {
      this.logger.warn(
        `Batch ${batchId}: global VRP failed for ${chunk.length} orders (${(error as Error).message}); splitting.`,
      );
    }
    const outcomes: ChunkOutcome[] = [];
    for (const half of this.halve(chunk)) {
      try {
        outcomes.push(...(await this.globalVrp(half)));
      } catch (error) {
        this.logger.warn(
          `Batch ${batchId}: half-batch VRP failed (${(error as Error).message}); greedy fallback.`,
        );
        outcomes.push(await this.greedy(half));
      }
    }
    return outcomes;
  }

  private async globalVrp(orders: OrderInputDto[]): Promise<ChunkOutcome[]> {
    const planned = await this.dispatch.planGlobalBatch(orders, {
      timeoutMs: this.config.vrpBatchTimeoutMs,
    });
    const outcomes: ChunkOutcome[] = [
      {
        manifests: planned.manifests.length,
        unassigned: planned.unassignedOrderIds,
        vehicles: planned.vehiclesConsidered,
        usedGlobalVrp: true,
      },
    ];
    if (planned.deferredOrders.length > 0)
      outcomes.push(await this.greedy(planned.deferredOrders));
    return outcomes;
  }

  private async greedy(orders: OrderInputDto[]): Promise<ChunkOutcome> {
    const result: { manifests?: unknown[]; unassignedOrderIds?: string[] } =
      await this.dispatch.planAutoDispatch({ orders });
    return {
      manifests: result.manifests?.length ?? 0,
      unassigned: result.unassignedOrderIds ?? [],
      vehicles: 0,
      usedGlobalVrp: false,
    };
  }

  /** Pack pickup clusters into chunks of at most `max`; an oversized cluster is sliced (9d). */
  private chunk(orders: OrderInputDto[], max: number): OrderInputDto[][] {
    if (orders.length === 0) return [];
    if (orders.length <= max) return [orders];
    const chunks: OrderInputDto[][] = [];
    let current: OrderInputDto[] = [];
    for (const cluster of this.dispatch.clusterOrdersForBatch(orders)) {
      for (let i = 0; i < cluster.length; i += max) {
        const piece = cluster.slice(i, i + max);
        if (current.length + piece.length > max) {
          chunks.push(current);
          current = [];
        }
        current.push(...piece);
      }
    }
    if (current.length) chunks.push(current);
    return chunks;
  }

  private halve(orders: OrderInputDto[]): OrderInputDto[][] {
    if (orders.length < 2) return [orders];
    const clusters = this.dispatch.clusterOrdersForBatch(orders);
    const first: OrderInputDto[] = [];
    const second: OrderInputDto[] = [];
    for (const cluster of clusters) {
      (first.length <= second.length ? first : second).push(...cluster);
    }
    if (second.length === 0) {
      const mid = Math.ceil(orders.length / 2);
      return [orders.slice(0, mid), orders.slice(mid)];
    }
    return [first, second];
  }

  private async finish(result: BatchResult): Promise<void> {
    const ordersDispatched =
      result.ordersIncluded - result.unassignedOrderIds.length;
    const summary: LastBatchSummary = {
      batchId: result.batchId,
      completedAt: this.now().toISOString(),
      ordersDispatched,
      manifestsCreated: result.manifestsCreated,
      unassignedCount: result.unassignedOrderIds.length,
      durationMs: result.durationMs,
    };
    await this.redis.set(
      LAST_KEY,
      JSON.stringify(summary),
      'EX',
      LAST_TTL_SECONDS,
    );
    this.gateway.emitBatchCompleted({
      batchId: result.batchId,
      manifestsCreated: result.manifestsCreated,
      ordersDispatched,
      unassignedCount: summary.unassignedCount,
      durationMs: result.durationMs,
    });
    this.logger.log(
      JSON.stringify({
        event: 'peak_batch_completed',
        batchId: result.batchId,
        ordersCount: result.ordersIncluded,
        vehiclesCount: result.vehiclesConsidered,
        vrpDurationMs: result.durationMs,
        manifestsCreated: result.manifestsCreated,
        unassignedCount: summary.unassignedCount,
        strategy: result.strategy,
      }),
    );
  }

  private async acquireLock(ttlSeconds: number): Promise<boolean> {
    return (
      (await this.redis.set(LOCK_KEY, '1', 'EX', ttlSeconds, 'NX')) === 'OK'
    );
  }

  private async releaseLock(): Promise<void> {
    await this.redis.del(LOCK_KEY);
  }

  private async loadState(): Promise<BatchState | null> {
    const raw = await this.redis.get(STATE_KEY);
    return raw ? (JSON.parse(raw) as BatchState) : null;
  }

  private async saveState(state: BatchState): Promise<void> {
    await this.redis.set(
      STATE_KEY,
      JSON.stringify(state),
      'EX',
      this.config.accumulationWindowSeconds + 300,
    );
  }

  private async clearState(): Promise<void> {
    await this.redis.del(STATE_KEY);
  }
}
