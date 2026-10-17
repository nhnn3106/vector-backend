import {
  ReasoningProviderSettingsSchema,
  type ReasoningProviderSettings,
} from '../runtime/agent-reasoning.provider';
import { z } from 'zod';
import { parseAgentConfig, type AgentConfig } from '../agent-config';

export const AgentConnectionSchema = z.strictObject({
  host: z.string().min(1).max(253),
  port: z.coerce.number().int().min(1).max(65535),
  database: z.string().min(1).max(63),
  username: z.string().min(1).max(63),
  password: z.string().min(1),
  ssl: z.enum(['true', 'false']).transform((value) => value === 'true'),
});
export type AgentConnection = z.infer<typeof AgentConnectionSchema>;
export type AgentHostSettings = {
  configuration: AgentConfig;
  storage: AgentConnection;
  producer: AgentConnection;
  brokerUrl: string;
  origins: { order: string; fleet: string };
  accessToken: string;
  reasoning?: ReasoningProviderSettings;
  simulation?: {
    locationOrigin: string;
    routingOrigin: string;
    internalApiKey: string;
  };
};
/** Two flags are required. No inherited business credentials or endpoint defaults. */
export function readAgentHostSettings(
  env: NodeJS.ProcessEnv,
): AgentHostSettings | null {
  if (env.AGENT_RUNTIME_OPT_IN !== 'true') return null;
  try {
    if (
      env.AGENT_VRP_SIMULATION_ENABLED !== undefined &&
      !['true', 'false'].includes(env.AGENT_VRP_SIMULATION_ENABLED)
    )
      throw new Error('AGENT_HOST_CONFIG_INVALID');
    const hostKeys = new Set([
      'AGENT_RUNTIME_OPT_IN',
      'AGENT_LLM_ENDPOINT',
      'AGENT_LLM_MODEL',
      'AGENT_LLM_API_KEY',
      'AGENT_LLM_MAX_TOKENS',
      'AGENT_VRP_SIMULATION_ENABLED',
      'AGENT_LOCATION_ORIGIN',
      'AGENT_ROUTING_ORIGIN',
      'AGENT_SIMULATION_INTERNAL_API_KEY',
      'AGENT_RABBITMQ_URL',
      'AGENT_ORDER_ORIGIN',
      'AGENT_FLEET_ORIGIN',
      'AGENT_SERVICE_ACCESS_TOKEN',
      ...['AGENT_STORAGE', 'AGENT_PRODUCER'].flatMap((prefix) =>
        ['HOST', 'PORT', 'DATABASE', 'USERNAME', 'PASSWORD', 'SSL'].map(
          (key) => `${prefix}_${key}`,
        ),
      ),
    ]);
    // Keep C1's closed configuration parser intact. Only these explicit host keys
    // are separated; unknown AGENT_* keys still fail its security gate.
    const configuration = parseAgentConfig(
      Object.fromEntries(
        Object.entries(env).filter(([key]) => !hostKeys.has(key)),
      ),
    );
    if (!configuration.enabled) throw new Error('AGENT_HOST_CONFIG_INVALID');
    if (configuration.llmEnabled && env.AGENT_VRP_SIMULATION_ENABLED !== 'true')
      throw new Error('AGENT_REASONING_REQUIRES_SIMULATION');
    const connection = (prefix: string) =>
      AgentConnectionSchema.parse({
        host: env[`${prefix}_HOST`],
        port: env[`${prefix}_PORT`],
        database: env[`${prefix}_DATABASE`],
        username: env[`${prefix}_USERNAME`],
        password: env[`${prefix}_PASSWORD`],
        ssl: env[`${prefix}_SSL`],
      });
    const storage = connection('AGENT_STORAGE'),
      producer = connection('AGENT_PRODUCER');
    if (
      storage.database === producer.database &&
      storage.host === producer.host &&
      storage.port === producer.port
    )
      throw new Error('AGENT_STORAGE_MUST_BE_SEPARATE');
    const brokerUrl = z.string().url().parse(env.AGENT_RABBITMQ_URL);
    if (!['amqp:', 'amqps:'].includes(new URL(brokerUrl).protocol))
      throw new Error('AGENT_BROKER_URL_INVALID');
    const origin = (value: unknown) => {
      const parsed = z.string().url().parse(value);
      const url = new URL(parsed);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      )
        throw new Error('AGENT_ORIGIN_INVALID');
      return url.origin;
    };
    const accessToken = z
      .string()
      .regex(/^[A-Za-z0-9._~-]+$/)
      .parse(env.AGENT_SERVICE_ACCESS_TOKEN);
    return {
      configuration,
      storage,
      producer,
      brokerUrl,
      origins: {
        order: origin(env.AGENT_ORDER_ORIGIN),
        fleet: origin(env.AGENT_FLEET_ORIGIN),
      },
      accessToken,
      ...(configuration.llmEnabled
        ? {
            reasoning: ReasoningProviderSettingsSchema.parse({
              endpoint: env.AGENT_LLM_ENDPOINT,
              model: env.AGENT_LLM_MODEL,
              apiKey: env.AGENT_LLM_API_KEY,
              maxTokens: env.AGENT_LLM_MAX_TOKENS ?? '1024',
            }),
          }
        : {}),
      ...(env.AGENT_VRP_SIMULATION_ENABLED === 'true'
        ? {
            simulation: {
              locationOrigin: origin(env.AGENT_LOCATION_ORIGIN),
              routingOrigin: origin(env.AGENT_ROUTING_ORIGIN),
              internalApiKey: z
                .string()
                .min(1)
                .parse(env.AGENT_SIMULATION_INTERNAL_API_KEY),
            },
          }
        : {}),
    };
  } catch {
    throw new Error('AGENT_HOST_CONFIG_INVALID');
  }
}
