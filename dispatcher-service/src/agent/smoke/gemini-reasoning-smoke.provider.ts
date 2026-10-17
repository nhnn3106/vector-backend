import { z } from 'zod';
import {
  GeminiSmokeConfigurationSchema,
  type GeminiSmokeConfiguration,
} from '../contracts/gemini-smoke.contracts';
import {
  DispatchReasoningRecommendationSchema,
  validateReasoningRecommendation,
} from '../contracts/dispatch-reasoning.schemas';
import { UtcTimestampSchema } from '../contracts/agent.schemas';
import {
  ReasoningProviderError,
  type ReasoningProviderReply,
} from '../runtime/agent-reasoning.provider';
import { syntheticReasoningInput } from './synthetic-reasoning.fixture';

/** Gemini's wire schema is a projection only; local Zod/ref/TTL checks stay strict. */
export function geminiSmokeJsonSchema(): Record<string, unknown> {
  const project = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(project);
    if (value === null || typeof value !== 'object') return value;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (['$schema', 'pattern', 'minLength', 'maxLength'].includes(key))
        continue;
      if (key === 'const') result.enum = [child];
      else result[key] = project(child);
    }
    // The sole union in this contract is a nullable string reference.
    if (Array.isArray(result.anyOf)) {
      result.type = result.anyOf.map((branch: { type: string }) => branch.type);
      delete result.anyOf;
    }
    return result;
  };
  return project(
    z.toJSONSchema(DispatchReasoningRecommendationSchema, {
      unrepresentable: 'any',
    }),
  ) as Record<string, unknown>;
}

const usageSchema = z
  .object({
    prompt_tokens: z.number().int().nonnegative().max(1000000),
    completion_tokens: z.number().int().nonnegative().max(1000000),
    total_tokens: z.number().int().nonnegative().max(2000000),
    cost: z.number().finite().nonnegative().optional(),
  })
  .refine((u) => u.total_tokens === u.prompt_tokens + u.completion_tokens);

/** Inspect at most 4 KiB; provider text never becomes an error message or field. */
async function geminiHttpDiagnostic(
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  const fallback =
    response.status === 404
      ? 'PROVIDER_NOT_FOUND_UNCLASSIFIED'
      : response.status === 429
        ? 'PROVIDER_QUOTA_OR_RATE_LIMITED'
        : response.status === 401 || response.status === 403
          ? 'PROVIDER_AUTH_DENIED'
          : 'PROVIDER_UNAVAILABLE';
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const cancel = () => {
    void reader?.cancel().catch(() => undefined);
  };
  try {
    if (
      !response.body ||
      !response.headers.get('content-type')?.includes('application/json')
    )
      return fallback;
    reader = response.body.getReader();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) return fallback;
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const next = await reader.read();
      if (signal.aborted) return fallback;
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 4096) return fallback;
      chunks.push(next.value);
    }
    const parsed = z
      .object({
        error: z.object({
          code: z.union([z.number().int(), z.string().max(80)]).optional(),
          status: z.string().max(80).optional(),
          message: z.string().min(1).max(4096),
        }),
      })
      .safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (!parsed.success) return fallback;
    const error = parsed.data.error;
    if (typeof error.code === 'number' && error.code !== response.status)
      return fallback;
    const message = error.message;
    // Authentication/quota/server failures keep their HTTP-level classification.
    if (![400, 403, 404].includes(response.status)) return fallback;
    if (
      /\bmodels?\b/i.test(message) &&
      /\baccess (?:to|for)\b.{0,120}\b(?:is|has been) (?:restricted|limited|disabled|denied)\b|\bnot (?:authorized|allowed|permitted) to (?:access|use)\b/i.test(
        message,
      )
    )
      return 'MODEL_ACCESS_RESTRICTED';
    if (
      response.status === 404 &&
      /\bgemini-3\.5-flash-lite["'`]? (?:is )?(?:not found|does not exist|not available|unavailable|not supported for (?:generateContent|chat[ .]completions)|does not support (?:generateContent|chat[ .]completions))\b/i.test(
        message,
      )
    )
      return 'MODEL_OR_METHOD_UNAVAILABLE';
    if (
      response.status === 400 &&
      /\b(?:schema|parameter|response_format|max_tokens|messages)\b/i.test(
        message,
      ) &&
      /\b(?:invalid|unknown|unsupported|not supported|unrecognized|malformed|required)\b/i.test(
        message,
      )
    )
      return 'PROVIDER_REQUEST_REJECTED';
    return fallback;
  } catch {
    return fallback;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

/** Smoke only. No caller payload, environment access, production admission or retry.
 * Credentials are supplied at execution time and never included in results/errors.
 * Free Tier is not ZDR; this function can send only the internally built fixture.
 */
export async function runGeminiSyntheticSmoke(
  configuration: GeminiSmokeConfiguration,
  options: {
    approved: boolean;
    apiKey: string;
    fetch?: typeof fetch;
    clock?: () => string;
  },
): Promise<
  ReasoningProviderReply & {
    usage: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
    };
    reportedCostCredits: number | null;
  }
