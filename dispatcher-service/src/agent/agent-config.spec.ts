import {
  AgentConfigSchema,
  AgentConfigurationError,
  parseAgentConfig,
} from './agent-config';

describe('Pure Agent configuration and hard caps', () => {
  it('defaults all flags off and keeps approved privacy, models and retention', () => {
    const config = parseAgentConfig({});
    expect([
      config.enabled,
      config.llmEnabled,
      config.retentionEnabled,
    ]).toEqual([false, false, false]);
    expect(config.privacy).toEqual({
      require_parameters: true,
      data_collection: 'deny',
      zdr: true,
    });
    expect([
      config.evidenceRetentionDays,
      config.historyRetentionDays,
      config.admissionGuaranteeDays,
    ]).toEqual([30, 90, 90]);
    expect(config.liveInferenceGate).toBe('BLOCKED_LIVE_INFERENCE');
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.privacy)).toBe(true);
  });
  const bounds: [string, number][] = [
    ['AGENT_MAX_TOOL_EXECUTIONS', 8],
    ['AGENT_MAX_TOOL_PROJECTION_BYTES', 8192],
    ['AGENT_MAX_INPUT_PROJECTION_BYTES', 49152],
    ['AGENT_MAX_INFRASTRUCTURE_ATTEMPTS', 3],
    ['AGENT_MAX_MODEL_ATTEMPTS', 4],
    ['AGENT_RUN_TIMEOUT_MS', 90000],
    ['AGENT_LEASE_MS', 120000],
    ['AGENT_HEARTBEAT_MS', 20000],
    ['AGENT_MODEL_TIMEOUT_MS', 20000],
    ['AGENT_READ_TIMEOUT_MS', 3000],
    ['AGENT_SIMULATION_TIMEOUT_MS', 10000],
    ['AGENT_DAILY_QUOTA', 30],
    ['AGENT_PROACTIVE_QUOTA', 20],
    ['AGENT_REACTIVE_QUOTA', 10],
    ['AGENT_ATTEMPTS_PER_MINUTE', 10],
  ];
  it.each(bounds)('accepts exact cap and rejects cap+1 for %s', (key, cap) => {
    expect(() => parseAgentConfig({ [key]: String(cap) })).not.toThrow();
    expect(() => parseAgentConfig({ [key]: String(cap + 1) })).toThrow(
      AgentConfigurationError,
    );
  });
  it.each(['', '4abc', '4.0', '1e1', '-1', ' 4', '04', '9007199254740993'])(
    'rejects malformed integer %j',
    (value) => {
      expect(() =>
        parseAgentConfig({ AGENT_MAX_MODEL_ATTEMPTS: value }),
      ).toThrow('AGENT_CONFIG_INVALID');
    },
  );
  it.each(['1', 'TRUE', '', ' true', 'yes'])(
    'rejects malformed boolean %j',
    (value) => {
      expect(() => parseAgentConfig({ AGENT_ENABLED: value })).toThrow(
        'AGENT_CONFIG_INVALID',
      );
    },
  );
  it('allows lowered, consistent bounds without silently raising quotas', () => {
    const config = parseAgentConfig({
      AGENT_MAX_TOOL_EXECUTIONS: '2',
      AGENT_DAILY_QUOTA: '10',
      AGENT_PROACTIVE_QUOTA: '5',
      AGENT_REACTIVE_QUOTA: '5',
    });
    expect(config.dailyQuota).toBe(10);
    expect(config.maxToolExecutions).toBe(2);
    // Admission may reserve two calls even when a run can consume only one;
    // the runtime must release the unused reservation, not increase the call cap.
    expect(
      parseAgentConfig({ AGENT_MAX_MODEL_ATTEMPTS: '1' }).maxModelAttempts,
    ).toBe(1);
    expect(
      parseAgentConfig({
        AGENT_DAILY_QUOTA: '0',
        AGENT_PROACTIVE_QUOTA: '0',
        AGENT_REACTIVE_QUOTA: '0',
      }).dailyQuota,
    ).toBe(0);
  });
  it.each([
    { AGENT_DAILY_QUOTA: '20' },
    { AGENT_MAX_MODEL_ATTEMPTS: '0' },
    { AGENT_LEASE_MS: '90000' },
    { AGENT_LEASE_MS: '40000', AGENT_RUN_TIMEOUT_MS: '30000' },
    { AGENT_RUN_TIMEOUT_MS: '10000' },
    { AGENT_MAX_INPUT_PROJECTION_BYTES: '8000' },
    { AGENT_RETENTION_ENABLED: 'true' },
    { AGENT_ENABLED: 'true', AGENT_LLM_ENABLED: 'true' },
    { AGENT_PRIMARY_MODEL: 'paid-model' },
    { AGENT_ZDR: 'false' },
    { AGENT_APPROVAL_ENABLED: 'true' },
    { AGENT_EVIDENCE_RETENTION_DAYS: '1' },
  ])('fails unsafe configuration %j', (environment) => {
    expect(() => parseAgentConfig(environment)).toThrow('AGENT_CONFIG_INVALID');
  });
  it('does not leak supplied values into configuration errors or read secret values', () => {
    const environment = { AGENT_MAX_MODEL_ATTEMPTS: 'PRIVATE_SENTINEL' };
    try {
      parseAgentConfig(environment);
      throw new Error('Expected rejection');
    } catch (error) {
      expect((error as Error).message).not.toContain('PRIVATE_SENTINEL');
    }
    const source = new Proxy(
      { JWT_SECRET: 'secret', OPENROUTER_API_KEY: 'secret' },
      {
        get(target, key: string) {
          if (['JWT_SECRET', 'OPENROUTER_API_KEY'].includes(key))
            throw new Error('SECRET_READ');
          return Reflect.get(target, key) as string | undefined;
        },
      },
    );
    expect(() => parseAgentConfig(source)).not.toThrow();
  });
  it('rejects direct unsafe config objects as well as environment input', () => {
    const config = parseAgentConfig({});
    expect(
      AgentConfigSchema.safeParse({
        ...config,
        privacy: { ...config.privacy, zdr: false },
      }).success,
    ).toBe(false);
    expect(
      AgentConfigSchema.safeParse({ ...config, protectActiveWorkflows: false })
        .success,
    ).toBe(false);
    expect(
      AgentConfigSchema.safeParse({ ...config, historyRetentionDays: 1 })
        .success,
    ).toBe(false);
    expect(
      AgentConfigSchema.safeParse({ ...config, unexpected: true }).success,
    ).toBe(false);
  });
});

