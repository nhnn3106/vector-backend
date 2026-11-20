import { connect } from 'amqplib';
import { RabbitPublisher } from './rabbit-publisher.service';

jest.mock('amqplib', () => ({ connect: jest.fn() }));

type Handlers = Record<string, (...args: any[]) => void>;

function fakeBroker() {
  const connHandlers: Handlers = {};
  const chanHandlers: Handlers = {};
  const confirmHandlers: Handlers = {};
  const channel = {
    publish: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
    on: jest.fn((event: string, fn: any) => {
      chanHandlers[event] = fn;
    }),
  };
  const confirmChannel = {
    publish: jest.fn(),
    assertExchange: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
    on: jest.fn((event: string, fn: any) => {
      confirmHandlers[event] = fn;
    }),
  };
  const connection = {
    createChannel: jest.fn().mockResolvedValue(channel),
    createConfirmChannel: jest.fn().mockResolvedValue(confirmChannel),
    close: jest.fn().mockResolvedValue(undefined),
    on: jest.fn((event: string, fn: any) => {
      connHandlers[event] = fn;
    }),
  };
  return {
    channel,
    connection,
    connHandlers,
    chanHandlers,
    confirmChannel,
    confirmHandlers,
  };
}

describe('RabbitPublisher.publish', () => {
  const connectMock = connect as unknown as jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    connectMock.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it('connects once even for concurrent publishes and sends to vector.events', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const publisher = new RabbitPublisher();

    const results = await Promise.all([
      publisher.publish('a.key', { n: 1 }),
      publisher.publish('b.key', { n: 2 }, { persistent: true, contentType: 'application/json' }),
    ]);

    expect(results).toEqual([true, true]);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(broker.channel.publish).toHaveBeenNthCalledWith(
      1,
      'vector.events',
      'a.key',
      Buffer.from(JSON.stringify({ n: 1 })),
    );
    expect(broker.channel.publish).toHaveBeenNthCalledWith(
      2,
      'vector.events',
      'b.key',
      Buffer.from(JSON.stringify({ n: 2 })),
      { persistent: true, contentType: 'application/json' },
    );
    await publisher.onModuleDestroy();
  });

  it('reconnects after 5s when the channel closes', async () => {
    const first = fakeBroker();
    const second = fakeBroker();
    connectMock
      .mockResolvedValueOnce(first.connection)
      .mockResolvedValueOnce(second.connection);
    const publisher = new RabbitPublisher();
    await publisher.onModuleInit();
    expect(connectMock).toHaveBeenCalledTimes(1);

    first.chanHandlers.close();
    await jest.advanceTimersByTimeAsync(4_999);
    expect(connectMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(connectMock).toHaveBeenCalledTimes(2);

    expect(await publisher.publish('k', {})).toBe(true);
    expect(second.channel.publish).toHaveBeenCalledTimes(1);
    await publisher.onModuleDestroy();
  });

  it('keeps retrying every 5s while the broker is down and returns false', async () => {
    connectMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const publisher = new RabbitPublisher();

    expect(await publisher.publish('k', {})).toBe(false);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(connectMock).toHaveBeenCalledTimes(2);
    await publisher.onModuleDestroy();
  });

  it('does not reconnect after shutdown', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const publisher = new RabbitPublisher();
    await publisher.onModuleInit();

    await publisher.onModuleDestroy();
    broker.chanHandlers.close();
    await jest.advanceTimersByTimeAsync(10_000);

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(broker.channel.close).toHaveBeenCalled();
    expect(await publisher.publish('k', {})).toBe(false);
  });

  it('returns false when channel.publish throws', async () => {
    const broker = fakeBroker();
    broker.channel.publish.mockImplementation(() => {
      throw new Error('channel closed');
    });
    connectMock.mockResolvedValue(broker.connection);
    const publisher = new RabbitPublisher();

    expect(await publisher.publish('k', {})).toBe(false);
    await publisher.onModuleDestroy();
  });
});

