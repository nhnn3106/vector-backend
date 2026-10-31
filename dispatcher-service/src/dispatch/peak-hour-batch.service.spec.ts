jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { ConflictException } from '@nestjs/common';
import type Redis from 'ioredis';
import type { DemandService } from '../demand/demand.service';
import type { Manifest } from '../entities/manifest.entity';
import type { DispatchGateway } from './dispatch.gateway';
import type { DispatchService } from './dispatch.service';
import type { OrderInputDto } from './dto/dispatch.dto';
import { PeakHourBatchService } from './peak-hour-batch.service';
import { readPeakHourBatchConfig } from './dto/peak-hour-batch.config';
import type { PeakHourBatchConfig } from './dto/peak-hour-batch.config';

class FakeRedis {
  store = new Map<string, string>();
  get(key: string) {
    return Promise.resolve(this.store.get(key) ?? null);
  }
  set(key: string, value: string, ...args: Array<string | number>) {
    if (args.includes('NX') && this.store.has(key))
      return Promise.resolve(null);
    this.store.set(key, value);
    return Promise.resolve('OK');
  }
  del(key: string) {
    this.store.delete(key);
    return Promise.resolve(1);
  }
}

type GlobalPlan = Awaited<ReturnType<DispatchService['planGlobalBatch']>>;
type GreedyPlan = { manifests: unknown[]; unassignedOrderIds: string[] };
type DispatchMock = {
  listDispatchableOrders: jest.Mock<Promise<OrderInputDto[]>, []>;
  clusterOrdersForBatch: jest.Mock<OrderInputDto[][], [OrderInputDto[]]>;
  planGlobalBatch: jest.Mock<
    Promise<GlobalPlan>,
    [OrderInputDto[], { timeoutMs: number }]
  >;
  planAutoDispatch: jest.Mock<
    Promise<GreedyPlan>,
    [{ orders: OrderInputDto[] }]
  >;
};
type DemandMock = {
  getFleetPressure: jest.Mock<Promise<{ demandRatio: number | null }>, []>;
};
type GatewayMock = {
  emitBatchAccumulating: jest.Mock<void, [unknown]>;
  emitBatchDispatching: jest.Mock<void, [unknown]>;
  emitBatchCompleted: jest.Mock<void, [unknown]>;
};

// hh:mm on 2026-10-25 in Asia/Ho_Chi_Minh (UTC+7).
const vn = (hh: number, mm = 0, ss = 0) =>
  new Date(Date.UTC(2026, 9, 25, hh - 7, mm, ss));

const order = (
  id: string,
  serviceType: 'STANDARD' | 'EXPRESS' = 'STANDARD',
  lat = 10.8,
): OrderInputDto => ({
  orderId: id,
  serviceType,
  pickup: { lat, lng: 106.7 },
  delivery: { lat: 10.7, lng: 106.6 },
});
const many = (n: number, prefix = 's') =>
  Array.from({ length: n }, (_, i) => order(`${prefix}${i}`));
const atLat = (orders: OrderInputDto[], lat: number) =>
  orders.map((o) => ({ ...o, pickup: { lat, lng: 106.7 } }));
const manifest = (id: string) => ({ id }) as unknown as Manifest;
const plan = (overrides: Partial<GlobalPlan> = {}): GlobalPlan => ({
  manifests: [],
  unassignedOrderIds: [],
  vehiclesConsidered: 2,
  deferredOrders: [],
  ...overrides,
});

