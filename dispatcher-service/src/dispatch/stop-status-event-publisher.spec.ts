import { StopStatusEventPublisher } from './stop-status-event-publisher.service';
import { connect } from 'amqplib';
import type { DataSource } from 'typeorm';
import { RabbitPublisher } from '../messaging/rabbit-publisher.service';

jest.mock('amqplib', () => ({ connect: jest.fn() }));

describe('StopStatusEventPublisher state changes', () => {
  const event = {
    id: '11111111-1111-4111-8111-111111111111',
    event_type: 'task.status.changed',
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
    const publisher = new StopStatusEventPublisher({ query } as any, {} as any);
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
    const publisher = new StopStatusEventPublisher({ query } as any, {} as any);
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

describe('persisted outbox event routing', () => {
  const event = {
    id: '11111111-1111-4111-8111-111111111111',
    event_type: 'task.status.changed',
    payload: {
      eventId: '11111111-1111-4111-8111-111111111111',
      newStatus: 'SUCCESS',
    },
    lease_token: '22222222-2222-4222-8222-222222222222',
    attempt_count: 1,
  };

  function port(publisher: StopStatusEventPublisher) {
    return publisher as unknown as {
      publishConfirmed: (record: typeof event) => Promise<void>;
      claimOne: () => Promise<typeof event | null>;
    };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(connect).mockReset();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function broker() {
    const channel = {
      assertExchange: jest.fn().mockResolvedValue(undefined),
      on: jest.fn(),
      publish: jest.fn(
        (
          _exchange: string,
          _key: string,
          _buffer: Buffer,
          _options: { messageId: string },
          callback: (error: Error | null) => void,
        ) => {
          callback(null);
          return true;
        },
      ),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const plainChannel = {
      on: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
      publish: jest.fn(),
    };
    const connection = {
      createChannel: jest.fn().mockResolvedValue(plainChannel),
      createConfirmChannel: jest.fn().mockResolvedValue(channel),
      on: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
    };
    jest
      .mocked(connect)
      .mockResolvedValue(
        connection as unknown as Awaited<ReturnType<typeof connect>>,
      );
    return channel;
  }

  it.each([
    'task.status.changed',
    'dispatch.redispatch_exhausted.v1',
    'dispatch.cascading_rejection.v1',
    'dispatch.no_single_vehicle_capacity.v1',
  ])(
    'publishes the persisted %s routing key with unchanged payload and ID',
    async (eventType) => {
      const channel = broker();
      const publisher = new StopStatusEventPublisher({} as DataSource, new RabbitPublisher());
      const record = {
        ...event,
        event_type: eventType,
        payload: {
          ...event.payload,
          eventType: 'caller-value-is-not-the-routing-key',
        },
      };
      await port(publisher).publishConfirmed(record);
      expect(channel.publish).toHaveBeenCalledWith(
        'vector.events',
        eventType,
        Buffer.from(JSON.stringify(record.payload)),
        {
          persistent: true,
          mandatory: true,
          contentType: 'application/json',
          messageId: event.id,
        },
        expect.any(Function),
      );
      // Confirm channel dùng chung, không đóng sau mỗi event.
      expect(channel.close).not.toHaveBeenCalled();
    },
  );

  it('rejects unknown event types before opening a connection', async () => {
    const publisher = new StopStatusEventPublisher({} as DataSource, new RabbitPublisher());
    await expect(
      port(publisher).publishConfirmed({
        ...event,
        event_type: 'unknown.event',
      }),
    ).rejects.toThrow('Unsupported outbox event type');
    expect(connect).not.toHaveBeenCalled();
  });

  it('retains unknown events for retry instead of marking PUBLISHED', async () => {
    const query = jest
      .fn<Promise<unknown[]>, [string, unknown[]]>()
      .mockResolvedValueOnce([{ ...event, event_type: 'unknown.event' }])
      .mockResolvedValueOnce([]);
    const publisher = new StopStatusEventPublisher(
      { query } as unknown as DataSource,
      {} as unknown as RabbitPublisher,
    );
    await publisher.drain();
    expect(query.mock.calls[1][0]).toContain("SET status = 'RETRY_WAIT'");
    expect(query.mock.calls[1][1].slice(0, 2)).toEqual([
      event.id,
      event.lease_token,
    ]);
    expect(connect).not.toHaveBeenCalled();
  });

  it('claims the persisted event type with the existing lease ownership', async () => {
    const query = jest
      .fn<Promise<unknown[]>, [string, unknown[]]>()
      .mockResolvedValue([event]);
    const publisher = new StopStatusEventPublisher(
      { query } as unknown as DataSource,
      {} as unknown as RabbitPublisher,
    );
    expect(await port(publisher).claimOne()).toEqual(event);
    expect(query.mock.calls[0][0]).toContain('event.event_type');
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.mock.calls[0][0]).toContain("interval '30 seconds'");
  });

  it('preserves the event ID and payload across a failed confirmation retry', async () => {
    const channel = broker();
    channel.publish.mockImplementationOnce(
      (_exchange, _key, _buffer, _options, callback) => {
        callback(new Error('confirm failed'));
        return false;
      },
    );
    const publisher = new StopStatusEventPublisher({} as DataSource, new RabbitPublisher());
    await expect(port(publisher).publishConfirmed(event)).rejects.toThrow(
      'confirm failed',
    );
    await port(publisher).publishConfirmed({ ...event, attempt_count: 2 });
    expect(channel.publish.mock.calls.map((call) => call[3].messageId)).toEqual(
      [event.id, event.id],
    );
    expect(channel.publish.mock.calls.map((call) => call[2])).toEqual([
      Buffer.from(JSON.stringify(event.payload)),
      Buffer.from(JSON.stringify(event.payload)),
    ]);
  });
});
