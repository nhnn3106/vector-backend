import { connect } from 'amqplib';
import { RabbitPublisher } from './rabbit-publisher.service';

jest.mock('amqplib', () => ({ connect: jest.fn() }));

type Handlers = Record<string, (...args: any[]) => void>;

function fakeBroker() {
  const connHandlers: Handlers = {};
  const chanHandlers: Handlers = {};
  const channel = {
    publish: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
    on: jest.fn((event: string, fn: any) => {
      chanHandlers[event] = fn;
    }),
  };
  const connection = {
    createChannel: jest.fn().mockResolvedValue(channel),
    close: jest.fn().mockResolvedValue(undefined),
    on: jest.fn((event: string, fn: any) => {
      connHandlers[event] = fn;
    }),
  };
  return { channel, connection, connHandlers, chanHandlers };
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
