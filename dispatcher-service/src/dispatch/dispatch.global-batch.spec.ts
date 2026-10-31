jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { DispatchService } from './dispatch.service';

const order = (id: string, lat = 10.8, lng = 106.7) => ({
  orderId: id,
  parentOrderId: `parent-${id}`,
  pickup: { lat, lng },
  delivery: { lat: 10.75, lng: 106.65 },
});

describe('peak-hour-batch-dispatch DispatchService.planGlobalBatch', () => {
  let service: DispatchService;
  let gatherVehicles: jest.SpyInstance;
  let callVrp: jest.SpyInstance;
  let persist: jest.SpyInstance;
  let markWaiting: jest.SpyInstance;

  beforeEach(() => {
    service = new DispatchService(
      ...(Array(8).fill({}) as [any, any, any, any, any, any, any, any]),
    );
    jest
      .spyOn(service as any, 'findRecentlyDeclinedOffers')
      .mockResolvedValue(new Map());
    gatherVehicles = jest
      .spyOn(service as any, 'gatherAvailableVehicles')
      .mockResolvedValue([{ vehicleId: 'v1' }, { vehicleId: 'v2' }]);
    jest
      .spyOn(service as any, 'preprocessOrdersForSplitting')
      .mockImplementation((o: any) => o);
    callVrp = jest.spyOn(service as any, 'callAiRoutingVrp').mockResolvedValue({
      manifests: [{ vehicleId: 'v1', orderIds: ['a', 'b'] }],
      unassignedOrders: [],
    });
    persist = jest
      .spyOn(service as any, 'persistVrpResult')
      .mockResolvedValue({ manifests: [{ id: 'm1' }], unassignedOrderIds: [] });
    markWaiting = jest
      .spyOn(service as any, 'markOrdersWaitingForDriver')
      .mockResolvedValue(undefined);
  });

  it('runs one VRP call over all orders and idle vehicles with the batch timeout', async () => {
    const orders = [order('a', 10.8, 106.7), order('b', 10.9, 106.9)];
    const result = await service.planGlobalBatch(orders, {
      timeoutMs: 45000,
    });

    expect(gatherVehicles).toHaveBeenCalledTimes(1);
    const [, lng, lat, radius] = gatherVehicles.mock.calls[0];
    expect(lat).toBeCloseTo(10.85);
    expect(lng).toBeCloseTo(106.8);
    expect(radius).toBe(1000);
    expect(callVrp).toHaveBeenCalledWith(
      orders,
      [{ vehicleId: 'v1' }, { vehicleId: 'v2' }],
      45000,
    );
    const [, , , , , isExpress, addon] = persist.mock.calls[0];
    expect(isExpress).toBe(false);
    expect(addon.offers).toEqual([]);
    expect(result).toEqual({
      manifests: [{ id: 'm1' }],
      unassignedOrderIds: [],
      vehiclesConsidered: 2,
      deferredOrders: [],
    });
  });

  it('defers orders with a recently declined offer instead of batching them', async () => {
    (service as any).findRecentlyDeclinedOffers.mockResolvedValue(
      new Map([['parent-b', {}]]),
    );
    const orders = [order('a'), order('b')];
    const result = await service.planGlobalBatch(orders, {
      timeoutMs: 45000,
    });

    expect(callVrp.mock.calls[0][0]).toEqual([orders[0]]);
    expect(result.deferredOrders).toEqual([orders[1]]);
  });

  it('marks everything waiting when no idle vehicle exists (E2)', async () => {
    gatherVehicles.mockResolvedValue([]);
    const result = await service.planGlobalBatch([order('a')], {
      timeoutMs: 45000,
    });

    expect(callVrp).not.toHaveBeenCalled();
    expect(markWaiting).toHaveBeenCalledWith(
      ['parent-a'],
      'NO_AVAILABLE_DRIVER',
    );
    expect(result.unassignedOrderIds).toEqual(['a']);
  });

  it('marks everything waiting when the solver assigns nothing', async () => {
    callVrp.mockResolvedValue({ manifests: [] });
    const result = await service.planGlobalBatch([order('a')], {
      timeoutMs: 45000,
    });

    expect(persist).not.toHaveBeenCalled();
    expect(markWaiting).toHaveBeenCalledWith(['parent-a'], 'NO_CAPACITY');
    expect(result.vehiclesConsidered).toBe(2);
  });

  it('propagates VRP failure so the caller can fall back (E3)', async () => {
    callVrp.mockRejectedValue(new Error('VRP_VALIDATION_UNAVAILABLE'));
    await expect(
      service.planGlobalBatch([order('a')], { timeoutMs: 45000 }),
    ).rejects.toThrow('VRP_VALIDATION_UNAVAILABLE');
  });

  it('skips vehicle search when every order is deferred', async () => {
    (service as any).findRecentlyDeclinedOffers.mockResolvedValue(
      new Map([['parent-a', {}]]),
    );
    const result = await service.planGlobalBatch([order('a')], {
      timeoutMs: 45000,
    });
    expect(gatherVehicles).not.toHaveBeenCalled();
    expect(result.deferredOrders).toHaveLength(1);
  });
});
