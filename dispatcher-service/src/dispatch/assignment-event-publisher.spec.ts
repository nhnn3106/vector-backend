import { AssignmentEventPublisher } from './assignment-event-publisher.service';
import { connect } from 'amqplib';
import { RabbitPublisher } from '../messaging/rabbit-publisher.service';
import { SCHEDULE_INTERVAL_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

jest.mock('amqplib', () => ({ connect: jest.fn() }));

describe('assignment publisher (offline broker/lease doubles)', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  let row: any;
  let now: number;
  let failPublished: boolean;
  let query: jest.Mock;
  let callbacks: Array<(error?: Error) => void>;
  let channel: any;
  beforeEach(() => {
    now = 0;
    failPublished = false;
    callbacks = [];
    row = {
      id,
      payload: { orderId: 'parent' },
      routing_key: 'driver.assigned',
      status: 'PENDING',
      lease_until: 0,
      attempt_count: 0,
    };
    query = jest.fn(async (sql: string, params: any[]) => {
      expect(sql).toContain('assignment_event_outbox');
      if (sql.includes('WITH due')) {
        expect(sql).toContain('FOR UPDATE SKIP LOCKED');
        if (
          row.status === 'PUBLISHED' ||
          (row.status === 'PROCESSING' && row.lease_until > now)
        )
          return [];
        row.status = 'PROCESSING';
        row.lease_token = params[0];
        row.lease_until = now + 30;
        row.attempt_count++;
        return [{ ...row }];
      }
      if (params[1] !== row.lease_token) return [];
      if (sql.includes("SET status = 'PUBLISHED'")) {
        if (failPublished) throw new Error('lost DB response');
        row.status = 'PUBLISHED';
      } else row.status = 'RETRY_WAIT';
      return [];
    });
    channel = {
      assertExchange: jest.fn().mockResolvedValue(undefined),
      on: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
      publish: jest.fn((_exchange, _key, _body, _options, callback) => {
        callbacks.push(callback);
        return true;
      }),
    };
    (connect as jest.Mock)
      .mockReset()
      .mockResolvedValue({
        createChannel: async () => ({
          on: jest.fn(),
          close: async () => undefined,
          publish: jest.fn(),
        }),
        createConfirmChannel: async () => channel,
        on: jest.fn(),
        close: async () => undefined,
      });
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const publisher = () => new AssignmentEventPublisher({ query } as any, new RabbitPublisher());

  it('inherits an active scheduled drain and waits for publisher confirm before PUBLISHED', async () => {
    const worker = publisher();
    expect(
      Reflect.getMetadata(SCHEDULE_INTERVAL_OPTIONS, worker.drain),
    ).toMatchObject({ timeout: 2000 });
    const task = worker.drain();
    await tick();
    expect(row.status).toBe('PROCESSING');
    expect(channel.publish.mock.calls[0][1]).toBe('driver.assigned');
    expect(channel.publish.mock.calls[0][3]).toMatchObject({
      messageId: id,
      persistent: true,
      mandatory: true,
    });
    callbacks[0]();
    await task;
    expect(row.status).toBe('PUBLISHED');
  });
  it('keeps committed events on broker outage and recovers using a restarted worker', async () => {
    (connect as jest.Mock).mockRejectedValueOnce(
      new Error('broker unavailable'),
    );
    await publisher().drain();
    expect(row.status).toBe('RETRY_WAIT');
    const restarted = publisher().drain();
    await tick();
    callbacks[0]();
    await restarted;
    expect(row.status).toBe('PUBLISHED');
    expect(row.attempt_count).toBe(2);
  });
  it('reclaims expired PROCESSING after restart before publish', async () => {
    row.status = 'PROCESSING';
    row.lease_until = 30;
    await publisher().drain();
    expect(channel.publish).not.toHaveBeenCalled();
    now = 31;
    const task = publisher().drain();
    await tick();
    callbacks[0]();
    await task;
    expect(row.status).toBe('PUBLISHED');
  });
  it('replays the SAME messageId after confirm but before published status was persisted', async () => {
    failPublished = true;
    const first = publisher().drain();
    await tick();
    callbacks[0]();
    await first;
    expect(row.status).toBe('RETRY_WAIT');
    failPublished = false;
    const second = publisher().drain();
    await tick();
    callbacks[1]();
    await second;
    expect(channel.publish.mock.calls.map((call: any[]) => call[3].messageId)).toEqual(
      [id, id],
    );
    expect(row.status).toBe('PUBLISHED');
  });
  it('concurrent workers claim only one live lease in the double', async () => {
    const first = publisher().drain();
    await tick();
    await publisher().drain();
    expect(channel.publish).toHaveBeenCalledTimes(1);
    callbacks[0]();
    await first;
  });
  it('nack leaves intent retryable instead of marking it published', async () => {
    const task = publisher().drain();
    await tick();
    callbacks[0](new Error('nack'));
    await task;
    expect(row.status).toBe('RETRY_WAIT');
  });
  it('expired worker cannot mark a replacement lease published', async () => {
    const oldWorker = publisher().drain();
    await tick();
    const oldToken = row.lease_token;
    now = 31;
    const replacement = publisher().drain();
    await tick();
    expect(row.lease_token).not.toBe(oldToken);
    callbacks[0]();
    await oldWorker;
    expect(row.status).toBe('PROCESSING');
    callbacks[1]();
    await replacement;
    expect(row.status).toBe('PUBLISHED');
    expect(channel.publish.mock.calls.map((call: any[]) => call[3].messageId)).toEqual([id, id]);
  });
  it('confirmation timeout preserves the durable retry row', async () => {
    jest.useFakeTimers();
    try {
      const task = publisher().drain();
      await jest.advanceTimersByTimeAsync(0);
      expect(channel.publish).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(10001);
      await task;
      expect(row.status).toBe('RETRY_WAIT');
    } finally {
      jest.useRealTimers();
    }
  });
  it('mandatory return is not success even when confirmed', async () => {
    const task = publisher().drain();
    await tick();
    channel.on.mock.calls.find((call: any[]) => call[0] === 'return')[1]({
      properties: { messageId: id },
    });
    callbacks[0]();
    await task;
    expect(row.status).toBe('RETRY_WAIT');
  });
});
