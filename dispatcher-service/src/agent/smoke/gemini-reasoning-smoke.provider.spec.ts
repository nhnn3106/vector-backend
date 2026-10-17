import {
  GEMINI_SMOKE_ENDPOINT,
  GEMINI_SMOKE_MODEL,
  type GeminiSmokeConfiguration,
} from '../contracts/gemini-smoke.contracts';
import { ReasoningProviderError } from '../runtime/agent-reasoning.provider';
import * as fixtures from './synthetic-reasoning.fixture';
import {
  geminiSmokeJsonSchema,
  runGeminiSyntheticSmoke,
} from './gemini-reasoning-smoke.provider';

const now = '2026-10-16T00:00:00.000Z';
const config: GeminiSmokeConfiguration = {
  provider: 'gemini',
  endpoint: GEMINI_SMOKE_ENDPOINT,
  model: GEMINI_SMOKE_MODEL,
  dataPolicy: 'SYNTHETIC_ONLY',
  executionScope: 'PROVIDER_ONLY_SMOKE',
  maxCompletionTokens: 1024,
  timeoutMs: 20000,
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
  explanation: 'The first alternative has the lowest estimated duration.',
  evidenceRefs: ['evidence_SMOKECONSTRAINTS'],
  requiresHumanApproval: true,
  executionAuthority: false,
});
const envelope = () => ({
  model: GEMINI_SMOKE_MODEL,
  choices: [
    {
      finish_reason: 'stop',
      message: { content: JSON.stringify(recommendation()) },
    },
  ],
  usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 },
});
const response = (body: unknown = envelope()) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  });
const options = (request: typeof fetch) => ({
  approved: true,
  apiKey: 'dummy-test-credential',
  fetch: request,
  clock: () => now,
});

