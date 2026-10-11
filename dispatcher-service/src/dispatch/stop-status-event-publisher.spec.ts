import { StopStatusEventPublisher } from './stop-status-event-publisher.service';

describe('StopStatusEventPublisher state changes', () => {
  const event = {
    id: '11111111-1111-4111-8111-111111111111',
    payload: { eventId: '11111111-1111-4111-8111-111111111111' },
    lease_token: '22222222-2222-4222-8222-222222222222',
    attempt_count: 1,
  };

  it('marks PUBLISHED only after broker confirmation', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const publisher = new StopStatusEventPublisher({ query } as any);
    let releaseConfirm!: () => void;
    const confirmed = new Promise<void>((resolve) => {
      releaseConfirm = resolve;
    });
    jest.spyOn(publisher as any, 'publishConfirmed').mockReturnValue(confirmed);
    const draining = publisher.drain();
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes("SET status = 'PUBLISHED'"),
      ),
    ).toBe(false);
    releaseConfirm();
    await draining;
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes("SET status = 'PUBLISHED'"),
      ),
    ).toBe(true);
  });

  it('retries after failed confirmation and keeps the row durable', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([]);
    const publisher = new StopStatusEventPublisher({ query } as any);
    jest
      .spyOn(publisher as any, 'publishConfirmed')
      .mockRejectedValue(new Error('broker down'));
    await publisher.drain();
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes("SET status = 'RETRY_WAIT'"),
      ),
    ).toBe(true);
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes("SET status = 'PUBLISHED'"),
      ),
    ).toBe(false);
  });
});
