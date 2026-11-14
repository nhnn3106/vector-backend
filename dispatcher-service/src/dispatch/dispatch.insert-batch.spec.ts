jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { DispatchService } from './dispatch.service';

/**
 * Chèn đơn vào xe đang chạy: một lời gọi insert-orders-batch cho cả nhóm xe thay
 * vì một lời gọi mỗi xe (kiểm thử tải 11/11/2026).
 */
const ORDERS = [{ orderId: 'unit-1' }] as any[];
const VEHICLES = [{ vehicleId: 'veh-1' }, { vehicleId: 'veh-2' }, { vehicleId: 'veh-3' }] as any[];

const json = (status: number, body: any) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as any;

describe('callAiRoutingInsertBatch', () => {
  const originalFetch = global.fetch;
  let service: any;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    const deps = Array(8).fill({}) as [any, any, any, any, any, any, any, any];
    service = new DispatchService(...deps) as any;
    fetchMock = jest.fn();
    global.fetch = fetchMock as any;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('sends every vehicle in one request and maps results back by vehicleId', async () => {
    fetchMock.mockResolvedValue(json(200, {
      results: [
        { vehicleId: 'veh-3', result: { acceptedOrderIds: ['unit-1'], plan: {} } },
        { vehicleId: 'veh-1', result: { acceptedOrderIds: [] } },
        { vehicleId: 'veh-2', error: 'boom' },
      ],
    }));

    const out = await service.callAiRoutingInsertBatch(ORDERS, VEHICLES);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/routing\/insert-orders-batch$/);
    const body = JSON.parse(init.body);
    expect(body.vehicles.map((v: any) => v.vehicleId)).toEqual(['veh-1', 'veh-2', 'veh-3']);
    expect(body.orders).toEqual(ORDERS);
    expect(body.maxDelayMin).toBeGreaterThan(0);
    expect(body.serviceMinutes).toEqual(expect.objectContaining({ PICKUP: expect.any(Number) }));
    expect(out).toEqual([{ acceptedOrderIds: [] }, null, { acceptedOrderIds: ['unit-1'], plan: {} }]);
  });

  it('falls back to one insert-orders call per vehicle when ai-routing has no batch endpoint', async () => {
    fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url.endsWith('/insert-orders-batch')) return json(404, { detail: 'Not Found' });
      const { vehicle } = JSON.parse(init.body);
      return json(200, { acceptedOrderIds: [vehicle.vehicleId] });
    });

    const out = await service.callAiRoutingInsertBatch(ORDERS, VEHICLES);

    expect(fetchMock).toHaveBeenCalledTimes(1 + VEHICLES.length);
    expect(out.map((r: any) => r.acceptedOrderIds[0])).toEqual(['veh-1', 'veh-2', 'veh-3']);
  });

  it('returns no insertion for any vehicle when the batch call fails', async () => {
    fetchMock.mockResolvedValueOnce(json(503, {}));
    expect(await service.callAiRoutingInsertBatch(ORDERS, VEHICLES)).toEqual([null, null, null]);

    fetchMock.mockRejectedValueOnce(new Error('The operation was aborted due to timeout'));
    expect(await service.callAiRoutingInsertBatch(ORDERS, VEHICLES)).toEqual([null, null, null]);
  });

  it('does not call ai-routing without vehicles', async () => {
    expect(await service.callAiRoutingInsertBatch(ORDERS, [])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
