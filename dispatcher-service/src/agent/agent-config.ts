import { z } from 'zod';
import {
  AGENT_HARD_CAPS,
  ProviderPrivacyPolicySchema,
} from './contracts/agent.schemas';

const bounded = (cap: number, minimum = 1) => z.int().min(minimum).max(cap);
export const AgentConfigSchema = z
  .strictObject({
    enabled: z.boolean(),
    llmEnabled: z.boolean(),
    retentionEnabled: z.boolean(),
    multiVehicleSplitEnabled: z.boolean(),
    cascadingRejectionEnabled: z.boolean(),
    maxToolExecutions: bounded(AGENT_HARD_CAPS.toolExecutions),
    maxToolProjectionBytes: bounded(AGENT_HARD_CAPS.toolProjectionBytes),
    maxInputProjectionBytes: bounded(AGENT_HARD_CAPS.inputProjectionBytes),
    maxInfrastructureAttempts: bounded(AGENT_HARD_CAPS.infrastructureAttempts),
    maxModelAttempts: bounded(AGENT_HARD_CAPS.modelAttempts),
    runTimeoutMs: bounded(AGENT_HARD_CAPS.runTimeoutMs),
    leaseMs: bounded(AGENT_HARD_CAPS.leaseMs),
    heartbeatMs: bounded(AGENT_HARD_CAPS.heartbeatMs),
    modelTimeoutMs: bounded(AGENT_HARD_CAPS.modelTimeoutMs),
    readTimeoutMs: bounded(AGENT_HARD_CAPS.readTimeoutMs),
    simulationTimeoutMs: bounded(AGENT_HARD_CAPS.simulationTimeoutMs),
    dailyQuota: bounded(AGENT_HARD_CAPS.dailyQuota, 0),
    proactiveQuota: bounded(AGENT_HARD_CAPS.proactiveQuota, 0),
    reactiveQuota: bounded(AGENT_HARD_CAPS.reactiveQuota, 0),
    attemptsPerMinute: bounded(AGENT_HARD_CAPS.attemptsPerMinute),
    initialModelReservation: z.literal(2),
    evidenceRetentionDays: z.literal(30),
    historyRetentionDays: z.literal(90),
    admissionGuaranteeDays: z.literal(90),
    protectActiveWorkflows: z.literal(true),
    privacy: ProviderPrivacyPolicySchema,
    primaryModel: z.literal('nvidia/nemotron-3-super-120b-a12b:free'),
    secondaryModel: z.literal('apodex/apodex-1.1-mini:free'),
    primaryProvider: z.literal('nvidia'),
    secondaryProvider: z.literal('novita/bf16'),
    liveInferenceGate: z.enum(['BLOCKED_LIVE_INFERENCE', 'OPERATOR_APPROVED']),
  })
  .superRefine((config, ctx) => {
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', message });
    if (
      (config.llmEnabled ||
        config.retentionEnabled ||
        config.cascadingRejectionEnabled) &&
      !config.enabled
    )
      issue('Child flags require Agent enabled');
    if (config.multiVehicleSplitEnabled && !config.enabled)
      issue('Multi-vehicle split requires Agent enabled');
    if (config.llmEnabled && config.liveInferenceGate !== 'OPERATOR_APPROVED')
      issue('BLOCKED_LIVE_INFERENCE');
    if (config.maxToolProjectionBytes > config.maxInputProjectionBytes)
      issue('Tool projection exceeds input budget');
    if (
      config.leaseMs <= config.runTimeoutMs ||
      config.heartbeatMs * 2 >= config.leaseMs
    )
      issue('Invalid lease or heartbeat relationship');
    if (
      [
        config.modelTimeoutMs,
        config.readTimeoutMs,
        config.simulationTimeoutMs,
      ].some((timeout) => timeout > config.runTimeoutMs)
    )
      issue('Operation timeout exceeds execution budget');
    if (config.proactiveQuota + config.reactiveQuota > config.dailyQuota)
      issue('Pool limits exceed global limit');
  });
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