describe('Gemini synthetic smoke adapter (mocked HTTP only)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends only the internal three-option fixture with Gemini parameters and validates the result', async () => {
    const request = jest.fn(async () => response());
    const result = await runGeminiSyntheticSmoke(config, options(request));
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(GEMINI_SMOKE_ENDPOINT);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual([
      'max_tokens',
      'messages',
      'model',
      'response_format',
      'stream',
      'temperature',
    ]);
    expect(body).toMatchObject({
      model: GEMINI_SMOKE_MODEL,
      max_tokens: 1024,
      stream: false,
    });
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'dispatch_reasoning',
        schema: geminiSmokeJsonSchema(),
      },
    });
    expect(JSON.parse(body.messages[1].content)).toEqual(
      fixtures.syntheticReasoningInput(now),
    );
    expect(JSON.parse(body.messages[1].content).options).toHaveLength(3);
    expect(result).toMatchObject({
      content: recommendation(),
      httpStatus: 200,
      reportedCostCredits: null,
      usage: { promptTokens: 900, completionTokens: 120, totalTokens: 1020 },
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(result)).not.toContain('dummy-test-credential');
    expect(JSON.stringify(geminiSmokeJsonSchema())).not.toMatch(
      /\$schema|"const"|"pattern"|"minLength"|"maxLength"|"anyOf"/,
    );
  });

  it.each([
    'approval',
    'model',
    'endpoint',
    'policy',
    'scope',
    'clock',
    'credential',
  ])('blocks invalid %s before HTTP', async (reason) => {
    const request = jest.fn();
    const settings = { ...config };
    const dependencies = options(request);
    if (reason === 'approval') dependencies.approved = false;
    if (reason === 'model') Object.assign(settings, { model: 'other' });
    if (reason === 'endpoint')
      Object.assign(settings, { endpoint: 'https://other.test' });
    if (reason === 'policy') Object.assign(settings, { dataPolicy: 'REAL' });
    if (reason === 'scope')
      Object.assign(settings, { executionScope: 'PRODUCTION' });
    if (reason === 'clock') dependencies.clock = () => 'sensitive-invalid-date';
    if (reason === 'credential') dependencies.apiKey = 'dummy\r\nheader';
    await expect(
      runGeminiSyntheticSmoke(settings, dependencies),
    ).rejects.toBeInstanceOf(ReasoningProviderError);
    expect(request).not.toHaveBeenCalled();
  });

  it('ignores arbitrary caller payload rather than sending it', async () => {
    const request = jest.fn(async () => response());
    await runGeminiSyntheticSmoke(config, {
      ...options(request),
      ...{ input: { address: 'BUSINESS_PAYLOAD' } },
    });
    expect(JSON.stringify(request.mock.calls)).not.toContain(
      'BUSINESS_PAYLOAD',
    );
  });

  it('checks the actual fixture at the HTTP boundary', async () => {
    const fixture = fixtures.syntheticReasoningInput(now);
    fixture.options[0].metrics.totalDistanceKm = 999;
    jest
      .spyOn(fixtures, 'syntheticReasoningInput')
      .mockReturnValueOnce(fixture);
    const request = jest.fn();
    await expect(
      runGeminiSyntheticSmoke(config, options(request)),
    ).rejects.toMatchObject({ code: 'SMOKE_POLICY_DRIFT' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    'case',
    'option',
    'evidence',
    'ranking',
    'authority',
    'extra',
    'explanation',
    'ttl',
  ])('rejects invalid %s locally without retry', async (reason) => {
    const value = recommendation();
    if (reason === 'case') value.caseRef = 'case_OTHER';
    if (reason === 'option') value.recommendedOptionRef = 'option_OTHER';
    if (reason === 'evidence') value.evidenceRefs = ['evidence_OTHER'];
    if (reason === 'ranking') value.rankedOptionRefs = ['option_SMOKEFAST'];
    if (reason === 'authority') value.executionAuthority = true;
    if (reason === 'extra') Object.assign(value, { unknown: 'field' });
    if (reason === 'explanation') value.explanation = 'Route takes 123 minutes';
    const body = envelope();
    body.choices[0].message.content = JSON.stringify(value);
    const request = jest.fn(async () => response(body));
    const dependencies = options(request);
    if (reason === 'ttl')
      dependencies.clock = jest
        .fn()
        .mockReturnValueOnce(now)
        .mockReturnValue('2026-10-16T00:02:00.000Z');
    await expect(
      runGeminiSyntheticSmoke(config, dependencies),
    ).rejects.toMatchObject({ code: 'REASONING_VALIDATION_FAILED' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    'model',
    'usage-missing',
    'usage-invalid',
    'tokens',
    'cost',
    'truncated',
    'tools',
    'json',
    'oversize',
    'content-type',
  ])('rejects %s responses', async (reason) => {
    const body = envelope();
    if (reason === 'model') Object.assign(body, { model: 'other' });
    if (reason === 'usage-missing') Reflect.deleteProperty(body, 'usage');
    if (reason === 'usage-invalid') body.usage.total_tokens = 99;
    if (reason === 'tokens')
      body.usage = {
        prompt_tokens: 1,
        completion_tokens: 1025,
        total_tokens: 1026,
      };
    if (reason === 'cost') Object.assign(body.usage, { cost: 1 });
    if (reason === 'truncated') body.choices[0].finish_reason = 'length';
    if (reason === 'tools')
      Object.assign(body.choices[0].message, { tool_calls: [] });
    const request = jest.fn(async () =>
      reason === 'json'
        ? new Response('{', { headers: { 'content-type': 'application/json' } })
        : reason === 'oversize'
          ? new Response('x'.repeat(32769), {
              headers: { 'content-type': 'application/json' },
            })
          : reason === 'content-type'
            ? new Response('private raw response')
            : response(body),
    );
    await expect(
      runGeminiSyntheticSmoke(config, options(request)),
    ).rejects.toBeInstanceOf(ReasoningProviderError);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 403, 429, 500])(
    'sanitizes HTTP %s without exposing error body or retrying',
    async (status) => {
      const request = jest.fn(
        async () =>
          new Response('dummy-test-credential private raw response', {
            status,
          }),
      );
      try {
        await runGeminiSyntheticSmoke(config, options(request));
        throw new Error('Expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(ReasoningProviderError);
        expect(error).toMatchObject({ httpStatus: status, retryable: false });
        expect(String(error)).not.toMatch(
          /dummy-test-credential|private raw response/,
        );
        if (status === 429)
          expect(error).toMatchObject({
            code: 'PROVIDER_QUOTA_OR_RATE_LIMITED',
          });
      }
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [
      404,
      {
        error: {
          code: 404,
          status: 'NOT_FOUND',
          message: 'Requested entity was not found.',
        },
      },
      'PROVIDER_NOT_FOUND_UNCLASSIFIED',
    ],
    [
      404,
      {
        error: {
          code: 404,
          message:
            'models/gemini-3.5-flash-lite is not found for API version v1beta, or is not supported for generateContent.',
        },
      },
      'MODEL_OR_METHOD_UNAVAILABLE',
    ],
    [
      404,
      {
        error: {
          message:
            'Model gemini-3.5-flash-lite does not support generateContent.',
        },
      },
      'MODEL_OR_METHOD_UNAVAILABLE',
    ],
    [
      404,
      {
        error: {
          message:
            'Access to Gemini 3.5 models is limited to users who have actively used them in the past.',
        },
      },
      'MODEL_ACCESS_RESTRICTED',
    ],
    [
      403,
      {
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message:
            'You are not authorized to access model gemini-3.5-flash-lite.',
        },
      },
      'MODEL_ACCESS_RESTRICTED',
    ],
    [403, { error: { message: 'Permission denied.' } }, 'PROVIDER_AUTH_DENIED'],
    [
      400,
      {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Invalid JSON schema in response_format.',
        },
      },
      'PROVIDER_REQUEST_REJECTED',
    ],
    [
      400,
      { error: { message: 'Unknown parameter max_tokens.' } },
      'PROVIDER_REQUEST_REJECTED',
    ],
    [
      400,
      { error: { message: 'Failed precondition.' } },
      'PROVIDER_UNAVAILABLE',
    ],
    [
      401,
      { error: { message: 'Invalid parameter schema.' } },
      'PROVIDER_AUTH_DENIED',
    ],
    [
      429,
      { error: { message: 'Access to model is restricted.' } },
      'PROVIDER_QUOTA_OR_RATE_LIMITED',
    ],
    [
      500,
      { error: { message: 'Invalid parameter schema.' } },
      'PROVIDER_UNAVAILABLE',
    ],
    [
      404,
      { message: 'Model gemini-3.5-flash-lite not found.' },
      'PROVIDER_NOT_FOUND_UNCLASSIFIED',
    ],
    [
      404,
      {
        error: { code: 400, message: 'Model gemini-3.5-flash-lite not found.' },
      },
      'PROVIDER_NOT_FOUND_UNCLASSIFIED',
    ],
    [
      404,
      {
        error: { code: {}, message: 'Model gemini-3.5-flash-lite not found.' },
      },
      'PROVIDER_NOT_FOUND_UNCLASSIFIED',
    ],
    [
      404,
      { error: { message: 'Access denied.' } },
      'PROVIDER_NOT_FOUND_UNCLASSIFIED',
    ],
  ])(
    'classifies HTTP %s using only structured, specific evidence (%#)',
    async (status, body, code) => {
      const request = jest.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status: status as number,
            headers: { 'content-type': 'application/json' },
          }),
      );
      await expect(
        runGeminiSyntheticSmoke(config, options(request)),
      ).rejects.toMatchObject({ code, httpStatus: status, retryable: false });
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    'Access to model gemini-3.5-flash-lite is not restricted.',
    'Parameter schema for model gemini-3.5-flash-lite is not supported for this endpoint.',
    'Model gemini-3.5-flash-lite exists. Another resource was not found.',
  ])(
    'does not infer model restrictions from unrelated or negated messages (%#)',
    async (message) => {
      const request = jest.fn(
        async () =>
          new Response(JSON.stringify({ error: { message } }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
      );
      await expect(
        runGeminiSyntheticSmoke(config, options(request)),
      ).rejects.toMatchObject({
        code: 'PROVIDER_NOT_FOUND_UNCLASSIFIED',
        httpStatus: 404,
      });
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['malformed', 'non-json', 'oversized', 'read-error'])(
    'safely handles %s error bodies',
    async (kind) => {
      const message =
        'Model gemini-3.5-flash-lite not found. dummy-test-credential';
      const text =
        kind === 'malformed'
          ? '{dummy-test-credential'
          : JSON.stringify({
              error: { message },
              padding: 'x'.repeat(kind === 'oversized' ? 4096 : 0),
            });
      const body =
        kind === 'read-error'
          ? new ReadableStream({
              start(controller) {
                controller.error(new Error('dummy-test-credential'));
              },
            })
          : text;
      const request = jest.fn(
        async () =>
          new Response(body, {
            status: 404,
            headers: {
              'content-type':
                kind === 'non-json' ? 'text/html' : 'application/json',
            },
          }),
      );
      try {
        await runGeminiSyntheticSmoke(config, options(request));
        throw new Error('Expected rejection');
      } catch (error) {
        expect(error).toMatchObject({
          code: 'PROVIDER_NOT_FOUND_UNCLASSIFIED',
          httpStatus: 404,
          retryable: false,
        });
        expect(String(error) + JSON.stringify(error)).not.toContain(
          'dummy-test-credential',
        );
      }
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it('does not inspect an oversized stream prefix and cancels the reader', async () => {
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          Buffer.from(
            JSON.stringify({
              error: { message: 'Model gemini-3.5-flash-lite not found.' },
              padding: 'x'.repeat(4096),
            }),
          ),
        );
      },
      cancel,
    });
    const request = jest.fn(
      async () =>
        new Response(body, {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await expect(
      runGeminiSyntheticSmoke(config, options(request)),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND_UNCLASSIFIED' });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('bounds a stalled error stream by the existing timeout', async () => {
    const cancel = jest.fn();
    const request = jest.fn(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await expect(
      runGeminiSyntheticSmoke({ ...config, timeoutMs: 5 }, options(request)),
    ).rejects.toMatchObject({
      code: 'PROVIDER_NOT_FOUND_UNCLASSIFIED',
      httpStatus: 404,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('never attaches provider messages, keys, headers or unknown fields to diagnostics', async () => {
    const request = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 404,
              status: 'NOT_FOUND',
              message:
                'Model gemini-3.5-flash-lite not found. dummy-test-credential',
              headers: { Authorization: 'Bearer dummy-test-credential' },
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
    );
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const report = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      await runGeminiSyntheticSmoke(config, options(request));
      throw new Error('Expected rejection');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'MODEL_OR_METHOD_UNAVAILABLE',
        httpStatus: 404,
      });
      expect(Object.keys(error as object).sort()).toEqual([
        'code',
        'httpStatus',
        'retryable',
      ]);
      expect(String(error) + JSON.stringify(error)).not.toMatch(
        /dummy-test-credential|Authorization|Bearer|Model gemini/,
      );
    }
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('times out and sanitizes network errors without retry', async () => {
    const request = jest.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () =>
            reject(new Error('dummy-test-credential')),
          );
        }),
    );
    await expect(
      runGeminiSyntheticSmoke({ ...config, timeoutMs: 5 }, options(request)),
    ).rejects.toMatchObject({ code: 'MODEL_TIMEOUT', retryable: false });
    expect(request).toHaveBeenCalledTimes(1);
    const failure = jest.fn(async () => {
      throw new Error('dummy-test-credential');
    });
    await expect(
      runGeminiSyntheticSmoke(config, options(failure)),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: false });
    expect(failure).toHaveBeenCalledTimes(1);
  });
});
