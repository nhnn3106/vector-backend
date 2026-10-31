import { AgentProducerEventReader } from './agent-producer-event.reader';
const id = '11111111-1111-4111-8111-111111111111';
const event = {
  eventId: id,
  eventVersion: 1 as const,
  eventType: 'dispatch.redispatch_exhausted.v1' as const,
  aggregateType: 'Manifest' as const,
  manifestId: id,
  parentOrderIds: [id],
  offerAttempt: 4,
  maxRedispatchAttempts: 3,
  finalCloseReason: 'DRIVER_REJECTED' as const,
  occurredAt: '2026-10-13T00:00:00.000Z',
  correlationId: id,
  causationId: null,
};
describe('retained producer attestation offline', () => {
  it('accepts only exact retained event and binds the query to the source manifest', async () => {
    const query = jest.fn(() => Promise.resolve([{ payload: event }]));
    const reader = new AgentProducerEventReader(query);
    await reader.attestEvent(event);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('stop_status_event_outbox'),
      [id],
    );
  });
  it('rejects forged retry limit or event identity', async () => {
    const reader = new AgentProducerEventReader(() =>
      Promise.resolve([{ payload: event }]),
    );
    await expect(
      reader.attestEvent({ ...event, maxRedispatchAttempts: 2 }),
    ).rejects.toThrow('EVENT_MISMATCH');
    await expect(
      reader.attestEvent({
        ...event,
        eventId: '22222222-2222-4222-8222-222222222222',
      }),
    ).rejects.toThrow('EVENT_MISMATCH');
  });
  it.each([{ rows: [] }, { rows: [{ payload: event }, { payload: event }] }])(
    'fails closed for absent or ambiguous retained events',
    async ({ rows }) => {
      await expect(
        new AgentProducerEventReader(() => Promise.resolve(rows)).attestEvent(
          event,
        ),
      ).rejects.toThrow();
    },
  );
});

describe('retained split event attestation', () => {
  const order = '33333333-3333-4333-8333-333333333333';
  const split = {
    eventId: id,
    eventVersion: 1 as const,
    eventType: 'dispatch.no_single_vehicle_capacity.v1' as const,
    aggregateType: 'Order' as const,
    orderId: order,
    shipmentUnitIds: [
      '44444444-4444-4444-8444-444444444444',
      '55555555-5555-4555-8555-555555555555',
    ],
    totalWeightKg: 900,
    totalVolumeCbm: 6,
    maxFleetWeightKg: 500,
    maxFleetVolumeCbm: 4,
    occurredAt: '2026-10-13T00:00:00.000Z',
    correlationId: id,
    causationId: null,
  };
  it('looks the event up by its id and order, and accepts an exact copy', async () => {
    const query = jest.fn(() => Promise.resolve([{ payload: split }]));
    await new AgentProducerEventReader(query).attestEvent(split);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        "event_type='dispatch.no_single_vehicle_capacity.v1'",
      ),
      [id, order],
    );
  });
  it.each([
    { totalWeightKg: 901 },
    { shipmentUnitIds: [...split.shipmentUnitIds].reverse() },
    { orderId: '66666666-6666-4666-8666-666666666666' },
  ])('rejects a forged split event %p', async (change) => {
    const reader = new AgentProducerEventReader(() =>
      Promise.resolve([{ payload: split }]),
    );
    await expect(reader.attestEvent({ ...split, ...change })).rejects.toThrow();
  });
  it.each([{ rows: [] }, { rows: [{ payload: split }, { payload: split }] }])(
    'fails closed for absent or ambiguous split events',
    async ({ rows }) => {
      await expect(
        new AgentProducerEventReader(() => Promise.resolve(rows)).attestEvent(
          split,
        ),
      ).rejects.toThrow();
    },
  );
});
