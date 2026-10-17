import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  DispatchReasoningRecommendationSchema,
  validateReasoningRecommendation,
} from '../contracts/dispatch-reasoning.schemas';
import { syntheticReasoningInput } from './synthetic-reasoning.fixture';
export { syntheticReasoningInput } from './synthetic-reasoning.fixture';
import {
  geminiSmokeJsonSchema,
  runGeminiSyntheticSmoke,
} from './gemini-reasoning-smoke.provider';
import {
  GEMINI_SMOKE_ENDPOINT,
  GEMINI_SMOKE_MODEL,
  GeminiSmokeConfigurationSchema,
} from '../contracts/gemini-smoke.contracts';
import {
  createReasoningProvider,
  providerForModel,
  ReasoningProviderSettingsSchema,
  ReasoningProviderError,
} from '../runtime/agent-reasoning.provider';

export const OPENROUTER_SMOKE_ENDPOINT =
  'https://openrouter.ai/api/v1/chat/completions';
const productionFlags = [
  'AGENT_RUNTIME_OPT_IN',
  'AGENT_ENABLED',
  'AGENT_LLM_ENABLED',
  'AGENT_LLM_LIVE_APPROVED',
  'AGENT_RETENTION_ENABLED',
];
export function expectedReasoningJsonSchema() {
  return z.toJSONSchema(DispatchReasoningRecommendationSchema, {
    unrepresentable: 'any',
  });
}
type Usage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};
type Metadata = {
  usage: Usage | null;
  usageStatus: 'MISSING' | 'INVALID' | 'VALID';
  reportedCostCredits: number | null;
  providerDiagnostic: string | null;
};
function providerDiagnostic(status: number, payload: unknown): string | null {
  if (status === 401 || status === 403) return 'PROVIDER_AUTH_DENIED';
  if (status === 402) return 'PROVIDER_QUOTA_OR_CREDITS_REQUIRED';
  if (status === 429) return 'PROVIDER_RATE_LIMITED';
  if (status >= 500) return 'PROVIDER_UNAVAILABLE';
  const error = z
    .object({
      error: z
        .object({ message: z.string().max(8192).optional() })
        .passthrough()
        .optional(),
    })
    .safeParse(payload);
  const message = error.success ? (error.data.error?.message ?? '') : '';
  // Inspect internally; never echo server messages, request headers or raw bodies.
  if (/invalid schema|schema.*invalid|schema.*not.*supported/i.test(message))
    return 'PROVIDER_SCHEMA_REJECTED';
  if (
    /response_format|json.schema|structured.output|required.parameters|support.*parameter|no endpoints.*parameter/i.test(
      message,
    )
  )
    return 'REQUIRED_PARAMETERS_UNSUPPORTED';
  if (
    /privacy|data.policy|data.collection|zero.data.retention|\bzdr\b/i.test(
      message,
    )
  )
    return 'PRIVACY_POLICY_NO_ROUTE';
  if (
    /no endpoints|provider.*not.*available|provider.*not.*found/i.test(message)
  )
    return 'PINNED_PROVIDER_NO_ROUTE';
  return status >= 400 ? 'OPENROUTER_REJECTED_REQUEST' : null;
}
function extractMetadata(status: number, payload: unknown): Metadata {
  const envelope = z
    .object({ usage: z.unknown().optional() })
    .safeParse(payload);
  const raw = envelope.success ? envelope.data.usage : undefined;
  const usage = z
    .object({
      prompt_tokens: z.number().int().nonnegative().max(1000000),
      completion_tokens: z.number().int().nonnegative().max(1000000),
      total_tokens: z.number().int().nonnegative().max(2000000),
      cost: z.number().finite().nonnegative().optional(),
    })
    .refine((u) => u.total_tokens === u.prompt_tokens + u.completion_tokens)
    .safeParse(raw);
  return {
    usage: usage.success
      ? {
          promptTokens: usage.data.prompt_tokens,
          completionTokens: usage.data.completion_tokens,
          totalTokens: usage.data.total_tokens,
        }
      : null,
    usageStatus:
      raw === undefined ? 'MISSING' : usage.success ? 'VALID' : 'INVALID',
    reportedCostCredits: usage.success ? (usage.data.cost ?? null) : null,
    providerDiagnostic: providerDiagnostic(status, payload),
  };
}