describe('peak-hour-batch-dispatch PeakHourBatchService', () => {
  let redis: FakeRedis;
  let dispatch: DispatchMock;
  let demand: DemandMock;
  let gateway: GatewayMock;
  let clock: Date;

  const build = (overrides: Partial<PeakHourBatchConfig> = {}) => {
    const config = {
      ...readPeakHourBatchConfig({}).config,
      enabled: true,
      accumulationWindowSeconds: 60,
      minOrdersForBatch: 5,
      maxOrdersPerBatch: 20,
      ...overrides,
    };
    const service = new PeakHourBatchService(
      dispatch as unknown as DispatchService,
      demand as unknown as DemandService,
      gateway as unknown as DispatchGateway,
      redis as unknown as Redis,
      config,
    );
    service.now = () => clock;
    return service;
  };

  beforeEach(() => {
    redis = new FakeRedis();
    clock = vn(11, 30);
    dispatch = {
      listDispatchableOrders: jest.fn(() => Promise.resolve([])),
      clusterOrdersForBatch: jest.fn((orders) => {
        const byLat = new Map<number, OrderInputDto[]>();
        for (const o of orders)
          byLat.set(o.pickup.lat, [...(byLat.get(o.pickup.lat) ?? []), o]);
        return [...byLat.values()];
      }),
      planGlobalBatch: jest.fn<
        Promise<GlobalPlan>,
        [OrderInputDto[], { timeoutMs: number }]
      >((orders) =>
        Promise.resolve(
          plan({
            manifests: orders.map((o) => manifest(`m-${o.orderId}`)),
            vehiclesConsidered: 8,
          }),
        ),
      ),
      planAutoDispatch: jest.fn(({ orders }) =>
        Promise.resolve({
          manifests: orders.map((o) => ({ id: `g-${o.orderId}` })),
          unassignedOrderIds: [],
        }),
      ),
    };
    demand = {
      getFleetPressure: jest.fn(() => Promise.resolve({ demandRatio: 0 })),
    };
    gateway = {
      emitBatchAccumulating: jest.fn<void, [unknown]>(),
      emitBatchDispatching: jest.fn<void, [unknown]>(),
      emitBatchCompleted: jest.fn<void, [unknown]>(),
    };
  });

  const globalChunks = () =>
    dispatch.planGlobalBatch.mock.calls.map(([chunk]) => chunk);

  /** One recoverUnassignedOrders tick: intercept, then run the batch if due. */
  const tick = async (
    service: PeakHourBatchService,
    orders: OrderInputDto[],
  ) => {
    dispatch.listDispatchableOrders.mockResolvedValue(orders);
    const result = await service.intercept(orders);
    const batch = result.batchDue ? await service.dispatchDueBatch() : null;
    return { ...result, batch };
  };

  it('T1: accumulates during peak, then runs one global VRP for the whole batch', async () => {
    const service = build();
    const orders = many(15);

    const first = await tick(service, orders);
    expect(first).toEqual({ dispatchNow: [], batchDue: false, batch: null });
    expect(gateway.emitBatchAccumulating).toHaveBeenCalledWith(
      expect.objectContaining({ accumulatedOrders: 15 }),
    );

    clock = vn(11, 31, 0);
    const second = await tick(service, orders);
    expect(dispatch.planGlobalBatch).toHaveBeenCalledTimes(1);
    expect(dispatch.planGlobalBatch.mock.calls[0][0]).toHaveLength(15);
    expect(dispatch.planGlobalBatch.mock.calls[0][1]).toEqual({
      timeoutMs: 60000,
    });
    expect(second.batch).toMatchObject({
      ordersIncluded: 15,
      manifestsCreated: 15,
      strategy: 'GLOBAL_VRP',
    });
    expect(gateway.emitBatchDispatching).toHaveBeenCalled();
    expect(gateway.emitBatchCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ manifestsCreated: 15, ordersDispatched: 15 }),
    );
    expect(redis.store.has('dispatch:peak_batch:state')).toBe(false);
    expect(redis.store.has('dispatch:peak_batch:lock')).toBe(false);
  });

  it('T2: off-peak passes every order straight through', async () => {
    clock = vn(15, 0);
    const service = build();
    const orders = many(5);
    await expect(service.intercept(orders)).resolves.toEqual({
      dispatchNow: orders,
      batchDue: false,
    });
    expect(redis.store.size).toBe(0);
  });

  it('feature disabled passes everything through even at peak', async () => {
    const service = build({ enabled: false });
    const orders = many(5);
    await expect(service.intercept(orders)).resolves.toEqual({
      dispatchNow: orders,
      batchDue: false,
    });
    expect(demand.getFleetPressure).not.toHaveBeenCalled();
  });

  it('T3/E4: EXPRESS is dispatched now, STANDARD waits and the batch never includes EXPRESS', async () => {
    const service = build();
    const express = order('e1', 'EXPRESS');
    const orders = [...many(3), express];

    const first = await tick(service, orders);
    expect(first.dispatchNow).toEqual([express]);

    clock = vn(11, 31, 0);
    await tick(service, many(6).concat(express));
    expect(globalChunks()[0].map((o) => o.orderId)).not.toContain('e1');
  });

  it('T4/Q5: reaching maxOrdersPerBatch closes early and splits into sub-batches in the same run', async () => {
    const service = build({ maxOrdersPerBatch: 20 });
    const orders = [
      ...atLat(many(15, 'a'), 10.8),
      ...atLat(many(10, 'b'), 10.9),
    ];

    const result = await tick(service, orders);
    expect(result.batchDue).toBe(true);
    expect(globalChunks().length).toBeGreaterThanOrEqual(2);
    for (const chunk of globalChunks())
      expect(chunk.length).toBeLessThanOrEqual(20);
    const all = globalChunks().flatMap((chunk) => chunk.map((o) => o.orderId));
    expect(new Set(all).size).toBe(25);
  });

  it('T5/E3: global VRP fails → halves fail → greedy for each half', async () => {
    const service = build();
    dispatch.planGlobalBatch.mockRejectedValue(new Error('timeout'));
    const orders = [...many(4, 'a'), ...atLat(many(4, 'b'), 10.9)];

    await tick(service, orders);
    clock = vn(11, 31, 0);
    const { batch } = await tick(service, orders);

    expect(dispatch.planGlobalBatch).toHaveBeenCalledTimes(3);
    expect(dispatch.planAutoDispatch).toHaveBeenCalledTimes(2);
    expect(batch).toMatchObject({
      strategy: 'GREEDY_FALLBACK',
      manifestsCreated: 8,
    });
  });

  it('E3: a half that succeeds keeps GLOBAL_VRP, the other half goes greedy', async () => {
    const service = build();
    dispatch.planGlobalBatch
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(
        plan({ manifests: [manifest('m')], vehiclesConsidered: 3 }),
      )
      .mockRejectedValueOnce(new Error('timeout'));
    const orders = [...many(3, 'a'), ...atLat(many(3, 'b'), 10.9)];

    await tick(service, orders);
    clock = vn(11, 31, 0);
    const { batch } = await tick(service, orders);
    expect(dispatch.planAutoDispatch).toHaveBeenCalledTimes(1);
    expect(batch?.strategy).toBe('GLOBAL_VRP');
  });

  it('deferred orders (recently declined) go through planAutoDispatch', async () => {
    const service = build({ minOrdersForBatch: 2 });
    const declined = order('d1');
    dispatch.planGlobalBatch.mockResolvedValue(
      plan({ deferredOrders: [declined] }),
    );
    dispatch.listDispatchableOrders.mockResolvedValue([order('a'), declined]);
    await service.triggerManual({ reason: 'test' });
    expect(dispatch.planAutoDispatch).toHaveBeenCalledWith({
      orders: [declined],
    });
  });

  it('T6: manual trigger runs immediately, even off-peak', async () => {
    clock = vn(15, 0);
    const service = build();
    dispatch.listDispatchableOrders.mockResolvedValue(many(6));
    const result = await service.triggerManual({
      reason: 'manual_peak_override',
    });
    expect(result).toMatchObject({
      ordersIncluded: 6,
      strategy: 'GLOBAL_VRP',
      vehiclesConsidered: 8,
    });
  });

  it('manual trigger honours maxOrders', async () => {
    const service = build({ maxOrdersPerBatch: 200 });
    dispatch.listDispatchableOrders.mockResolvedValue([
      ...many(6, 'a'),
      ...atLat(many(6, 'b'), 10.9),
    ]);
    await service.triggerManual({ reason: 'x', maxOrders: 6 });
    expect(dispatch.planGlobalBatch).toHaveBeenCalledTimes(2);
  });

  it('T7/E7: manual trigger while another batch holds the lock → 409', async () => {
    const service = build();
    redis.store.set('dispatch:peak_batch:lock', '1');
    await expect(service.triggerManual({ reason: 'x' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('T7: manual trigger while state is DISPATCHING → 409', async () => {
    const service = build();
    redis.store.set(
      'dispatch:peak_batch:state',
      JSON.stringify({ batchId: 'b', status: 'DISPATCHING' }),
    );
    await expect(service.triggerManual({ reason: 'x' })).rejects.toThrow(
      'A batch dispatch is already running.',
    );
  });

  it('E7: a cron tick while another instance dispatches only releases EXPRESS', async () => {
    const service = build();
    redis.store.set(
      'dispatch:peak_batch:state',
      JSON.stringify({ batchId: 'b', status: 'DISPATCHING' }),
    );
    const express = order('e', 'EXPRESS');
    await expect(service.intercept([order('s'), express])).resolves.toEqual({
      dispatchNow: [express],
      batchDue: false,
    });
  });

  it('T8/E1: state survives a restart; an expired window is dispatched on the next tick', async () => {
    const before = build();
    await tick(before, many(6));
    expect(redis.store.has('dispatch:peak_batch:state')).toBe(true);

    clock = vn(11, 33);
    const after = build();
    await after.onModuleInit();
    const { batch } = await tick(after, many(6));
    expect(batch?.ordersIncluded).toBe(6);
  });

  it('E1: onModuleInit clears a DISPATCHING state whose lock already expired', async () => {
    redis.store.set(
      'dispatch:peak_batch:state',
      JSON.stringify({ batchId: 'b', status: 'DISPATCHING' }),
    );
    await build().onModuleInit();
    expect(redis.store.has('dispatch:peak_batch:state')).toBe(false);
  });

  it('T9: demand pressure ≥ threshold activates batching off-peak', async () => {
    clock = vn(15, 0);
    demand.getFleetPressure.mockResolvedValue({ demandRatio: 5 });
    const service = build({
      useDemandPressure: true,
      demandPressureThreshold: 3,
    });
    await expect(service.isActive()).resolves.toBe(true);
    const result = await service.intercept(many(3));
    expect(result.dispatchNow).toEqual([]);
  });

  it('Q1: unknown pressure (null) or a pressure error never activates batching', async () => {
    clock = vn(15, 0);
    const service = build({ useDemandPressure: true });
    demand.getFleetPressure.mockResolvedValue({ demandRatio: null });
    await expect(service.isActive()).resolves.toBe(false);
    demand.getFleetPressure.mockRejectedValue(new Error('db down'));
    await expect(service.isActive()).resolves.toBe(false);
  });

  it('E9: a pressure-opened batch runs its full window even if pressure drops', async () => {
    clock = vn(15, 0);
    demand.getFleetPressure.mockResolvedValue({ demandRatio: 5 });
    const service = build({ useDemandPressure: true });
    await tick(service, many(6));

    demand.getFleetPressure.mockResolvedValue({ demandRatio: 0 });
    clock = vn(15, 0, 40);
    const mid = await tick(service, many(6));
    expect(mid).toMatchObject({ dispatchNow: [], batchDue: false });

    clock = vn(15, 1, 0);
    expect((await tick(service, many(6))).batch).not.toBeNull();
  });

  it('T10: the peak window ending mid-accumulation forces the batch out', async () => {
    clock = vn(12, 59, 30);
    const service = build();
    await tick(service, many(6));

    clock = vn(13, 0, 0);
    const result = await tick(service, many(6));
    expect(result.batchDue).toBe(true);
    expect(result.batch).not.toBeNull();

    clock = vn(13, 0, 20);
    const orders = many(2);
    await expect(service.intercept(orders)).resolves.toEqual({
      dispatchNow: orders,
      batchDue: false,
    });
  });

  it('T11/E5: a batch below minOrdersForBatch goes greedy, no global VRP', async () => {
    const service = build({ minOrdersForBatch: 5 });
    await tick(service, many(2));
    clock = vn(11, 31, 0);
    const { batch } = await tick(service, many(2));
    expect(dispatch.planGlobalBatch).not.toHaveBeenCalled();
    expect(dispatch.planAutoDispatch).toHaveBeenCalledWith({ orders: many(2) });
    expect(batch?.strategy).toBe('GREEDY_FALLBACK');
  });

  it('E6: the batch dispatches what is pending at close, not what was counted earlier', async () => {
    const service = build();
    await tick(service, many(8));
    clock = vn(11, 31, 0);
    const remaining = many(6);
    const { batch } = await tick(service, remaining);
    expect(batch?.ordersIncluded).toBe(6);
  });

  it('no STANDARD orders at peak opens no window', async () => {
    const service = build();
    const express = order('e', 'EXPRESS');
    await expect(service.intercept([express])).resolves.toEqual({
      dispatchNow: [express],
      batchDue: false,
    });
    expect(redis.store.has('dispatch:peak_batch:state')).toBe(false);
  });

  it('T12: status reports an accumulating batch, then the last batch', async () => {
    const service = build();
    await tick(service, many(8));
    const accumulating = await service.getStatus();
    expect(accumulating).toMatchObject({
      mode: 'PEAK_BATCH',
      isPeakHour: true,
      currentBatch: { status: 'ACCUMULATING', accumulatedOrders: 8 },
      lastBatch: null,
    });
    expect(accumulating.currentBatch?.nextDispatchAt).toBe(
      accumulating.currentBatch?.windowClosesAt,
    );

    clock = vn(11, 31, 0);
    await tick(service, many(8));
    const done = await service.getStatus();
    expect(done.currentBatch).toBeNull();
    expect(done.lastBatch).toMatchObject({
      ordersDispatched: 8,
      manifestsCreated: 8,
      unassignedCount: 0,
    });
  });

  it('status off-peak reports GREEDY_SEQUENTIAL', async () => {
    clock = vn(15, 0);
    await expect(build().getStatus()).resolves.toMatchObject({
      mode: 'GREEDY_SEQUENTIAL',
      isPeakHour: false,
      currentBatch: null,
    });
  });

  it('releases the lock and clears state even when dispatch throws', async () => {
    const service = build();
    dispatch.listDispatchableOrders.mockRejectedValue(
      new Error('order-service down'),
    );
    await expect(service.triggerManual({ reason: 'x' })).rejects.toThrow(
      'order-service down',
    );
    expect(redis.store.has('dispatch:peak_batch:lock')).toBe(false);
    expect(redis.store.has('dispatch:peak_batch:state')).toBe(false);
  });
});
