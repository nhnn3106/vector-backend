/* eslint-disable @typescript-eslint/require-await -- Synthetic connections never open sockets. */
import { EventEmitter } from 'node:events';
import type { DataSource } from 'typeorm';
import * as amqp from 'amqplib';
import * as factories from './agent-host.data-source';
import * as composition from '../runtime/agent-runtime.composition';
import { openAgentHostSession } from './agent-host.connections';
import { parseAgentConfig } from '../agent-config';
import type { AgentHostSettings } from './agent-host.config';
import type { AgentRunRepository } from '../persistence/agent-run.repository';
import type { AgentDecisionRepository } from '../persistence/agent-decision.repository';
jest.mock('amqplib', () => ({ connect: jest.fn() }));
const settings: AgentHostSettings = {
  configuration: parseAgentConfig({ AGENT_ENABLED: 'true' }),
  storage: {
    host: 'synthetic',
    port: 5432,
    database: 'agent_test',
    username: 'writer',
    password: 'synthetic',
    ssl: false,
  },
  producer: {
    host: 'synthetic',
    port: 5432,
    database: 'producer_test',
    username: 'reader',
    password: 'synthetic',
    ssl: false,
  },
  brokerUrl: 'amqp://synthetic',
  origins: { order: 'http://synthetic-order', fleet: 'http://synthetic-fleet' },
  accessToken: 'synthetic',
};
function source(identity: AgentHostSettings['storage']) {
  type Query = jest.Mock<Promise<unknown>, [string]>;
  type SyntheticSource = {
    options: {
      type: string;
      synchronize: boolean;
      migrationsRun: boolean;
      dropSchema: boolean;
      installExtensions: boolean;
    };
    isInitialized: boolean;
    initialize: jest.Mock<Promise<void>, []>;
    destroy: jest.Mock<Promise<void>, []>;
    query: Query;
    transaction: <T>(
      callback: (manager: { query: Query }) => Promise<T>,
    ) => Promise<T>;
  };
  const value: SyntheticSource = {
    options: {
      type: 'postgres',
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
    },
    isInitialized: false,
    initialize: jest.fn(async () => {
      value.isInitialized = true;
    }),
    destroy: jest.fn(async () => {
      value.isInitialized = false;
    }),
    query: jest.fn(async (sql: string): Promise<unknown> => {
      if (sql.includes('pg_roles'))
        return [
          {
            database: identity.database,
            username: identity.username,
            sessionUsername: identity.username,
            superuser: false,
          },
        ];
      if (sql.includes('has_table_privilege')) return [{ writable: false }];
      if (sql.includes('bool_and') || sql.includes('relkind'))
        return [{ ready: true }];
      return [];
    }),
    transaction: async <T>(
      callback: (manager: { query: Query }) => Promise<T>,
    ): Promise<T> => callback({ query: value.query }),
  };
  return value;
}
function setup() {
  const storage = source(settings.storage),
    producer = source(settings.producer);
  jest
    .spyOn(factories, 'createAgentHostDataSource')
    .mockImplementation(
      (_target, kind) =>
        (kind === 'storage' ? storage : producer) as unknown as DataSource,
    );
  const close = jest.fn(async () => undefined);
  const channel = Object.assign(new EventEmitter(), { close });
  const broker = Object.assign(new EventEmitter(), {
    close: jest.fn(async () => undefined),
    createChannel: jest.fn(async () => channel),
  });
  jest
    .mocked(amqp.connect)
    .mockResolvedValue(broker as unknown as amqp.ChannelModel);
  const runtime = {
    start: jest.fn(async () => undefined),
    stop: jest.fn(async () => undefined),
    runs: {} as AgentRunRepository,
    decisions: {} as AgentDecisionRepository,
  };
  jest
    .spyOn(composition, 'composeAgentAdvisoryRuntime')
    .mockReturnValue(runtime);
  return { storage, producer, channel, broker, runtime };
}
afterEach(() => {
  jest.restoreAllMocks();
  jest.mocked(amqp.connect).mockReset();
});
describe('host connection ownership and cleanup offline', () => {
  it('checks both database roles before broker connect and closes runtime before owned connections', async () => {
    const f = setup();
    const report = jest.fn();
    const session = await openAgentHostSession(settings, report);
    expect(f.producer.query.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(amqp.connect).mock.invocationCallOrder[0],
    );
    f.channel.emit('error', new Error('synthetic'));
    expect(report).toHaveBeenCalledWith('AGENT_BROKER_UNAVAILABLE');
    await session.close();
    expect(f.runtime.stop.mock.invocationCallOrder[0]).toBeLessThan(
      f.storage.destroy.mock.invocationCallOrder[0],
    );
    expect(f.storage.destroy).toHaveBeenCalledTimes(1);
    expect(f.producer.destroy).toHaveBeenCalledTimes(1);
    const count = report.mock.calls.length;
    f.channel.emit('close');
    expect(report).toHaveBeenCalledTimes(count);
  });
  it('cleans initialized storage after producer initialization fails and never connects broker', async () => {
    const f = setup();
    f.producer.initialize.mockRejectedValueOnce(new Error('synthetic'));
    await expect(openAgentHostSession(settings, jest.fn())).rejects.toThrow(
      'AGENT_HOST_CONNECTION_FAILED',
    );
    expect(f.storage.destroy).toHaveBeenCalledTimes(1);
    expect(amqp.connect).not.toHaveBeenCalled();
  });
  it('attempts both database cleanups and surfaces cleanup failure rather than retrying silently', async () => {
    const f = setup();
    const session = await openAgentHostSession(settings, jest.fn());
    f.storage.destroy.mockRejectedValueOnce(new Error('synthetic'));
    await expect(session.close()).rejects.toThrow('AGENT_HOST_CLEANUP_FAILED');
    expect(f.producer.destroy).toHaveBeenCalledTimes(1);
  });
});
