import { AgentReasoningRunner } from './agent-reasoning.runner';
import {
  createReasoningProvider,
  type ReasoningProviderSettings,
} from './agent-reasoning.provider';
import {
  AgentVrpSimulation,
  type AgentSimulationHttp,
} from './agent-vrp.simulation';
import { AgentMultiVehicleVrpSimulation } from './agent-multi-vehicle-vrp.simulation';
import type { Channel } from 'amqplib';
import type { DataSource } from 'typeorm';
import { AgentConfigSchema, type AgentConfig } from '../agent-config';
import { AgentRunRepository } from '../persistence/agent-run.repository';
import { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import { AgentAdvisoryOrchestrator } from './agent-advisory.orchestrator';
import { AgentEventConsumer } from './agent-event.consumer';
import {
  AgentProductionReadPorts,
  type AgentBusinessRead,
  type AgentBackendGet,
} from './agent-production-read.ports';

/** Prepared host composition only. Calling start changes broker topology and Agent
 * storage and therefore requires operator activation approval. AppModule is untouched.
 * The host owns connection identity/role verification, reconnect and shutdown.
 */
export function composeAgentAdvisoryRuntime(input: {
  storage: DataSource;
  configuration: AgentConfig;
  producerRead: AgentBusinessRead;
  backendGet: AgentBackendGet;
  simulationHttp?: AgentSimulationHttp;
  reasoningSettings?: ReasoningProviderSettings;
  channel: Channel;
  owner: string;
  verifyRuntimeSafety: () => Promise<void>;
  reportFailure: (code: string) => void;
}) {
  const config = AgentConfigSchema.parse(input.configuration);
  const runs = new AgentRunRepository(input.storage, config);
  const decisions = new AgentDecisionRepository(input.storage);
  const ports = new AgentProductionReadPorts(
    input.producerRead,
    input.backendGet,
  );
  const orchestrator = new AgentAdvisoryOrchestrator(
    runs,
    decisions,
    ports,
    input.owner,
    undefined,
    input.simulationHttp
      ? new AgentVrpSimulation(input.producerRead, input.simulationHttp)
      : undefined,
    input.simulationHttp && config.multiVehicleSplitEnabled
      ? new AgentMultiVehicleVrpSimulation(
          input.producerRead,
          input.simulationHttp,
        )
      : undefined,
    input.reasoningSettings &&
      config.llmEnabled &&
      config.liveInferenceGate === 'OPERATOR_APPROVED'
      ? new AgentReasoningRunner(
          runs,
          createReasoningProvider(input.reasoningSettings, { approved: true }),
          input.reasoningSettings.model,
          config.modelTimeoutMs,
        )
      : undefined,
  );
  const consumer = new AgentEventConsumer(
    input.channel,
    orchestrator,
    input.reportFailure,
  );
  let state: 'STOPPED' | 'STARTING' | 'RUNNING' | 'STOPPING' = 'STOPPED';
  return {
    runs,
    decisions,
    async start() {
      if (!config.enabled) throw new Error('AGENT_DISABLED');
      if (state !== 'STOPPED') throw new Error('AGENT_RUNTIME_ALREADY_STARTED');
      state = 'STARTING';
      try {
        await input.verifyRuntimeSafety();
        await consumer.start();
        orchestrator.startWorker(input.reportFailure);
        state = 'RUNNING';
      } catch (error) {
        orchestrator.stopWorker();
        await consumer.stop();
        state = 'STOPPED';
        throw error;
      }
    },
    async stop() {
      if (state === 'STARTING' || state === 'STOPPING')
        throw new Error('AGENT_RUNTIME_LIFECYCLE_BUSY');
      if (state === 'STOPPED') return;
      state = 'STOPPING';
      orchestrator.stopWorker();
      try {
        await consumer.stop();
      } finally {
        await orchestrator.drainWorker();
        state = 'STOPPED';
      }
    },
  };
}
