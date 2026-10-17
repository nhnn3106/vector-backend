import {
  TARGET_DATA_SOURCE_FLAGS,
  type TargetGuardCode,
} from './target-contracts';
import { checkTargetConsistency } from './target-guard';

// Synthetic observations: no Docker inspection or database proof is performed.
const fixture = () => {
  const labels = {
    'vector.agent.owner': 'agent-postgres-test-session-v1',
    'vector.agent.session': 'a'.repeat(64),
    'vector.agent.disposable': 'true',
  };
  const environment = [
    'PGDATA',
    'POSTGRES_DB',
    'POSTGRES_USER',
    'POSTGRES_PASSWORD',
  ].map((name, index) => ({ name, valueDigest: String(index + 1).repeat(64) }));
  return {
    creationRecord: {
      sessionNonce: 'a'.repeat(64),
      containerId: 'b'.repeat(64),
      imageId: `sha256:${'c'.repeat(64)}`,
      networkId: 'd'.repeat(64),
      database: 'agent_test_synthetic',
      user: 'agent_test_user',
      markerToken: 'e'.repeat(64),
      host: '127.0.0.1',
      port: 54321,
      dataDirectory: '/var/lib/postgresql/data',
      environment,
    },
    inspection: {
      containerId: 'b'.repeat(64),
      imageId: `sha256:${'c'.repeat(64)}`,
      labels,
      running: true,
      database: 'agent_test_synthetic',
      user: 'agent_test_user',
      environment: environment.map((entry) => ({ ...entry })),
      portBindings: [
        {
          containerPort: 5432,
          protocol: 'tcp',
          hostIp: '127.0.0.1',
          hostPort: 54321,
        },
      ],
      mounts: [
        {
          type: 'tmpfs',
          destination: '/var/lib/postgresql/data',
          sizeBytes: 268435456,
        },
      ],
      binds: [],
      volumesFrom: [],
      secrets: [],
      privileged: false,
      capabilitiesAdded: [],
      devices: [],
      extraHosts: [],
      pidMode: '',
      ipcMode: 'private',
      networkMode: 'd'.repeat(64),
      network: {
        id: 'd'.repeat(64),
        labels: { ...labels },
        driver: 'bridge',
        internal: false,
        attachedContainerIds: ['b'.repeat(64)],
      },
      marker: {
        kind: 'agent-disposable-target-v1',
        sessionNonce: 'a'.repeat(64),
        containerId: 'b'.repeat(64),
        token: 'e'.repeat(64),
        database: 'agent_test_synthetic',
        user: 'agent_test_user',
      },
    },
    request: {
      host: '127.0.0.1',
      port: 54321,
      database: 'agent_test_synthetic',
      user: 'agent_test_user',
      options: { ...TARGET_DATA_SOURCE_FLAGS },
      environmentOverrides: {},
    },
  };
};

function mutate(input: object, path: string[], value: unknown): void {
  let target: object = input;
  for (const key of path.slice(0, -1)) {
    const next: unknown = Reflect.get(target, key);
    if (typeof next !== 'object' || next === null)
      throw new Error('Invalid test path');
    target = next;
  }
  Reflect.set(target, path[path.length - 1], value);
}

