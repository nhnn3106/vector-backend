/* eslint-disable @typescript-eslint/require-await -- Offline host ports. */
import type { DataSource } from 'typeorm';
import type { Channel, ConsumeMessage } from 'amqplib';
import { parseAgentConfig } from '../agent-config';
import { AgentAdvisoryOrchestrator } from './agent-advisory.orchestrator';
import { AgentRunRepository } from '../persistence/agent-run.repository';
import { composeAgentAdvisoryRuntime } from './agent-runtime.composition';
function fixture() {
  let deliver: ((message: ConsumeMessage | null) => void) | undefined;
  const channel = {
    assertExchange: jest.fn(async () => undefined),
    assertQueue: jest.fn(async () => undefined),
    bindQueue: jest.fn(async () => undefined),
    prefetch: jest.fn(async () => undefined),
    consume: jest.fn(async (_queue: string, callback: typeof deliver) => {
      deliver = callback;
      return { consumerTag: 'fixture' };
    }),
    cancel: jest.fn(async () => undefined),
    ack: jest.fn(),
    nack: jest.fn(),
  };
  const safety = jest.fn(async () => undefined);
  const runtime = composeAgentAdvisoryRuntime({
    storage: {
      options: {
        type: 'postgres',
        synchronize: false,
        migrationsRun: false,
        dropSchema: false,
        installExtensions: false,
      },
    } as unknown as DataSource,
    configuration: parseAgentConfig({ AGENT_ENABLED: 'true' }),
    producerRead: async () => [],
    backendGet: async () => null,
    channel: channel as unknown as Channel,
    owner: '00000000-0000-4000-8000-000000000001',
    verifyRuntimeSafety: safety,
    reportFailure: jest.fn(),
  });
  return { channel, safety, runtime, deliver: () => deliver! };
}
afterEach(() => jest.restoreAllMocks());
describe('explicit runtime lifecycle offline', () => {
  it('drains an actual worker tick before shutdown completes', async () => {
    let release!: (value: null) => void;
    const pending = new Promise<null>((resolve) => {
      release = resolve;
    });
    jest
      .spyOn(AgentRunRepository.prototype, 'claimNext')
      .mockReturnValue(pending);
    const f = fixture();
    await f.runtime.start();
    let stopped = false;
    const stopping = f.runtime.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(stopped).toBe(false);
    release(null);
    await stopping;
    expect(stopped).toBe(true);
  });
  it('does no startup IO and refuses broker changes when safety verification fails', async () => {
    const f = fixture();
    expect(f.safety).not.toHaveBeenCalled();
    expect(f.channel.assertExchange).not.toHaveBeenCalled();
    f.safety.mockRejectedValue(new Error('AGENT_RUNTIME_IDENTITY_UNSAFE'));
    await expect(f.runtime.start()).rejects.toThrow(
      'AGENT_RUNTIME_IDENTITY_UNSAFE',
    );
    expect(f.channel.assertExchange).not.toHaveBeenCalled();
    await f.runtime.stop();
  });
  it('drains in-flight durable admission before shutdown completes', async () => {
    jest
      .spyOn(AgentAdvisoryOrchestrator.prototype, 'tick')
      .mockResolvedValue(null);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest
      .spyOn(AgentAdvisoryOrchestrator.prototype, 'admit')
      .mockImplementation(async () => {
        await pending;
        return { replayed: true, run: {} as never };
      });
    const f = fixture();
    await f.runtime.start();
    f.deliver()({ content: Buffer.from('{}') } as ConsumeMessage);
    let stopped = false;
    const stopping = f.runtime.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(f.channel.ack).toHaveBeenCalledTimes(1);
    expect(f.channel.cancel).toHaveBeenCalledWith('fixture');
  });
});
