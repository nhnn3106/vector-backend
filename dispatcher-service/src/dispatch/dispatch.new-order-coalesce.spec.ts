jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { DispatchService } from './dispatch.service';

/**
 * Đơn mới: mỗi lúc một lượt điều phối, đơn tới trong lúc lượt đang chạy được gom
 * vào lượt sau (kiểm thử tải 11/11/2026: gọi VRP từng đơn làm ai-routing trả 503).
 */
const order = (id: string, opts: { units?: number; lat?: number } = {}) => {
  const units = opts.units ?? 1;
  return Array.from({ length: units }, (_, i) => ({
    orderId: `${id}-u${i}`,
    parentOrderId: id,
    weightKg: 1,
    pickup: { lat: opts.lat ?? 10.77, lng: 106.69 },
    delivery: { lat: 10.8, lng: 106.7 },
    serviceType: 'STANDARD',
  })) as any[];
};

const build = () => {
  const deps = Array(8).fill({}) as [any, any, any, any, any, any, any, any];
  const service = new DispatchService(...deps);
  const calls: string[][] = [];
  const gates: Array<() => void> = [];
  const plan = jest
    .spyOn(service, 'planAutoDispatch')
    .mockImplementation(async (request: any) => {
      calls.push(request.orders.map((o: any) => o.parentOrderId));
      await new Promise<void>((resolve) => gates.push(resolve));
      return { manifests: [], batch: calls.length } as never;
    });
  const releaseNext = async () => {
    for (let i = 0; i < 20 && gates.length === 0; i += 1) await Promise.resolve();
    gates.shift()!();
  };
  return { service, plan, calls, releaseNext };
};

describe('dispatchNewOrders coalescing', () => {
  it('runs the first order at once and merges orders that arrive meanwhile', async () => {
    const { service, calls, releaseNext } = build();
    const first = service.dispatchNewOrders(order('A'));
    const second = service.dispatchNewOrders(order('B'));
    const third = service.dispatchNewOrders(order('C', { units: 2 }));

    await releaseNext();
    await releaseNext();
    const results = await Promise.all([first, second, third]);

    expect(calls).toEqual([['A'], ['B', 'C', 'C']]);
    expect(results.map((r: any) => r.batch)).toEqual([1, 2, 2]);
  });

  it('never runs two new-order dispatches at the same time', async () => {
    const { service, plan, releaseNext } = build();
    const pending = [1, 2, 3, 4].map((n) => service.dispatchNewOrders(order(`O${n}`)));
    for (let i = 0; i < 20 && plan.mock.calls.length === 0; i += 1) await Promise.resolve();
    expect(plan).toHaveBeenCalledTimes(1);
    await releaseNext();
    await releaseNext();
    await Promise.all(pending);
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it('caps a batch by unit count without splitting an order', async () => {
    process.env.DISPATCH_NEW_ORDER_BATCH_MAX_UNITS = '3';
    try {
      const { service, calls, releaseNext } = build();
      const pending = [
        service.dispatchNewOrders(order('A')),
        service.dispatchNewOrders(order('B', { units: 2 })),
        service.dispatchNewOrders(order('C', { units: 2 })),
        service.dispatchNewOrders(order('D')),
      ];
      await releaseNext();
      await releaseNext();
      await releaseNext();
      await Promise.all(pending);
      expect(calls).toEqual([['A'], ['B', 'B'], ['C', 'C', 'D']]);
    } finally {
      delete process.env.DISPATCH_NEW_ORDER_BATCH_MAX_UNITS;
    }
  });

  it('takes a bigger batch when the backlog is longer than two batches', async () => {
    process.env.DISPATCH_NEW_ORDER_BATCH_MAX_UNITS = '2';
    process.env.DISPATCH_NEW_ORDER_BATCH_MAX_UNITS_BACKLOG = '4';
    try {
      const { service, calls, releaseNext } = build();
      const pending = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((id) =>
        service.dispatchNewOrders(order(id)),
      );
      for (let i = 0; i < 3; i += 1) await releaseNext();
      await Promise.all(pending);
      // A chạy ngay; còn 6 kiện > 2 lô → lô 4; còn 2 kiện → lô thường 2.
      expect(calls).toEqual([['A'], ['B', 'C', 'D', 'E'], ['F', 'G']]);
    } finally {
      delete process.env.DISPATCH_NEW_ORDER_BATCH_MAX_UNITS;
      delete process.env.DISPATCH_NEW_ORDER_BATCH_MAX_UNITS_BACKLOG;
    }
  });

  it('dispatches an order with bad coordinates on its own', async () => {
    const { service, calls, releaseNext } = build();
    const pending = [
      service.dispatchNewOrders(order('A')),
      service.dispatchNewOrders(order('BAD', { lat: Number.NaN })),
      service.dispatchNewOrders(order('C')),
    ];
    await releaseNext();
    await releaseNext();
    await releaseNext();
    await Promise.all(pending);
    expect(calls).toEqual([['A'], ['BAD'], ['C']]);
  });

  it('a failed batch rejects only its own orders and the queue keeps going', async () => {
    const deps = Array(8).fill({}) as [any, any, any, any, any, any, any, any];
    const service = new DispatchService(...deps);
    let n = 0;
    jest.spyOn(service, 'planAutoDispatch').mockImplementation(async () => {
      n += 1;
      if (n === 1) throw new Error('VRP_VALIDATION_UNAVAILABLE');
      return { manifests: [] } as never;
    });
    const first = service.dispatchNewOrders(order('A'));
    const second = service.dispatchNewOrders(order('B'));
    await expect(first).rejects.toThrow('VRP_VALIDATION_UNAVAILABLE');
    await expect(second).resolves.toEqual({ manifests: [] });

    // Hàng đã rỗng: đơn sau mở lượt mới.
    await expect(service.dispatchNewOrders(order('C'))).resolves.toEqual({ manifests: [] });
  });

  it('drops units already reserved by another dispatch before solving', async () => {
    const { service, calls, releaseNext } = build();
    jest
      .spyOn(service as any, 'reservedOrderIds')
      .mockResolvedValue(new Set(['B-u0']));
    const pending = [service.dispatchNewOrders(order('A')), service.dispatchNewOrders(order('B', { units: 2 }))];
    await releaseNext();
    await releaseNext();
    await Promise.all(pending);
    expect(calls).toEqual([['A'], ['B']]);
  });

  it('skips the solver when every unit in the batch is already reserved', async () => {
    const { service, plan } = build();
    jest
      .spyOn(service as any, 'reservedOrderIds')
      .mockResolvedValue(new Set(['A-u0']));
    const result: any = await service.dispatchNewOrders(order('A'));
    expect(plan).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, totalManifests: 0 });
  });
});