const cases: [string, string[], unknown, TargetGuardCode][] = [
  [
    'container ID',
    ['inspection', 'containerId'],
    'f'.repeat(64),
    'CONTAINER_MISMATCH',
  ],
  [
    'image digest',
    ['inspection', 'imageId'],
    `sha256:${'f'.repeat(64)}`,
    'CONTAINER_MISMATCH',
  ],
  [
    'session nonce',
    ['creationRecord', 'sessionNonce'],
    'f'.repeat(64),
    'OWNERSHIP_MISMATCH',
  ],
  [
    'container nonce label',
    ['inspection', 'labels', 'vector.agent.session'],
    'f'.repeat(64),
    'OWNERSHIP_MISMATCH',
  ],
  [
    'owner label',
    ['inspection', 'labels', 'vector.agent.owner'],
    'another-owner',
    'INVALID_CONTRACT',
  ],
  [
    'disposable label',
    ['inspection', 'labels', 'vector.agent.disposable'],
    'false',
    'INVALID_CONTRACT',
  ],
  [
    'network nonce',
    ['inspection', 'network', 'labels', 'vector.agent.session'],
    'f'.repeat(64),
    'OWNERSHIP_MISMATCH',
  ],
  [
    'network ID',
    ['inspection', 'network', 'id'],
    'f'.repeat(64),
    'OWNERSHIP_MISMATCH',
  ],
  [
    'network attachment',
    ['inspection', 'network', 'attachedContainerIds'],
    ['f'.repeat(64)],
    'OWNERSHIP_MISMATCH',
  ],
  [
    'shared network',
    ['inspection', 'network', 'attachedContainerIds'],
    ['b'.repeat(64), 'f'.repeat(64)],
    'INVALID_CONTRACT',
  ],
  [
    'unexpected internal network',
    ['inspection', 'network', 'internal'],
    true,
    'INVALID_CONTRACT',
  ],
  [
    'host networking',
    ['inspection', 'networkMode'],
    'host',
    'INVALID_CONTRACT',
  ],
  [
    'wrong network mode',
    ['inspection', 'networkMode'],
    'f'.repeat(64),
    'OWNERSHIP_MISMATCH',
  ],
  ['not running', ['inspection', 'running'], false, 'INVALID_CONTRACT'],
  [
    'database',
    ['inspection', 'database'],
    'production',
    'DATABASE_IDENTITY_MISMATCH',
  ],
  ['user', ['inspection', 'user'], 'postgres', 'DATABASE_IDENTITY_MISMATCH'],
  [
    'requested database',
    ['request', 'database'],
    'production',
    'DATABASE_IDENTITY_MISMATCH',
  ],
  [
    'requested user',
    ['request', 'user'],
    'postgres',
    'DATABASE_IDENTITY_MISMATCH',
  ],
  ['host alias', ['request', 'host'], 'localhost', 'INVALID_CONTRACT'],
  ['remote host', ['request', 'host'], '192.0.2.1', 'INVALID_CONTRACT'],
  ['IPv6 not approved', ['request', 'host'], '::1', 'INVALID_CONTRACT'],
  [
    'all-interface binding',
    ['inspection', 'portBindings', '0', 'hostIp'],
    '0.0.0.0',
    'INVALID_CONTRACT',
  ],
  ['wrong port', ['request', 'port'], 54322, 'PORT_MAPPING_MISMATCH'],
  [
    'inspection port',
    ['inspection', 'portBindings', '0', 'hostPort'],
    54322,
    'PORT_MAPPING_MISMATCH',
  ],
  ['string port', ['request', 'port'], '54321', 'INVALID_CONTRACT'],
  ['zero port', ['request', 'port'], 0, 'INVALID_CONTRACT'],
  ['port overflow', ['request', 'port'], 65536, 'INVALID_CONTRACT'],
  ['fractional port', ['request', 'port'], 54321.5, 'INVALID_CONTRACT'],
  [
    'wrong service port',
    ['inspection', 'portBindings', '0', 'containerPort'],
    5433,
    'INVALID_CONTRACT',
  ],
  ['missing mapping', ['inspection', 'portBindings'], [], 'INVALID_CONTRACT'],
  [
    'volume mount',
    ['inspection', 'mounts', '0', 'type'],
    'volume',
    'INVALID_CONTRACT',
  ],
  [
    'host mount',
    ['inspection', 'mounts', '0', 'type'],
    'bind',
    'INVALID_CONTRACT',
  ],
  [
    'unexpected mount target',
    ['inspection', 'mounts', '0', 'destination'],
    '/run/secrets',
    'INVALID_CONTRACT',
  ],
  [
    'volume source',
    ['inspection', 'mounts', '0', 'source'],
    '/host/data',
    'INVALID_CONTRACT',
  ],
  ['missing memory storage', ['inspection', 'mounts'], [], 'INVALID_CONTRACT'],
  [
    'unbounded memory storage',
    ['inspection', 'mounts', '0', 'sizeBytes'],
    2147483648,
    'INVALID_CONTRACT',
  ],
  ['binds', ['inspection', 'binds'], ['/host:/data'], 'INVALID_CONTRACT'],
  [
    'volumes from',
    ['inspection', 'volumesFrom'],
    ['production'],
    'INVALID_CONTRACT',
  ],
  [
    'secrets',
    ['inspection', 'secrets'],
    ['production-secret'],
    'INVALID_CONTRACT',
  ],
  ['privileged', ['inspection', 'privileged'], true, 'INVALID_CONTRACT'],
  [
    'capabilities',
    ['inspection', 'capabilitiesAdded'],
    ['SYS_ADMIN'],
    'INVALID_CONTRACT',
  ],
  ['devices', ['inspection', 'devices'], ['/dev/sda'], 'INVALID_CONTRACT'],
  ['host PID', ['inspection', 'pidMode'], 'host', 'INVALID_CONTRACT'],
  ['host IPC', ['inspection', 'ipcMode'], 'host', 'INVALID_CONTRACT'],
  [
    'extra host',
    ['inspection', 'extraHosts'],
    ['host:host-gateway'],
    'INVALID_CONTRACT',
  ],
  ['missing marker', ['inspection', 'marker'], undefined, 'INVALID_CONTRACT'],
  ['JSON null marker', ['inspection', 'marker'], null, 'INVALID_CONTRACT'],
  [
    'forged marker',
    ['inspection', 'marker', 'token'],
    'f'.repeat(64),
    'MARKER_MISMATCH',
  ],
  [
    'marker nonce',
    ['inspection', 'marker', 'sessionNonce'],
    'f'.repeat(64),
    'MARKER_MISMATCH',
  ],
  [
    'marker container',
    ['inspection', 'marker', 'containerId'],
    'f'.repeat(64),
    'MARKER_MISMATCH',
  ],
  [
    'marker database',
    ['inspection', 'marker', 'database'],
    'production',
    'MARKER_MISMATCH',
  ],
  [
    'marker user',
    ['inspection', 'marker', 'user'],
    'postgres',
    'MARKER_MISMATCH',
  ],
  ['verified flag', ['request', 'verified'], true, 'INVALID_CONTRACT'],
  ['SSL option', ['request', 'options', 'ssl'], false, 'INVALID_CONTRACT'],
  [
    'entity auto-load',
    ['request', 'options', 'entities'],
    [],
    'INVALID_CONTRACT',
  ],
  [
    'password override',
    ['request', 'password'],
    'synthetic-secret',
    'INVALID_CONTRACT',
  ],
  [
    'environment digest mismatch',
    ['inspection', 'environment', '3', 'valueDigest'],
    'f'.repeat(64),
    'ENVIRONMENT_MISMATCH',
  ],
  [
    'unknown environment name',
    ['inspection', 'environment', '3', 'name'],
    'DATABASE_URL',
    'INVALID_CONTRACT',
  ],
  [
    'raw environment value',
    ['inspection', 'environment', '3', 'value'],
    'synthetic-secret',
    'INVALID_CONTRACT',
  ],
];

