/* eslint-disable @typescript-eslint/require-await -- Offline async port fixtures. */
import { AgentProductionReadPorts } from './agent-production-read.ports';
import { createAgentBackendGet } from './agent-backend-get';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-13T00:00:01.000Z';
function fixture() {
  const manifest = {
    id: id(1),
    status: 'REJECTED',
    serviceType: 'STANDARD',
    offerResolution: 'RETRY_EXHAUSTED',
    offerAttempt: 4,
    driverId: id(3),
    vehicleId: id(4),
    excludedDriverIds: [id(3)],
    excludedVehicleIds: [id(4)],
    stops: [
      {
        parentOrderId: id(2),
        shipmentUnitIds: [id(5)],
        stopType: 'PICKUP',
        status: 'PENDING',
      },
    ],
  };
  const event = {
    eventId: id(6),
    eventVersion: 1,
    eventType: 'dispatch.redispatch_exhausted.v1',
    aggregateType: 'Manifest',
    manifestId: id(1),
    parentOrderIds: [id(2)],
    offerAttempt: 4,
    maxRedispatchAttempts: 3,
    finalCloseReason: 'DRIVER_REJECTED',
    occurredAt: now,
    correlationId: id(7),
    causationId: null,
  };
  const query = jest.fn(async (sql: string): Promise<unknown> => {
    if (sql.includes('stop_status_event_outbox')) return [{ payload: event }];
    if (sql.includes('WHERE m.id=$1'))
      return [{ data: manifest, updatedAt: new Date(now) }];
    if (sql.includes('dispatcher_orders'))
      return [
        {
          data: {
            orderId: id(2),
            dispatchStatus: 'WAITING_FOR_DRIVER',
            handoffLat: null,
            handoffLng: null,
          },
          updatedAt: new Date(now),
        },
      ];
    return [];
  });
  const get = jest.fn(async (service: 'order' | 'fleet', path: string) => {
    if (service === 'order')
      return {
        status: 200,
        data: {
          id: id(2),
          status: 'CREATED',
          serviceType: 'STANDARD',
          paymentStatus: 'PAID',
          updatedAt: now,
          contact: { phone: 'PRIVATE' },
          shipmentUnits: [
            {
              id: id(5),
              status: 'CREATED',
              pickupProgress: 'NONE',
              driverId: null,
              updatedAt: now,
              unitCode: 'PRIVATE',
            },
          ],
        },
      };
    if (path.includes('drivers'))
      return {
        id: id(3),
        status: 'AVAILABLE',
        verifyStatus: 'APPROVED',
        accountLocked: false,
        currentVehicleId: id(4),
        phoneNumber: 'PRIVATE',
      };
    return {
      id: id(4),
      status: 'ACTIVE',
      currentDriverId: id(3),
      plateNumber: 'PRIVATE',
    };
  });
  return {
    manifest,
    event,
    query,
    get,
    ports: new AgentProductionReadPorts(query, get, () => now),
  };
}
describe('production read composition offline', () => {
  it('selects actual source identities and projects only minimal data from real response shapes', async () => {
    const f = fixture();
    const selection = await f.ports.select(id(1), 'case_test');
    expect(selection).toMatchObject({
      manifestId: id(1),
      parentOrderId: id(2),
      shipmentUnitId: id(5),
      driverId: id(3),
      vehicleId: id(4),
    });
    const bundle = await f.ports.reads.read(selection);
    expect(bundle.order).toMatchObject({
      availability: 'AVAILABLE',
      sourceUpdatedAt: now,
    });
    expect(bundle.manifest).toMatchObject({
      availability: 'AVAILABLE',
      sourceUpdatedAt: now,
    });
    expect(JSON.stringify(bundle)).not.toContain('PRIVATE');
    for (const [sql] of f.query.mock.calls) {
      expect(sql.startsWith('SELECT ')).toBe(true);
      expect(sql).not.toContain('SELECT *');
    }
  });
  it('rejects missing physical-unit scope without inventing an identity', async () => {
    const f = fixture();
    f.manifest.stops[0].shipmentUnitIds = [];
    await expect(f.ports.select(id(1), 'case_test')).rejects.toThrow(
      'AGENT_SELECTION_SOURCE_INCOMPLETE',
    );
  });
  it('marks authorization or malformed backend failures unavailable', async () => {
    const f = fixture();
    f.get.mockRejectedValue(new Error('unauthorized'));
    const bundle = await f.ports.reads.read(
      await f.ports.select(id(1), 'case_test'),
    );
    expect(bundle.order).toMatchObject({
      availability: 'UNAVAILABLE',
      complete: false,
      data: null,
    });
    expect(bundle.driver.availability).toBe('UNAVAILABLE');
  });
  it('does not claim a truncated reservation set is complete', async () => {
    const f = fixture();
    const base = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql) =>
      sql.includes('m.status IN')
        ? Array.from({ length: 101 }, () => ({ data: {} }))
        : base(sql),
    );
    const bundle = await f.ports.reads.read(
      await f.ports.select(id(1), 'case_test'),
    );
    expect(bundle.reservations).toMatchObject({
      availability: 'UNAVAILABLE',
      complete: false,
    });
  });
});
describe('authenticated bounded backend GET offline', () => {
  const setup = (response: Response) => {
    const request = jest.fn(async () => response);
    const get = createAgentBackendGet({
      origins: {
        order: 'https://order.internal',
        fleet: 'https://fleet.internal',
      },
      authorization: async () => 'Bearer synthetic',
      timeoutMs: 100,
      fetch: request as typeof fetch,
    });
    return { request, get };
  };
  it('uses GET with authentication and redirect rejection', async () => {
    const f = setup(Response.json({ data: { id: id(2) } }));
    await expect(f.get('order', `/api/v1/orders/${id(2)}`)).resolves.toEqual({
      data: { id: id(2) },
    });
    expect(f.request).toHaveBeenCalledWith(
      `https://order.internal/api/v1/orders/${id(2)}`,
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    );
  });
  it('rejects arbitrary endpoints before any request', async () => {
    const f = setup(Response.json({}));
    await expect(f.get('fleet', '/api/v1/drivers')).rejects.toThrow(
      'AGENT_HTTP_PATH_INVALID',
    );
    await expect(f.get('fleet', `/api/v1/orders/${id(2)}`)).rejects.toThrow(
      'AGENT_HTTP_PATH_INVALID',
    );
    expect(f.request).not.toHaveBeenCalled();
  });
  it.each([
    new Response('private', { status: 401 }),
    new Response('x'.repeat(262145), {
      headers: { 'content-type': 'application/json' },
    }),
  ])('sanitizes auth/oversize failure', async (response) => {
    const f = setup(response);
    await expect(f.get('order', `/api/v1/orders/${id(2)}`)).rejects.toThrow(
      'AGENT_HTTP_READ_FAILED',
    );
  });
  it('bounds a stalled credential provider', async () => {
    const get = createAgentBackendGet({
      origins: {
        order: 'https://order.internal',
        fleet: 'https://fleet.internal',
      },
      authorization: () => new Promise(() => undefined),
      timeoutMs: 10,
    });
    await expect(get('order', `/api/v1/orders/${id(2)}`)).rejects.toThrow(
      'AGENT_HTTP_READ_FAILED',
    );
  });
});