const defaults = Object.freeze({
  enabled: false,
  llmEnabled: false,
  retentionEnabled: false,
  multiVehicleSplitEnabled: false,
  cascadingRejectionEnabled: false,
  maxToolExecutions: 8,
  maxToolProjectionBytes: 8192,
  maxInputProjectionBytes: 49152,
  maxInfrastructureAttempts: 3,
  maxModelAttempts: 4,
  runTimeoutMs: 90000,
  leaseMs: 120000,
  heartbeatMs: 20000,
  modelTimeoutMs: 20000,
  readTimeoutMs: 3000,
  simulationTimeoutMs: 10000,
  dailyQuota: 30,
  proactiveQuota: 20,
  reactiveQuota: 10,
  attemptsPerMinute: 10,
  initialModelReservation: 2 as const,
  evidenceRetentionDays: 30 as const,
  historyRetentionDays: 90 as const,
  admissionGuaranteeDays: 90 as const,
  protectActiveWorkflows: true as const,
  primaryModel: 'nvidia/nemotron-3-super-120b-a12b:free' as const,
  secondaryModel: 'apodex/apodex-1.1-mini:free' as const,
  primaryProvider: 'nvidia' as const,
  secondaryProvider: 'novita/bf16' as const,
  liveInferenceGate: 'BLOCKED_LIVE_INFERENCE' as const,
});
const booleanKeys = {
  AGENT_ENABLED: 'enabled',
  AGENT_LLM_ENABLED: 'llmEnabled',
  AGENT_RETENTION_ENABLED: 'retentionEnabled',
  AGENT_MULTI_VEHICLE_SPLIT_ENABLED: 'multiVehicleSplitEnabled',
  AGENT_CASCADING_REJECTION_ENABLED: 'cascadingRejectionEnabled',
} as const;
const integerKeys = {
  AGENT_MAX_TOOL_EXECUTIONS: 'maxToolExecutions',
  AGENT_MAX_TOOL_PROJECTION_BYTES: 'maxToolProjectionBytes',
  AGENT_MAX_INPUT_PROJECTION_BYTES: 'maxInputProjectionBytes',
  AGENT_MAX_INFRASTRUCTURE_ATTEMPTS: 'maxInfrastructureAttempts',
  AGENT_MAX_MODEL_ATTEMPTS: 'maxModelAttempts',
  AGENT_RUN_TIMEOUT_MS: 'runTimeoutMs',
  AGENT_LEASE_MS: 'leaseMs',
  AGENT_HEARTBEAT_MS: 'heartbeatMs',
  AGENT_MODEL_TIMEOUT_MS: 'modelTimeoutMs',
  AGENT_READ_TIMEOUT_MS: 'readTimeoutMs',
  AGENT_SIMULATION_TIMEOUT_MS: 'simulationTimeoutMs',
  AGENT_DAILY_QUOTA: 'dailyQuota',
  AGENT_PROACTIVE_QUOTA: 'proactiveQuota',
  AGENT_REACTIVE_QUOTA: 'reactiveQuota',
  AGENT_ATTEMPTS_PER_MINUTE: 'attemptsPerMinute',
} as const;

export class AgentConfigurationError extends Error {
  readonly code = 'AGENT_CONFIG_INVALID';
  constructor(readonly field: string) {
    super(`AGENT_CONFIG_INVALID: ${field}`);
    this.name = 'AgentConfigurationError';
  }
}

/** Pure parsing: the caller supplies configuration; importing this module never reads environment or secrets. */
export function parseAgentConfig(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<AgentConfig> {
  const candidate: Record<string, unknown> = {
    ...defaults,
    privacy: { require_parameters: true, data_collection: 'deny', zdr: true },
  };
  for (const [key, field] of Object.entries(booleanKeys)) {
    const value = environment[key];
    if (value === undefined) continue;
    if (value !== 'true' && value !== 'false')
      throw new AgentConfigurationError(key);
    candidate[field] = value === 'true';
  }
  for (const [key, field] of Object.entries(integerKeys)) {
    const value = environment[key];
    if (value === undefined) continue;
    if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw new AgentConfigurationError(key);
    candidate[field] = Number(value);
  }
  // Unsupported Agent options cannot silently override privacy, model IDs, retention or future feature gates.
  const recognized = new Set([
    ...Object.keys(booleanKeys),
    ...Object.keys(integerKeys),
    'AGENT_LLM_LIVE_APPROVED',
  ]);
  for (const key of Object.keys(environment))
    if (
      key.startsWith('AGENT_') &&
      !recognized.has(key) &&
      environment[key] !== undefined
    )
      throw new AgentConfigurationError('unsupportedAgentOption');
  if (
    environment.AGENT_LLM_LIVE_APPROVED !== undefined &&
    !['true', 'false'].includes(environment.AGENT_LLM_LIVE_APPROVED)
  )
    throw new AgentConfigurationError('AGENT_LLM_LIVE_APPROVED');
  if (environment.AGENT_LLM_LIVE_APPROVED === 'true')
    candidate.liveInferenceGate = 'OPERATOR_APPROVED';
  const parsed = AgentConfigSchema.safeParse(candidate);
  if (!parsed.success) {
    // Do not echo values or Zod issues containing supplied configuration.
    throw new AgentConfigurationError(
      parsed.error.issues[0]?.path.join('.') || 'configurationRelationship',
    );
  }
  return Object.freeze({
    ...parsed.data,
    privacy: Object.freeze({ ...parsed.data.privacy }),
  });
}
