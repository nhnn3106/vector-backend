import { createAgentSimulationHttp } from '../runtime/agent-simulation.http';
import { randomUUID } from 'node:crypto';
import { connect, type Channel, type ChannelModel } from 'amqplib';
import type { AgentHostSettings } from './agent-host.config';
import { createAgentHostDataSource } from './agent-host.data-source';
import {
  createAgentBusinessRead,
  createAgentStorageSafetyCheck,
} from '../runtime/agent-runtime-safety';
import { createAgentBackendGet } from '../runtime/agent-backend-get';
import { composeAgentAdvisoryRuntime } from '../runtime/agent-runtime.composition';
import { AgentCaseReader } from './agent-case.reader';

export interface AgentHostSession {
  reader: AgentCaseReader;
  close(): Promise<void>;
}
/** Only the opted-in lifecycle calls this; no AppModule/business DataSource reuse. */
export async function openAgentHostSession(
  settings: AgentHostSettings,
  reportFailure: (code: string) => void,
): Promise<AgentHostSession> {
  const storage = createAgentHostDataSource(settings.storage, 'storage');
  const producer = createAgentHostDataSource(settings.producer, 'producer');
  let connection: ChannelModel | undefined,
    channel: Channel | undefined,
    runtime: ReturnType<typeof composeAgentAdvisoryRuntime> | undefined;
  let closing = false,
    broken = false;
  let stage = 'AGENT_STORAGE_CONNECT';
  const lost = () => {
    if (!closing) {
      broken = true;
      reportFailure('AGENT_BROKER_UNAVAILABLE');
    }
  };
  const close = async () => {
    closing = true;
    try {
      if (runtime) await runtime.stop();
    } catch {
      reportFailure('AGENT_RUNTIME_STOP_FAILED');
    }
    // Close broker before connections if cancellation fails, then drain writes.
    if (channel) await channel.close().catch(() => undefined);
    if (connection) await connection.close().catch(() => undefined);
    const results = await Promise.allSettled([
      storage.isInitialized ? storage.destroy() : Promise.resolve(),
      producer.isInitialized ? producer.destroy() : Promise.resolve(),
    ]);
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('AGENT_HOST_CLEANUP_FAILED');
  };
  try {
    await storage.initialize();
    stage = 'AGENT_PRODUCER_CONNECT';
    await producer.initialize();
    stage = 'AGENT_DATABASE_SAFETY';
    const storageSafety = createAgentStorageSafetyCheck(storage, {
      database: settings.storage.database,
      username: settings.storage.username,
    });
    const producerRead = createAgentBusinessRead(
      producer,
      {
        database: settings.producer.database,
        username: settings.producer.username,
      },
      settings.configuration.readTimeoutMs,
    );
    // DB identity/privilege checks precede any broker topology changes.
    await storageSafety();
    await producerRead('SELECT 1', []);
    stage = 'AGENT_BROKER_CONNECT';
    const broker = new URL(settings.brokerUrl);
    broker.searchParams.set('heartbeat', '10');
    connection = await connect(broker.toString(), { timeout: 3000 });
    connection.on('error', lost);
    connection.on('close', lost);
    stage = 'AGENT_CHANNEL_CREATE';
    channel = await connection.createChannel();
    channel.on('error', lost);
    channel.on('close', lost);
    runtime = composeAgentAdvisoryRuntime({
      storage,
      configuration: settings.configuration,
      producerRead,
      backendGet: createAgentBackendGet({
        origins: settings.origins,
        authorization: () => Promise.resolve(`Bearer ${settings.accessToken}`),
        timeoutMs: settings.configuration.readTimeoutMs,
      }),
      ...(settings.simulation
        ? {
            simulationHttp: createAgentSimulationHttp({
              origins: {
                ...settings.origins,
                location: settings.simulation.locationOrigin,
                routing: settings.simulation.routingOrigin,
              },
              accessToken: settings.accessToken,
              internalApiKey: settings.simulation.internalApiKey,
              readTimeoutMs: settings.configuration.readTimeoutMs,
              simulationTimeoutMs: settings.configuration.simulationTimeoutMs,
            }),
          }
        : {}),
      ...(settings.reasoning ? { reasoningSettings: settings.reasoning } : {}),
      channel,
      owner: randomUUID(),
      verifyRuntimeSafety: async () => {
        await storageSafety();
        await producerRead('SELECT 1', []);
      },
      reportFailure: (code) => {
        if (
          ['AGENT_CONSUMER_CANCELLED', 'AGENT_CHANNEL_UNAVAILABLE'].includes(
            code,
          )
        )
          lost();
        else reportFailure(code);
      },
    });
    stage = 'AGENT_RUNTIME_START';
    await runtime.start();
    if (broken) throw new Error('AGENT_BROKER_UNAVAILABLE');
    return {
      reader: new AgentCaseReader(storage, runtime.runs, runtime.decisions),
      close,
    };
  } catch {
    reportFailure(stage);
    await close();
    throw new Error('AGENT_HOST_CONNECTION_FAILED');
  }
}