> {
  if (options.approved !== true)
    throw new ReasoningProviderError('LIVE_INFERENCE_NOT_APPROVED', false);
  const parsed = GeminiSmokeConfigurationSchema.safeParse(configuration);
  if (!parsed.success)
    throw new ReasoningProviderError('PROVIDER_CONFIGURATION_INVALID', false);
  if (
    typeof options.apiKey !== 'string' ||
    !options.apiKey.trim() ||
    options.apiKey.length > 4096 ||
    /[\r\n]/.test(options.apiKey)
  )
    throw new ReasoningProviderError('PROVIDER_CONFIGURATION_INVALID', false);
  const settings = parsed.data;
  const clock = options.clock ?? (() => new Date().toISOString());
  const timestamp = UtcTimestampSchema.safeParse(clock());
  if (!timestamp.success)
    throw new ReasoningProviderError('SMOKE_CLOCK_INVALID', false);
  const now = new Date(timestamp.data).toISOString();
  const input = syntheticReasoningInput(now);
  const body = {
    model: settings.model,
    stream: false,
    temperature: 0,
    max_tokens: settings.maxCompletionTokens,
    messages: [
      {
        role: 'system',
        content:
          'Rank every supplied synthetic option exactly once. Return only the requested JSON schema. Do not invent references, metrics or authority. Recommended option must be first ranked or null. Explain trade-offs qualitatively without numbers, URLs, markup or instructions. Human approval is required; execution authority is false. You have no tools.',
      },
      { role: 'user', content: JSON.stringify(input) },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'dispatch_reasoning',
        schema: geminiSmokeJsonSchema(),
      },
    },
  };
  const wireBody = JSON.stringify(body);
  if (Buffer.byteLength(wireBody, 'utf8') > 49152)
    throw new ReasoningProviderError('REASONING_INPUT_TOO_LARGE', false);
  // Compare the actual outgoing payload, not a caller-provided provenance flag.
  if (
    JSON.parse(wireBody).messages[1].content !==
    JSON.stringify(syntheticReasoningInput(now))
  )
    throw new ReasoningProviderError('SMOKE_POLICY_DRIFT', false);
  const controller = new AbortController();
  const started = Date.now();
  const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
  let httpStatus: number | null = null;
  try {
    const response = await (options.fetch ?? fetch)(settings.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: wireBody,
    });
    httpStatus = response.status;
    if (!response.ok)
      throw new ReasoningProviderError(
        await geminiHttpDiagnostic(response, controller.signal),
        false,
        httpStatus,
      );
    if (
      !response.body ||
      !response.headers.get('content-type')?.includes('application/json')
    )
      throw new ReasoningProviderError(
        'PROVIDER_RESPONSE_INVALID',
        false,
        httpStatus,
      );
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 32768)
          throw new ReasoningProviderError(
            'PROVIDER_RESPONSE_TOO_LARGE',
            false,
            httpStatus,
          );
        chunks.push(next.value);
      }
    } finally {
      void reader.cancel().catch(() => undefined);
    }
    if (controller.signal.aborted)
      throw new ReasoningProviderError('MODEL_TIMEOUT', false);
    const envelope = z
      .object({
        model: z.string(),
        choices: z
          .array(
            z.object({
              finish_reason: z.literal('stop'),
              message: z.object({
                content: z.string().max(8192),
                tool_calls: z.never().optional(),
              }),
            }),
          )
          .length(1),
        usage: z.unknown().optional(),
      })
      .parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (envelope.model !== settings.model)
      throw new ReasoningProviderError(
        'PROVIDER_MODEL_MISMATCH',
        false,
        httpStatus,
      );
    const usage = usageSchema.safeParse(envelope.usage);
    if (!usage.success)
      throw new ReasoningProviderError(
        'TOKEN_USAGE_UNVERIFIED',
        false,
        httpStatus,
      );
    if (usage.data.completion_tokens > settings.maxCompletionTokens)
      throw new ReasoningProviderError(
        'TOKEN_LIMIT_EXCEEDED',
        false,
        httpStatus,
      );
    if (usage.data.cost != null && usage.data.cost !== 0)
      throw new ReasoningProviderError(
        'COST_POLICY_VIOLATION',
        false,
        httpStatus,
      );
    let content: unknown;
    try {
      const completedAt = UtcTimestampSchema.parse(clock());
      content = validateReasoningRecommendation(
        JSON.parse(envelope.choices[0].message.content),
        input,
        completedAt,
      );
    } catch {
      throw new ReasoningProviderError(
        'REASONING_VALIDATION_FAILED',
        false,
        httpStatus,
      );
    }
    return {
      content,
      httpStatus,
      latencyMs: Date.now() - started,
      usage: {
        promptTokens: usage.data.prompt_tokens,
        completionTokens: usage.data.completion_tokens,
        totalTokens: usage.data.total_tokens,
      },
      reportedCostCredits: usage.data.cost ?? null,
    };
  } catch (error) {
    if (error instanceof ReasoningProviderError) throw error;
    if (controller.signal.aborted)
      throw new ReasoningProviderError('MODEL_TIMEOUT', false);
    throw new ReasoningProviderError(
      error instanceof SyntaxError || error instanceof z.ZodError
        ? 'PROVIDER_RESPONSE_INVALID'
        : 'PROVIDER_UNAVAILABLE',
      false,
      httpStatus,
    );
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