describe('Agent import isolation', () => {
  it('does not load business infrastructure, read secrets, fetch or schedule work', () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('UNEXPECTED_FETCH');
    });
    const timerSpy = jest.spyOn(globalThis, 'setTimeout');
    const intervalSpy = jest.spyOn(globalThis, 'setInterval');
    const environment = process.env;
    const readSecrets: string[] = [];
    process.env = new Proxy(environment, {
      get(target, key: string) {
        if (['OPENROUTER_API_KEY', 'JWT_SECRET', 'DB_PASSWORD'].includes(key))
          readSecrets.push(key);
        return Reflect.get(target, key);
      },
    });
    const blockedModules = ['dotenv', 'typeorm', 'amqplib', '../app.module'];
    blockedModules.forEach((name) =>
      jest.doMock(name, () => {
        throw new Error(`FORBIDDEN_IMPORT:${name}`);
      }),
    );
    try {
      jest.isolateModules(() => {
        jest.requireActual<typeof import('./contracts/agent.schemas')>(
          './contracts/agent.schemas',
        );
        jest.requireActual<typeof import('./contracts/agent-events')>(
          './contracts/agent-events',
        );
        jest.requireActual<typeof import('./contracts/agent-context')>(
          './contracts/agent-context',
        );
        jest.requireActual<typeof import('./agent-config')>('./agent-config');
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(timerSpy).not.toHaveBeenCalled();
      expect(intervalSpy).not.toHaveBeenCalled();
      expect(readSecrets).toEqual([]);
    } finally {
      process.env = environment;
      blockedModules.forEach((name) => jest.dontMock(name));
      fetchSpy.mockRestore();
      timerSpy.mockRestore();
      intervalSpy.mockRestore();
    }
  });
});
