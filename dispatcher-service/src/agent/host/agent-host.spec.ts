/* eslint-disable @typescript-eslint/require-await -- Offline host dependency doubles. */
import { Logger } from '@nestjs/common';
import { readAgentHostSettings } from './agent-host.config';
import type { AgentHostSettings } from './agent-host.config';
import { createAgentHostDataSource } from './agent-host.data-source';
import {
  AgentHostService,
  type AgentHostDependencies,
} from './agent-host.service';
import { type AgentHostSession } from './agent-host.connections';
const env = () => ({
  AGENT_RUNTIME_OPT_IN: 'true',
  AGENT_ENABLED: 'true',
  AGENT_STORAGE_HOST: 'storage.test',
  AGENT_STORAGE_PORT: '5432',
  AGENT_STORAGE_DATABASE: 'agent_test',
  AGENT_STORAGE_USERNAME: 'agent_writer',
  AGENT_STORAGE_PASSWORD: 'synthetic',
  AGENT_STORAGE_SSL: 'false',
  AGENT_PRODUCER_HOST: 'producer.test',
  AGENT_PRODUCER_PORT: '5432',
  AGENT_PRODUCER_DATABASE: 'dispatch_test',
  AGENT_PRODUCER_USERNAME: 'agent_reader',
  AGENT_PRODUCER_PASSWORD: 'synthetic',
  AGENT_PRODUCER_SSL: 'false',
  AGENT_RABBITMQ_URL: 'amqp://broker.test',
  AGENT_ORDER_ORIGIN: 'http://order.test',
  AGENT_FLEET_ORIGIN: 'http://fleet.test',
  AGENT_SERVICE_ACCESS_TOKEN: 'synthetic',
});
const settings = () => readAgentHostSettings(env())!;
describe('Agent host configuration and isolated sources offline', () => {
  it.each([undefined, 'false', '', 'TRUE'])(
    'defaults opt-in %s to no host settings',
    (flag) =>
      expect(
        readAgentHostSettings({ ...env(), AGENT_RUNTIME_OPT_IN: flag }),
      ).toBeNull(),
  );
  it('requires explicit separate targets and never inherits business credentials', () => {
    expect(() =>
      readAgentHostSettings({ ...env(), AGENT_UNKNOWN_SETTING: 'true' }),
    ).toThrow('AGENT_HOST_CONFIG_INVALID');
    expect(() =>
      readAgentHostSettings({
        ...env(),
        AGENT_STORAGE_PASSWORD: undefined,
        DB_PASSWORD: 'synthetic',
      }),
    ).toThrow('AGENT_HOST_CONFIG_INVALID');
    expect(() =>
      readAgentHostSettings({
        ...env(),
        AGENT_STORAGE_HOST: 'producer.test',
        AGENT_STORAGE_DATABASE: 'dispatch_test',
      }),
    ).toThrow('AGENT_HOST_CONFIG_INVALID');
  });
  it('declares three migrations without initializing or auto-running any', () => {
    const config = settings();
    const source = createAgentHostDataSource(config.storage, 'storage');
    expect(source.isInitialized).toBe(false);
    expect(source.options).toMatchObject({
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      logging: false,
    });
    expect(source.options.migrations).toHaveLength(3);
    const reader = createAgentHostDataSource(config.producer, 'producer');
    expect(reader.options.entities).toEqual([]);
    expect(reader.options.migrations).toEqual([]);
    expect(reader.options.extra as Record<string, unknown>).toMatchObject({
      options: '-c default_transaction_read_only=on',
    });
  });
});
describe('opt-in lifecycle and broker recovery offline', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
  const fixture = () => {
    const close = jest.fn(async () => undefined);
    const session = {
      reader: { recent: jest.fn(async () => []) },
      close,
    } as unknown as AgentHostSession;
    const open = jest.fn<
      Promise<AgentHostSession>,
      [AgentHostSettings, (code: string) => void]
    >(async () => session);
    const dependencies: AgentHostDependencies = {
      settings: () => settings(),
      open,
    };
    return {
      close,
      session,
      dependencies,
      open,
      host: new AgentHostService(dependencies),
    };
  };
  it('does not open any dependencies when disabled', async () => {
    const f = fixture();
    f.dependencies.settings = () => null;
    await f.host.start();
    expect(f.host.status()).toEqual({
      available: false,
      code: 'AGENT_DISABLED',
    });
    expect(f.open).not.toHaveBeenCalled();
    await f.host.onModuleDestroy();
  });
  it('retries a failed broker only after the bounded delay and stops retries on shutdown', async () => {
    const f = fixture();
    f.open.mockRejectedValueOnce(new Error('synthetic failure'));
    await f.host.start();
    expect(f.host.status().available).toBe(false);
    await jest.advanceTimersByTimeAsync(5000);
    expect(f.host.status().available).toBe(true);
    await f.host.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(10000);
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it('retires the old session once on repeated broker failure before opening another', async () => {
    const f = fixture();
    await f.host.start();
    const report = f.open.mock.calls[0][1];
    report('AGENT_BROKER_UNAVAILABLE');
    report('AGENT_BROKER_UNAVAILABLE');
    expect(f.host.status().available).toBe(false);
    await jest.advanceTimersByTimeAsync(5000);
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.open).toHaveBeenCalledTimes(2);
    await f.host.onModuleDestroy();
  });
  it('closes a session which finishes opening during shutdown without exposing it', async () => {
    const f = fixture();
    let resolve!: (session: AgentHostSession) => void;
    f.dependencies.open = () =>
      new Promise((value) => {
        resolve = value;
      });
    const opening = f.host.start();
    const shutdown = f.host.onModuleDestroy();
    resolve(f.session);
    await Promise.all([opening, shutdown]);
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.host.status().available).toBe(false);
  });
  it('does not retry after a cleanup failure', async () => {
    const f = fixture();
    f.open.mockRejectedValue(new Error('AGENT_HOST_CLEANUP_FAILED'));
    await f.host.start();
    await jest.advanceTimersByTimeAsync(15000);
    expect(f.open).toHaveBeenCalledTimes(1);
    await f.host.onModuleDestroy();
  });
});
