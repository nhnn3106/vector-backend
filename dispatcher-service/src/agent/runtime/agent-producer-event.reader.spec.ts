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
