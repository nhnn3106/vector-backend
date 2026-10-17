import {
  RedispatchExhaustedEventSchema,
  RedispatchReconciliationObservationSchema,
  redispatchEpisodeKey,
} from './agent-events';

const uuid = '11111111-1111-4111-8111-111111111111';
const timestamp = '2026-10-10T00:00:00.000Z';
const event = () => ({
  eventId: uuid,
  eventVersion: 1,
  eventType: 'dispatch.redispatch_exhausted.v1',
  aggregateType: 'Manifest',
  manifestId: uuid,
  parentOrderIds: [uuid],
  offerAttempt: 4,
  maxRedispatchAttempts: 3,
  finalCloseReason: 'DRIVER_REJECTED',
  occurredAt: timestamp,
  correlationId: uuid,
  causationId: null,
});

describe('Redispatch exhausted event contracts', () => {
  it.each([1, 2, 3, 8])(
    'matches source arithmetic across retry limit %i',
    (maxRedispatchAttempts) => {
      for (
        let offerAttempt = 1;
        offerAttempt <= maxRedispatchAttempts + 2;
        offerAttempt++
      ) {
        const sourceExhausted =
          (offerAttempt || 1) + 1 > maxRedispatchAttempts + 1;
        expect(
          RedispatchExhaustedEventSchema.safeParse({
            ...event(),
            offerAttempt,
            maxRedispatchAttempts,
          }).success,
        ).toBe(sourceExhausted);
      }
    },
  );
  it('accepts default exhaustion after offer four, not offer three', () => {
    expect(RedispatchExhaustedEventSchema.parse(event()).offerAttempt).toBe(4);
    expect(
      RedispatchExhaustedEventSchema.safeParse({ ...event(), offerAttempt: 3 })
        .success,
    ).toBe(false);
  });
  it.each([
    { offerAttempt: 0 },
    { offerAttempt: null },
    { offerAttempt: 1.5 },
    { maxRedispatchAttempts: 0 },
    { finalCloseReason: 'RETRY_EXHAUSTED' },
    { eventVersion: 2 },
    { parentOrderIds: [] },
    { parentOrderIds: [uuid, uuid] },
    { eventType: 'manifest.rejected' },
    { gps: [10, 20] },
  ])('rejects malformed event %j', (change) => {
    expect(
      RedispatchExhaustedEventSchema.safeParse({ ...event(), ...change })
        .success,
    ).toBe(false);
  });
  it('preserves unknown history instead of manufacturing an event occurrence', () => {
    const observation = {
      source: 'RECONCILIATION',
      manifestId: uuid,
      parentOrderIds: [uuid],
      observedAt: timestamp,
      historicalOccurredAt: null,
      finalCloseReason: null,
    };
    expect(
      RedispatchReconciliationObservationSchema.parse(observation)
        .historicalOccurredAt,
    ).toBeNull();
    expect(RedispatchExhaustedEventSchema.safeParse(observation).success).toBe(
      false,
    );
    expect(
      RedispatchReconciliationObservationSchema.safeParse({
        ...observation,
        historicalOccurredAt: '2026-10-11T00:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(
      RedispatchReconciliationObservationSchema.safeParse({
        ...observation,
        updatedAt: timestamp,
      }).success,
    ).toBe(false);
  });
  it('keeps episode identity independent of run generation and event identity', () => {
    expect(redispatchEpisodeKey(uuid)).toBe(`redispatch-exhausted:${uuid}`);
    expect(() => redispatchEpisodeKey('case_one')).toThrow();
  });
});