describe('Pure disposable target consistency guard (no authorization)', () => {
  it.each([
    ['creationRecord', 'sessionNonce'],
    ['creationRecord', 'containerId'],
    ['creationRecord', 'database'],
    ['creationRecord', 'user'],
    ['inspection', 'imageId'],
  ])('rejects trailing newline in %s.%s', (section, key) => {
    const input = fixture();
    const record: unknown = Reflect.get(input, section);
    if (typeof record !== 'object' || record === null)
      throw new Error('Invalid fixture');
    const value: unknown = Reflect.get(record, key);
    if (typeof value !== 'string') throw new Error('Invalid fixture');
    mutate(input, [section, key], `${value}\n`);
    expect(checkTargetConsistency(input)).toMatchObject({
      status: 'REJECTED',
      code: 'INVALID_CONTRACT',
    });
  });
  it('accepts the synthetic description without issuing a capability or connection options', () => {
    expect(checkTargetConsistency(fixture())).toEqual({
      status: 'CONSISTENT_NOT_VERIFIED',
      connectionAuthorized: false,
    });
  });
  it.each(cases)('fails closed for %s', (_name, path, value, code) => {
    const input = fixture();
    mutate(input, path, value);
    expect(checkTargetConsistency(input)).toEqual({
      status: 'REJECTED',
      code,
      connectionAuthorized: false,
    });
  });
  it.each(Object.keys(TARGET_DATA_SOURCE_FLAGS))(
    'rejects unsafe %s and requires explicit false',
    (key) => {
      for (const value of [true, undefined, null, 'false', 0]) {
        const input = fixture();
        mutate(input, ['request', 'options', key], value);
        expect(checkTargetConsistency(input)).toMatchObject({
          status: 'REJECTED',
          code: 'INVALID_CONTRACT',
        });
      }
    },
  );
  it.each([
    'DATABASE_URL',
    'DB_HOST',
    'PGHOST',
    'PGPASSWORD',
    'POSTGRES_PASSWORD',
    'OPENROUTER_API_KEY',
  ])('rejects inherited %s overrides without echoing values', (name) => {
    const input = fixture();
    mutate(
      input,
      ['request', 'environmentOverrides', name],
      'synthetic-secret',
    );
    const result = checkTargetConsistency(input);
    expect(result).toMatchObject({
      status: 'REJECTED',
      code: 'INVALID_CONTRACT',
    });
    expect(JSON.stringify(result)).not.toContain('synthetic-secret');
  });
  it('rejects extra port bindings or mounts even when the first is valid', () => {
    const input = fixture();
    input.inspection.portBindings.push({ ...input.inspection.portBindings[0] });
    expect(checkTargetConsistency(input).status).toBe('REJECTED');
    const next = fixture();
    next.inspection.mounts.push({ ...next.inspection.mounts[0] });
    expect(checkTargetConsistency(next).status).toBe('REJECTED');
  });
  it('rejects duplicate or missing required environment entries', () => {
    const input = fixture();
    input.inspection.environment[3] = { ...input.inspection.environment[0] };
    expect(checkTargetConsistency(input).status).toBe('REJECTED');
    input.inspection.environment = [];
    expect(checkTargetConsistency(input).status).toBe('REJECTED');
  });
  it('compares complete environment inventories independent of ordering', () => {
    const input = fixture();
    input.inspection.environment.reverse();
    expect(checkTargetConsistency(input).status).toBe(
      'CONSISTENT_NOT_VERIFIED',
    );
    input.inspection.environment.push({
      name: 'LANG',
      valueDigest: 'f'.repeat(64),
    });
    expect(checkTargetConsistency(input)).toMatchObject({
      code: 'ENVIRONMENT_MISMATCH',
    });
  });
  it.each([
    null,
    undefined,
    true,
    [],
    { verified: true },
    'postgresql://synthetic:secret@localhost/business',
  ])('rejects unsupported root input %p', (input) => {
    expect(checkTargetConsistency(input)).toEqual({
      status: 'REJECTED',
      code: 'INVALID_CONTRACT',
      connectionAuthorized: false,
    });
  });
  it('redacts hostile getter errors, returns no stack/cause and stays bounded', () => {
    const input = {
      get creationRecord() {
        throw new Error('synthetic-secret SQL password=forbidden');
      },
    };
    const result = checkTargetConsistency(input);
    expect(JSON.stringify(result)).toBe(
      '{"status":"REJECTED","code":"INVALID_CONTRACT","connectionAuthorized":false}',
    );
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(128);
  });
  it('does not mutate inputs and returns an immutable diagnostic', () => {
    const input = fixture();
    const before = structuredClone(input);
    expect(Object.isFrozen(checkTargetConsistency(input))).toBe(true);
    expect(input).toEqual(before);
  });
  it('does not mistake a fully forged matching fixture for real ownership proof', () => {
    const result = checkTargetConsistency(structuredClone(fixture()));
    expect(result.connectionAuthorized).toBe(false);
    expect(Object.keys(result).sort()).toEqual([
      'connectionAuthorized',
      'status',
    ]);
  });
  it('imports and evaluates without infrastructure, configuration or shell modules', () => {
    const forbidden = [
      'typeorm',
      'pg',
      'dotenv',
      'node:child_process',
      'child_process',
      'node:net',
      'net',
      'node:fs',
      'fs',
      '../../src/app.module',
    ];
    const calls = jest.fn(() => {
      throw new Error('Forbidden infrastructure import');
    });
    const originalEnvironment = process.env;
    const secretReads = jest.fn();
    try {
      process.env = new Proxy(originalEnvironment, {
        get(target, key) {
          if (typeof key !== 'string') return undefined;
          if (
            /^(DATABASE_URL|DB_|PG|POSTGRES|OPENROUTER)|SECRET|PASSWORD/.test(
              key,
            )
          ) {
            secretReads(key);
            throw new Error('Environment secret access forbidden');
          }
          return target[key];
        },
      });
      for (const name of forbidden) jest.doMock(name, calls);
      jest.isolateModules(() => {
        const guard =
          jest.requireActual<typeof import('./target-guard')>('./target-guard');
        expect(guard.checkTargetConsistency(fixture()).status).toBe(
          'CONSISTENT_NOT_VERIFIED',
        );
      });
      expect(calls).not.toHaveBeenCalled();
      expect(secretReads).not.toHaveBeenCalled();
    } finally {
      process.env = originalEnvironment;
      for (const name of forbidden) jest.dontMock(name);
    }
  });
});