describe('RabbitPublisher.publishConfirmed', () => {
  const connectMock = connect as unknown as jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    connectMock.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  /** Cho phép test điều khiển từng callback confirm. */
  function captureCallbacks(broker: ReturnType<typeof fakeBroker>) {
    const calls: Array<{ options: any; cb: (err?: Error) => void }> = [];
    broker.confirmChannel.publish.mockImplementation(
      (_ex: string, _key: string, _buf: Buffer, options: any, cb: any) => {
        calls.push({ options, cb });
      },
    );
    return calls;
  }

  it('resolves on confirm and keeps persistent/mandatory/contentType/messageId', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const calls = captureCallbacks(broker);
    const publisher = new RabbitPublisher();

    const done = publisher.publishConfirmed('task.status.changed', { a: 1 }, 'evt-1');
    await jest.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].options).toEqual({
      persistent: true,
      mandatory: true,
      contentType: 'application/json',
      messageId: 'evt-1',
    });
    expect(broker.confirmChannel.publish.mock.calls[0].slice(0, 3)).toEqual([
      'vector.events',
      'task.status.changed',
      Buffer.from(JSON.stringify({ a: 1 })),
    ]);
    calls[0].cb();
    await expect(done).resolves.toBeUndefined();
    await publisher.onModuleDestroy();
  });

  it('rejects when the broker nacks and keeps the channel', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const calls = captureCallbacks(broker);
    const publisher = new RabbitPublisher();

    const done = publisher.publishConfirmed('k', {}, 'evt-1');
    const assertion = expect(done).rejects.toThrow('nack');
    await jest.advanceTimersByTimeAsync(0);
    calls[0].cb(new Error('nack'));
    await assertion;

    const next = publisher.publishConfirmed('k', {}, 'evt-2');
    await jest.advanceTimersByTimeAsync(0);
    calls[1].cb();
    await next;
    expect(broker.connection.createConfirmChannel).toHaveBeenCalledTimes(1);
    await publisher.onModuleDestroy();
  });

  it('rejects as unroutable when the broker returns the same messageId', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const calls = captureCallbacks(broker);
    const publisher = new RabbitPublisher();

    const done = publisher.publishConfirmed('driver.assigned', {}, 'evt-1');
    const assertion = expect(done).rejects.toThrow(
      'RabbitMQ returned unroutable driver.assigned event',
    );
    await jest.advanceTimersByTimeAsync(0);
    broker.confirmHandlers.return({ properties: { messageId: 'evt-1' } });
    calls[0].cb();
    await assertion;
    await publisher.onModuleDestroy();
  });

  it('rejects after the confirm timeout and reopens the channel next time', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const calls = captureCallbacks(broker);
    const publisher = new RabbitPublisher();

    const done = publisher.publishConfirmed('k', {}, 'evt-1');
    const assertion = expect(done).rejects.toThrow('RabbitMQ confirm timeout');
    await jest.advanceTimersByTimeAsync(9_999);
    await jest.advanceTimersByTimeAsync(1);
    await assertion;
    expect(broker.confirmChannel.close).toHaveBeenCalled();

    const next = publisher.publishConfirmed('k', {}, 'evt-2');
    await jest.advanceTimersByTimeAsync(0);
    expect(broker.connection.createConfirmChannel).toHaveBeenCalledTimes(2);
    calls[1].cb();
    await next;
    await publisher.onModuleDestroy();
  });

  it('keeps return flags separate for concurrent publishes on one channel', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const calls = captureCallbacks(broker);
    const publisher = new RabbitPublisher();

    const a = publisher.publishConfirmed('task.status.changed', {}, 'evt-A');
    const b = publisher.publishConfirmed('driver.assigned', {}, 'evt-B');
    const aResult = a.then(
      () => 'ok',
      (e: Error) => e.message,
    );
    const bResult = b.then(
      () => 'ok',
      (e: Error) => e.message,
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(broker.connection.createConfirmChannel).toHaveBeenCalledTimes(1);
    expect(
      broker.confirmChannel.on.mock.calls.filter(([e]) => e === 'return'),
    ).toHaveLength(1);

    broker.confirmHandlers.return({ properties: { messageId: 'evt-B' } });
    calls[0].cb();
    calls[1].cb();

    expect(await aResult).toBe('ok');
    expect(await bResult).toBe(
      'RabbitMQ returned unroutable driver.assigned event',
    );
    await publisher.onModuleDestroy();
  });

  it('drops a closed confirm channel and opens a new one next time', async () => {
    const broker = fakeBroker();
    connectMock.mockResolvedValue(broker.connection);
    const calls = captureCallbacks(broker);
    const publisher = new RabbitPublisher();

    const first = publisher.publishConfirmed('k', {}, 'evt-1');
    await jest.advanceTimersByTimeAsync(0);
    calls[0].cb();
    await first;

    broker.confirmHandlers.close();
    const second = publisher.publishConfirmed('k', {}, 'evt-2');
    await jest.advanceTimersByTimeAsync(0);
    calls[1].cb();
    await second;
    expect(broker.connection.createConfirmChannel).toHaveBeenCalledTimes(2);
    expect(broker.confirmChannel.assertExchange).toHaveBeenCalledTimes(2);
    await publisher.onModuleDestroy();
  });

  it('rejects when the broker is unreachable', async () => {
    connectMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const publisher = new RabbitPublisher();

    await expect(publisher.publishConfirmed('k', {}, 'evt-1')).rejects.toThrow(
      'RabbitMQ publisher is not connected',
    );
    await publisher.onModuleDestroy();
  });
});
