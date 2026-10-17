import {
  runReasoningSmoke,
  syntheticReasoningInput,
  expectedReasoningJsonSchema,
  OPENROUTER_SMOKE_ENDPOINT,
} from './agent-llm-smoke';
const now = '2026-10-14T00:00:01.000Z';
const env = {
  AGENT_LLM_ENDPOINT: OPENROUTER_SMOKE_ENDPOINT,
  AGENT_LLM_MODEL: 'apodex/apodex-1.1-mini:free',
  AGENT_LLM_API_KEY: 'synthetic-secret',
  AGENT_LLM_MAX_TOKENS: '1024',
};
const recommendation = () => ({
  schemaVersion: 1,
  caseRef: 'case_SMOKERETRYEXHAUSTED',
  recommendedOptionRef: 'option_SMOKEFAST',
  rankedOptionRefs: [
    'option_SMOKEFAST',
    'option_SMOKEBALANCED',
    'option_SMOKESHORT',
  ],
  reasonCodes: ['LOWER_ESTIMATED_TIME'],
  explanation:
    'The first alternative has the lowest estimated duration among the supplied options.',
  evidenceRefs: ['evidence_SMOKECONSTRAINTS'],
  requiresHumanApproval: true,
  executionAuthority: false,
});
function response(
  content: unknown = recommendation(),
  usage: unknown = {
    prompt_tokens: 900,
    completion_tokens: 120,
    total_tokens: 1020,
    cost: 0,
  },
) {
  return new Response(
    JSON.stringify({
      model: env.AGENT_LLM_MODEL,
      choices: [
        {
          finish_reason: 'stop',
          message: { content: JSON.stringify(content) },
        },
      ],
      ...(usage === null ? {} : { usage }),
    }),
    { headers: { 'content-type': 'application/json' } },
  );
}
describe('standalone OpenRouter smoke preparation, every network operation mocked', () => {
  it('builds three fresh synthetic options and a closed output schema without PII', () => {
    const input = syntheticReasoningInput(now);
    expect(input.options).toHaveLength(3);
    expect(input.expiresAt).toBe('2026-10-14T00:02:01.000Z');
    expect(JSON.stringify(input)).not.toMatch(
      /driverId|orderId|phone|address|apiKey/,
    );
    expect(expectedReasoningJsonSchema()).toMatchObject({
      type: 'object',
      additionalProperties: false,
    });
  });
  it('defaults to dry-run even with complete credentials', async () => {
    const request = jest.fn();
    const result = await runReasoningSmoke([], env, {
      fetch: request,
      clock: () => now,
    });
    expect(result).toMatchObject({ status: 'DRY_RUN', networkRequests: 0 });
    expect(request).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(env.AGENT_LLM_API_KEY);
  });
  it('lists missing configuration without leaking secret values', async () => {
    const request = jest.fn();
    const result = await runReasoningSmoke(
      ['--dry-run'],
      {},
      { fetch: request, clock: () => now },
    );
    expect(result.blockers).toContain('AGENT_LLM_ENDPOINT_MISSING');
    expect(result.configuration).toMatchObject({
      credentialStatus: 'NOT_CHECKED_DRY_RUN',
    });
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    'missing-approval',
    'production-flags',
    'foreign-origin',
    'nvidia-policy',
    'invalid-argument',
  ])('blocks %s before network', async (reason) => {
    const config = { ...env } as NodeJS.ProcessEnv;
    let args = ['--live', '--approve-one-inference'];
    if (reason === 'missing-approval') args = ['--live'];
    if (reason === 'production-flags') config.AGENT_ENABLED = 'true';
    if (reason === 'foreign-origin')
      config.AGENT_LLM_ENDPOINT = 'https://other.test/chat/completions';
    if (reason === 'nvidia-policy')
      config.AGENT_LLM_MODEL = 'nvidia/nemotron-3-super-120b-a12b:free';
    if (reason === 'invalid-argument') args.push('--retry');
    const request = jest.fn();
    const result = await runReasoningSmoke(args, config, {
      fetch: request,
      clock: () => now,
    });
    expect(result.status).toBe('BLOCKED');
    expect(request).not.toHaveBeenCalled();
  });
  it('checks the unchanged request policy, schema, references, ranking, usage and latency in one mocked call', async () => {
    const request = jest.fn(async () => response());
    const result = await runReasoningSmoke(
      ['--live', '--approve-one-inference'],
      env,
      { fetch: request, clock: () => now },
    );
    expect(result).toMatchObject({
      status: 'PASSED',
      networkRequests: 1,
      automaticRetries: 0,
      productionAgentStarted: false,
      optionEvidenceScope: 'PASSED',
      rankingValidation: 'PASSED',
      usageStatus: 'VALID',
      usage: { promptTokens: 900, completionTokens: 120, totalTokens: 1020 },
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(env.AGENT_LLM_API_KEY);
    expect(result).toHaveProperty('adapterLatencyMs');
    expect(result).toHaveProperty('wallClockMs');
  });
  it.each([
    'option',
    'evidence',
    'usage-missing',
    'usage-invalid',
    'token-limit',
  ])('fails %s without repair or extra request', async (reason) => {
    const value = recommendation();
    let usage: unknown = {
      prompt_tokens: 900,
      completion_tokens: 120,
      total_tokens: 1020,
    };
    if (reason === 'option') value.recommendedOptionRef = 'option_fake';
    if (reason === 'evidence') value.evidenceRefs = ['evidence_fake'];
    if (reason === 'usage-missing') usage = null;
    if (reason === 'usage-invalid')
      usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 99 };
    if (reason === 'token-limit')
      usage = { prompt_tokens: 1, completion_tokens: 2048, total_tokens: 2049 };
    const request = jest.fn(async () => response(value, usage));
    const result = await runReasoningSmoke(
      ['--live', '--approve-one-inference'],
      env,
      { fetch: request, clock: () => now },
    );
    expect(result.status).toBe('FAILED');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('reports unsupported required parameters without printing server error content or credentials', async () => {
    const request = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message: `No endpoints support requested parameters response_format ${env.AGENT_LLM_API_KEY}`,
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
    );
    const result = await runReasoningSmoke(
      ['--live', '--approve-one-inference'],
      env,
      { fetch: request, clock: () => now },
    );
    expect(result).toMatchObject({
      status: 'FAILED',
      providerDiagnostic: 'REQUIRED_PARAMETERS_UNSUPPORTED',
      networkRequests: 1,
    });
    expect(JSON.stringify(result)).not.toContain(env.AGENT_LLM_API_KEY);
  });
  it('times out without retrying or exposing raw network errors', async () => {
    const request = jest.fn(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal.addEventListener('abort', () =>
            reject(new Error(env.AGENT_LLM_API_KEY)),
          ),
        ),
    );
    const result = await runReasoningSmoke(
      ['--live', '--approve-one-inference'],
      { ...env, AGENT_MODEL_TIMEOUT_MS: '5' },
      { fetch: request, clock: () => now },
    );
    expect(result).toMatchObject({
      status: 'FAILED',
      code: 'MODEL_TIMEOUT',
      networkRequests: 1,
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(env.AGENT_LLM_API_KEY);
  });
});

describe('Gemini selection through the existing smoke CLI', () => {
  const selection = ['--provider=gemini'];
  const geminiEnv = { GEMINI_API_KEY: 'dummy-gemini-test-key' };
  const geminiResponse = () =>
    new Response(
      JSON.stringify({
        model: 'gemini-3.5-flash-lite',
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(recommendation()) },
          },
        ],
        usage: {
          prompt_tokens: 900,
          completion_tokens: 120,
          total_tokens: 1020,
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );

  it('prepares dry-run without reading any credential or making HTTP', async () => {
    const guardedEnv = new Proxy(
      {},
      {
        get(_target, key) {
          if (String(key).includes('KEY'))
            throw new Error('Credential access forbidden');
          return undefined;
        },
      },
    );
    const request = jest.fn();
    const result = await runReasoningSmoke(
      [...selection, '--dry-run'],
      guardedEnv,
      { fetch: request, clock: () => now },
    );
    expect(result).toMatchObject({
      status: 'DRY_RUN',
      readiness: 'READY_FOR_SEPARATE_LIVE_APPROVAL',
      credentialReadiness: 'NOT_VERIFIED',
      networkRequests: 0,
      blockers: [],
      privacy: { zeroDataRetention: false },
    });
    expect(result).toHaveProperty('input.options.length', 3);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    'approval',
    'key',
    'endpoint',
    'model',
    'tokens',
    'timeout',
    'flags',
    'unknown-provider',
    'duplicate-provider',
    'args',
  ])('blocks %s before HTTP', async (reason) => {
    const environment: NodeJS.ProcessEnv = { ...geminiEnv };
    const args = [...selection, '--live', '--approve-one-inference'];
    if (reason === 'approval') args.pop();
    if (reason === 'key') delete environment.GEMINI_API_KEY;
    if (reason === 'endpoint')
      environment.GEMINI_SMOKE_ENDPOINT = 'https://other.test';
    if (reason === 'model') environment.GEMINI_SMOKE_MODEL = 'other';
    if (reason === 'tokens') environment.GEMINI_SMOKE_MAX_TOKENS = '2049';
    if (reason === 'timeout') environment.GEMINI_SMOKE_TIMEOUT_MS = '20001';
    if (reason === 'flags') environment.AGENT_ENABLED = 'true';
    if (reason === 'unknown-provider') args[0] = '--provider=other';
    if (reason === 'duplicate-provider') args.push('--provider=openrouter');
    if (reason === 'args') args.push('--retry');
    const request = jest.fn();
    const result = await runReasoningSmoke(args, environment, {
      fetch: request,
      clock: () => now,
    });
    expect(result.status).toBe('BLOCKED');
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    'AGENT_RUNTIME_OPT_IN',
    'AGENT_ENABLED',
    'AGENT_LLM_ENABLED',
    'AGENT_LLM_LIVE_APPROVED',
    'AGENT_RETENTION_ENABLED',
  ])('blocks %s activation during dry-run', async (flag) => {
    const result = await runReasoningSmoke(
      selection,
      { [flag]: 'true' },
      { clock: () => now, fetch: jest.fn() },
    );
    expect(result).toMatchObject({ status: 'DRY_RUN', readiness: 'BLOCKED' });
    expect(result.blockers).toContain(
      'SMOKE_REQUIRES_PRODUCTION_AGENT_FLAGS_OFF',
    );
  });

  it('uses exactly one mocked request and returns validated usage and latency', async () => {
    const request = jest.fn(async () => geminiResponse());
    const result = await runReasoningSmoke(
      [...selection, '--live', '--approve-one-inference'],
      geminiEnv,
      { fetch: request, clock: () => now },
    );
    expect(result).toMatchObject({
      status: 'PASSED',
      networkRequests: 1,
      automaticRetries: 0,
      usageStatus: 'VALID',
      schemaValidation: 'PASSED',
      reportedCostCredits: null,
    });
    expect(result).toHaveProperty('adapterLatencyMs');
    expect(JSON.stringify(result)).not.toContain(geminiEnv.GEMINI_API_KEY);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('reports quota failure without retry or raw response disclosure', async () => {
    const request = jest.fn(
      async () =>
        new Response('dummy-gemini-test-key private raw response', {
          status: 429,
        }),
    );
    const result = await runReasoningSmoke(
      [...selection, '--live', '--approve-one-inference'],
      geminiEnv,
      { fetch: request, clock: () => now },
    );
    expect(result).toMatchObject({
      status: 'FAILED',
      code: 'PROVIDER_QUOTA_OR_RATE_LIMITED',
      httpStatus: 429,
      networkRequests: 1,
      automaticRetries: 0,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /dummy-gemini-test-key|private raw response/,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('allows explicit OpenRouter selection with the existing behavior', async () => {
    const request = jest.fn(async () => response());
    const result = await runReasoningSmoke(
      ['--provider=openrouter', '--live', '--approve-one-inference'],
      env,
      { fetch: request, clock: () => now },
    );
    expect(result.status).toBe('PASSED');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