/** Default is preparation only. Both live switches are required after human approval.
 * No dotenv, Agent host, runner, repositories, storage, broker or automatic retry. */
export async function runReasoningSmoke(
  args: string[],
  env: NodeJS.ProcessEnv,
  dependencies: {
    fetch?: typeof fetch;
    clock?: () => string;
  } = {},
) {
  const providerArgs = args.filter((arg) => arg.startsWith('--provider='));
  const provider = providerArgs[0]?.slice('--provider='.length) ?? 'openrouter';
  const providerInvalid =
    providerArgs.length > 1 || !['openrouter', 'gemini'].includes(provider);
  const smokeArgs = args.filter((arg) => !arg.startsWith('--provider='));
  if (provider === 'gemini')
    return runGeminiSmoke(smokeArgs, env, dependencies, providerInvalid);
  args = smokeArgs;
  const live = args.includes('--live');
  const clock = dependencies.clock ?? (() => new Date().toISOString());
  const input = syntheticReasoningInput(clock());
  const parsed = ReasoningProviderSettingsSchema.safeParse({
    endpoint: env.AGENT_LLM_ENDPOINT,
    model: env.AGENT_LLM_MODEL,
    apiKey: live ? env.AGENT_LLM_API_KEY : 'dry-run-no-credential-access',
    maxTokens: env.AGENT_LLM_MAX_TOKENS ?? '1024',
  });
  const blockers: string[] = providerInvalid ? ['SMOKE_ARGUMENT_INVALID'] : [];
  const allowedArgs = ['--dry-run', '--live', '--approve-one-inference'];
  if (
    args.some((arg) => !allowedArgs.includes(arg)) ||
    new Set(args).size !== args.length ||
    (args.includes('--dry-run') && args.includes('--live'))
  )
    blockers.push('SMOKE_ARGUMENT_INVALID');
  for (const key of [
    'AGENT_LLM_ENDPOINT',
    'AGENT_LLM_MODEL',
    ...(live ? ['AGENT_LLM_API_KEY'] : []),
  ])
    if (!env[key]?.trim()) blockers.push(`${key}_MISSING`);
  if (!parsed.success) blockers.push('PROVIDER_CONFIGURATION_INVALID');
  if (parsed.success && parsed.data.endpoint !== OPENROUTER_SMOKE_ENDPOINT)
    blockers.push('SMOKE_OPENROUTER_ENDPOINT_REQUIRED');
  if (productionFlags.some((key) => env[key] === 'true'))
    blockers.push('SMOKE_REQUIRES_PRODUCTION_AGENT_FLAGS_OFF');
  const timeoutMs = Number(env.AGENT_MODEL_TIMEOUT_MS ?? '20000');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 20000)
    blockers.push('SMOKE_TIMEOUT_INVALID');
  if (live && !args.includes('--approve-one-inference'))
    blockers.push('SEPARATE_LIVE_APPROVAL_REQUIRED');
  // Public NVIDIA free-endpoint terms disclose logging/use for improvement.
  // Do not infer compatibility with mandatory deny/ZDR from model availability.
  if (parsed.success && parsed.data.model.startsWith('nvidia/'))
    blockers.push('NVIDIA_FREE_PRIVACY_COMPATIBILITY_UNVERIFIED');
  const base = {
    fixtureProvenance: 'SYNTHETIC_NOT_VRP_EXECUTED',
    networkRequests: 0,
    automaticRetries: 0,
    productionAgentStarted: false,
    databaseAdmission: 'NOT_RUN_PROVIDER_ONLY_SMOKE',
    configuration: {
      endpointPresent: !!env.AGENT_LLM_ENDPOINT?.trim(),
      modelPresent: !!env.AGENT_LLM_MODEL?.trim(),
      apiKeyPresent: live ? !!env.AGENT_LLM_API_KEY?.trim() : null,
      credentialStatus: live ? 'CHECKED' : 'NOT_CHECKED_DRY_RUN',
      configurationValid: parsed.success,
      maxCompletionTokens: parsed.success ? parsed.data.maxTokens : null,
      timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : null,
    },
    blockers,
    inputFingerprint: createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex'),
  };
  if (!live)
    return {
      ...base,
      status: 'DRY_RUN',
      input,
      expectedJsonSchema: expectedReasoningJsonSchema(),
      requiredPrivacy: {
        data_collection: 'deny',
        zdr: true,
        require_parameters: true,
        allow_fallbacks: false,
        max_price: { prompt: 0, completion: 0 },
      },
    };
  if (blockers.length || !parsed.success) return { ...base, status: 'BLOCKED' };
  const settings = parsed.data;
  let requests = 0;
  let metadata: Metadata = {
    usage: null,
    usageStatus: 'MISSING',
    reportedCostCredits: null,
    providerDiagnostic: null,
  };
  const started = Date.now();
  const wrappedFetch: typeof fetch = async (url, init) => {
    if (requests !== 0)
      throw new ReasoningProviderError('SMOKE_REQUEST_LIMIT_EXCEEDED', false);
    const body = JSON.parse(String(init?.body));
    if (
      String(url) !== OPENROUTER_SMOKE_ENDPOINT ||
      init?.method !== 'POST' ||
      init.redirect !== 'error' ||
      body.model !== settings.model ||
      body.stream !== false ||
      body.tools !== undefined ||
      body.max_completion_tokens !== settings.maxTokens ||
      body.response_format?.type !== 'json_schema' ||
      body.response_format?.json_schema?.strict !== true ||
      JSON.stringify(body.response_format.json_schema.schema) !==
        JSON.stringify(expectedReasoningJsonSchema()) ||
      body.provider?.require_parameters !== true ||
      body.provider?.data_collection !== 'deny' ||
      body.provider?.zdr !== true ||
      body.provider?.allow_fallbacks !== false ||
      JSON.stringify(body.provider?.only) !==
        JSON.stringify([providerForModel(settings.model)]) ||
      body.provider?.max_price?.prompt !== 0 ||
      body.provider?.max_price?.completion !== 0 ||
      body.messages?.length !== 2 ||
      body.messages[1].content !== JSON.stringify(input)
    )
      throw new ReasoningProviderError('SMOKE_POLICY_DRIFT', false);
    requests++;
    const response = await (dependencies.fetch ?? fetch)(url, init);
    // Bounded clone for usage diagnostics only; no raw content retained or logged.
    const reader = response.clone().body?.getReader();
    if (reader) {
      let bytes = 0;
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > 32768) break;
          chunks.push(next.value);
        }
        if (bytes <= 32768) {
          try {
            metadata = extractMetadata(
              response.status,
              JSON.parse(Buffer.concat(chunks).toString('utf8')),
            );
          } catch {
            /* Raw provider output never escapes. */
          }
        }
      } finally {
        void reader.cancel().catch(() => undefined);
      }
    }
    return response;
  };
  try {
    const reply = await createReasoningProvider(settings, {
      approved: true,
      fetch: wrappedFetch,
    }).complete(input, timeoutMs);
    const recommendation = validateReasoningRecommendation(
      reply.content,
      input,
      clock(),
    );
    if (metadata.usageStatus !== 'VALID' || !metadata.usage)
      return {
        ...base,
        status: 'FAILED',
        networkRequests: requests,
        code: 'TOKEN_USAGE_UNVERIFIED',
        ...metadata,
        wallClockMs: Date.now() - started,
      };
    if (metadata.usage.completionTokens > settings.maxTokens)
      return {
        ...base,
        status: 'FAILED',
        networkRequests: requests,
        code: 'TOKEN_LIMIT_EXCEEDED',
        ...metadata,
        wallClockMs: Date.now() - started,
      };
    return {
      ...base,
      status: 'PASSED',
      networkRequests: requests,
      schemaValidation: 'PASSED',
      optionEvidenceScope: 'PASSED',
      rankingValidation: 'PASSED',
      recommendedOptionRef: recommendation.recommendedOptionRef,
      rankedOptionRefs: recommendation.rankedOptionRefs,
      evidenceRefs: recommendation.evidenceRefs,
      ...metadata,
      adapterLatencyMs: reply.latencyMs,
      wallClockMs: Date.now() - started,
      httpStatus: reply.httpStatus,
    };
  } catch (error) {
    return {
      ...base,
      status: 'FAILED',
      networkRequests: requests,
      code:
        error instanceof ReasoningProviderError
          ? error.code
          : 'REASONING_VALIDATION_FAILED',
      httpStatus:
        error instanceof ReasoningProviderError ? error.httpStatus : null,
      ...metadata,
      wallClockMs: Date.now() - started,
    };
  }
}
async function runGeminiSmoke(
  args: string[],
  env: NodeJS.ProcessEnv,
  dependencies: { fetch?: typeof fetch; clock?: () => string },
  providerInvalid: boolean,
) {
  const live = args.includes('--live');
  const clock = dependencies.clock ?? (() => new Date().toISOString());
  const input = syntheticReasoningInput(clock());
  const parsed = GeminiSmokeConfigurationSchema.safeParse({
    provider: 'gemini',
    endpoint: env.GEMINI_SMOKE_ENDPOINT ?? GEMINI_SMOKE_ENDPOINT,
    model: env.GEMINI_SMOKE_MODEL ?? GEMINI_SMOKE_MODEL,
    dataPolicy: 'SYNTHETIC_ONLY',
    executionScope: 'PROVIDER_ONLY_SMOKE',
    maxCompletionTokens: Number(env.GEMINI_SMOKE_MAX_TOKENS ?? '1024'),
    timeoutMs: Number(env.GEMINI_SMOKE_TIMEOUT_MS ?? '20000'),
  });
  const blockers: string[] = [];
  if (
    providerInvalid ||
    args.some(
      (arg) =>
        !['--dry-run', '--live', '--approve-one-inference'].includes(arg),
    ) ||
    new Set(args).size !== args.length ||
    (args.includes('--dry-run') && live)
  )
    blockers.push('SMOKE_ARGUMENT_INVALID');
  if (!parsed.success) blockers.push('PROVIDER_CONFIGURATION_INVALID');
  if (
    productionFlags.some(
      (key) => env[key] !== undefined && env[key] !== 'false',
    )
  )
    blockers.push('SMOKE_REQUIRES_PRODUCTION_AGENT_FLAGS_OFF');
  if (live && !args.includes('--approve-one-inference'))
    blockers.push('SEPARATE_LIVE_APPROVAL_REQUIRED');
  // Dry-run must not even read the credential property.
  const apiKey = live && blockers.length === 0 ? env.GEMINI_API_KEY : undefined;
  if (live && blockers.length === 0 && !apiKey?.trim())
    blockers.push('GEMINI_API_KEY_MISSING');
  const base = {
    provider: 'gemini',
    fixtureProvenance: 'SYNTHETIC_NOT_VRP_EXECUTED',
    networkRequests: 0,
    automaticRetries: 0,
    productionAgentStarted: false,
    databaseAdmission: 'NOT_RUN_PROVIDER_ONLY_SMOKE',
    privacy: { dataPolicy: 'SYNTHETIC_ONLY', zeroDataRetention: false },
    configuration: {
      configurationValid: parsed.success,
      credentialStatus: live ? 'LIVE_ONLY' : 'NOT_CHECKED_DRY_RUN',
      maxCompletionTokens: parsed.success
        ? parsed.data.maxCompletionTokens
        : null,
      timeoutMs: parsed.success ? parsed.data.timeoutMs : null,
    },
    blockers,
    inputFingerprint: createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex'),
  };
  if (!live)
    return {
      ...base,
      status: 'DRY_RUN',
      readiness: blockers.length
        ? 'BLOCKED'
        : 'READY_FOR_SEPARATE_LIVE_APPROVAL',
      credentialReadiness: 'NOT_VERIFIED',
      input,
      expectedJsonSchema: geminiSmokeJsonSchema(),
    };
  if (blockers.length || !parsed.success || !apiKey)
    return { ...base, status: 'BLOCKED' };
  let requests = 0;
  let clockCalls = 0;
  const started = Date.now();
  const wrappedFetch: typeof fetch = async (url, init) => {
    if (requests !== 0)
      throw new ReasoningProviderError('SMOKE_REQUEST_LIMIT_EXCEEDED', false);
    const body = JSON.parse(String(init?.body));
    if (
      String(url) !== GEMINI_SMOKE_ENDPOINT ||
      init?.method !== 'POST' ||
      init.redirect !== 'error' ||
      body.messages?.[1]?.content !== JSON.stringify(input) ||
      body.model !== parsed.data.model ||
      body.stream !== false ||
      body.max_tokens !== parsed.data.maxCompletionTokens ||
      Object.keys(body).some(
        (key) =>
          ![
            'model',
            'stream',
            'temperature',
            'max_tokens',
            'messages',
            'response_format',
          ].includes(key),
      ) ||
      JSON.stringify(body.response_format) !==
        JSON.stringify({
          type: 'json_schema',
          json_schema: {
            name: 'dispatch_reasoning',
            schema: geminiSmokeJsonSchema(),
          },
        })
    )
      throw new ReasoningProviderError('SMOKE_POLICY_DRIFT', false);
    requests++;
    return (dependencies.fetch ?? fetch)(url, init);
  };
  try {
    const reply = await runGeminiSyntheticSmoke(parsed.data, {
      approved: true,
      apiKey,
      fetch: wrappedFetch,
      clock: () => (clockCalls++ === 0 ? input.snapshotAt : clock()),
    });
    const recommendation = DispatchReasoningRecommendationSchema.parse(
      reply.content,
    );
    return {
      ...base,
      status: 'PASSED',
      networkRequests: requests,
      schemaValidation: 'PASSED',
      optionEvidenceScope: 'PASSED',
      rankingValidation: 'PASSED',
      recommendedOptionRef: recommendation.recommendedOptionRef,
      rankedOptionRefs: recommendation.rankedOptionRefs,
      evidenceRefs: recommendation.evidenceRefs,
      usageStatus: 'VALID',
      usage: reply.usage,
      reportedCostCredits: reply.reportedCostCredits,
      adapterLatencyMs: reply.latencyMs,
      wallClockMs: Date.now() - started,
      httpStatus: reply.httpStatus,
    };
  } catch (error) {
    return {
      ...base,
      status: 'FAILED',
      networkRequests: requests,
      code:
        error instanceof ReasoningProviderError
          ? error.code
          : 'REASONING_VALIDATION_FAILED',
      httpStatus:
        error instanceof ReasoningProviderError ? error.httpStatus : null,
      wallClockMs: Date.now() - started,
    };
  }
}

if (require.main === module) {
  void runReasoningSmoke(process.argv.slice(2), process.env)
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      process.exitCode =
        result.status === 'DRY_RUN' || result.status === 'PASSED' ? 0 : 1;
    })
    .catch(() => {
      process.stderr.write('SMOKE_INTERNAL_ERROR\n');
      process.exitCode = 1;
    });
}
