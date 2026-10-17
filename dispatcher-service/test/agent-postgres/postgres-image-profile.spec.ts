import {
  PROVISIONAL_POSTGRES_PROFILE,
  PostgresProfileRequestSchema,
  ProvisionalPostgresProfileSchema,
} from './postgres-image-profile';
import {
  TargetBootDescriptionSchema,
  TargetDatabaseRoleDescriptionSchema,
  TargetPermissionDescriptionSchema,
  TargetPhaseDescriptionSchema,
  TargetProvenanceDescriptionSchema,
} from './target-contracts';
import { checkTargetConsistency } from './target-guard';

function mutate(input: object, path: string[], value: unknown): void {
  let target = input;
  for (const key of path.slice(0, -1)) {
    const next: unknown = Reflect.get(target, key);
    if (typeof next !== 'object' || next === null)
      throw new Error('Invalid test path');
    target = next;
  }
  Reflect.set(target, path[path.length - 1], value);
}
const profile = () => structuredClone(PROVISIONAL_POSTGRES_PROFILE);
const boot = () => ({
  daemonId: 'synthetic-local-daemon',
  daemonBootInstance: 'UNVERIFIED',
  containerId: 'b'.repeat(64),
  startedAt: '2026-10-11T00:00:00.000Z',
  pid: 123,
  restartCount: 0,
});
const observation = () => ({
  kind: 'OBSERVATION_DESCRIPTION',
  claimedSource: 'MOCK',
  sessionNonce: 'a'.repeat(64),
  capturedAtMonotonicMs: 100.5,
  boot: boot(),
});
const role = () => ({
  purpose: 'PROBE',
  database: 'synthetic_test',
  user: 'synthetic_user',
  superuser: false,
  createDatabase: false,
  createRole: false,
  migrationAuthorized: false,
});

describe('B1 immutable provisional PostgreSQL image profile', () => {
  it('pins the three exact approved publication identifiers independently', () => {
    const image = PROVISIONAL_POSTGRES_PROFILE.image;
    expect(image.ociIndexDigest).toBe(
      'sha256:3645570cccdfa447589da9f57dd740faa29b30938e861289a5574b6ca6b03826',
    );
    expect(image.platformManifestDigest).toBe(
      'sha256:66aafa11cf15800a3c94763f7e11d1e7b2e37e5e84bc4ce027cb6e1e4bfaf4df',
    );
    expect(image.configImageId).toBe(
      'sha256:589f742565e4f6d22149176b032974f55f8201a8a37b71ed587ec5c6902e689f',
    );
    expect(
      new Set([
        image.ociIndexDigest,
        image.platformManifestDigest,
        image.configImageId,
      ]).size,
    ).toBe(3);
    expect(image.pullReference).toBe(
      `docker.io/library/postgres@${image.platformManifestDigest}`,
    );
  });
  it('validates the approved candidate while preserving both unverified compatibility states', () => {
    expect(ProvisionalPostgresProfileSchema.parse(profile())).toEqual(
      PROVISIONAL_POSTGRES_PROFILE,
    );
    expect(PROVISIONAL_POSTGRES_PROFILE).toMatchObject({
      status: 'PROVISIONAL_CANDIDATE',
      deploymentCompatibility: 'UNVERIFIED',
      dockerDesktopCompatibility: 'UNVERIFIED',
      connectionAuthorized: false,
      migrationAuthorized: false,
      image: {
        tag: '17.11-bookworm',
        os: 'linux',
        architecture: 'amd64',
        postgresVersion: '17.11',
        serverVersionNum: 170011,
      },
    });
  });
  it('freezes the complete nested policy, including empty arrays and tuple members', () => {
    function inspect(value: unknown): void {
      if (typeof value !== 'object' || value === null) return;
      expect(Object.isFrozen(value)).toBe(true);
      for (const next of Object.values(value)) inspect(next);
    }
    inspect(PROVISIONAL_POSTGRES_PROFILE);
    expect(
      Reflect.set(PROVISIONAL_POSTGRES_PROFILE.image, 'tag', 'latest'),
    ).toBe(false);
    expect(
      Reflect.set(
        PROVISIONAL_POSTGRES_PROFILE.hostConfigPolicy.mounts[0],
        'sizeBytes',
        1,
      ),
    ).toBe(false);
    expect(() =>
      Array.prototype.push.call(
        PROVISIONAL_POSTGRES_PROFILE.hostConfigPolicy.binds,
        'forbidden',
      ),
    ).toThrow();
  });
  it('fixes approved memory/storage limits and bounded CPU/PID defaults', () => {
    expect(PROVISIONAL_POSTGRES_PROFILE.hostConfigPolicy).toMatchObject({
      memoryBytes: 2 * 1024 ** 3,
      nanoCpus: 1000000000,
      pidsLimit: 128,
      network: {
        driver: 'bridge',
        internal: false,
        external: false,
        ownership: 'EXACT_SESSION_REQUIRED',
      },
      mounts: [
        {
          type: 'tmpfs',
          destination: '/var/lib/postgresql/data',
          sizeBytes: 512 * 1024 ** 2,
        },
      ],
    });
    expect(PROVISIONAL_POSTGRES_PROFILE.engineMinimum).toEqual({
      major: 28,
      minor: 0,
      patch: 0,
    });
  });
  const invalid: [string, string[], unknown][] = [
    ['index digest', ['image', 'ociIndexDigest'], `sha256:${'f'.repeat(64)}`],
    [
      'manifest digest',
      ['image', 'platformManifestDigest'],
      `sha256:${'f'.repeat(64)}`,
    ],
    ['config image ID', ['image', 'configImageId'], `sha256:${'f'.repeat(64)}`],
    [
      'manifest mistaken for config',
      ['image', 'configImageId'],
      PROVISIONAL_POSTGRES_PROFILE.image.platformManifestDigest,
    ],
    [
      'index mistaken for platform manifest',
      ['image', 'platformManifestDigest'],
      PROVISIONAL_POSTGRES_PROFILE.image.ociIndexDigest,
    ],
    ['floating pull', ['image', 'pullReference'], 'postgres:17.11-bookworm'],
    ['latest tag', ['image', 'tag'], 'latest'],
    ['major-only tag', ['image', 'tag'], '17'],
    ['different minor', ['image', 'postgresVersion'], '17.10'],
    ['different server version', ['image', 'serverVersionNum'], 180006],
    ['other repository', ['image', 'repository'], 'caller/postgres'],
    ['wrong platform', ['image', 'os'], 'windows'],
    ['wrong architecture', ['image', 'architecture'], 'arm64'],
    ['PG18 layout', ['image', 'pgdata'], '/var/lib/postgresql/18/docker'],
    [
      'extra image URL',
      ['image', 'url'],
      'postgresql://synthetic:secret@localhost/test',
    ],
    [
      'mount layout',
      ['hostConfigPolicy', 'mounts', '0', 'destination'],
      '/var/lib/postgresql',
    ],
    ['anonymous volume', ['hostConfigPolicy', 'mounts', '0', 'type'], 'volume'],
    ['bind mount', ['hostConfigPolicy', 'mounts', '0', 'type'], 'bind'],
    [
      'named mount',
      ['hostConfigPolicy', 'mounts', '0', 'source'],
      'existing-volume',
    ],
    [
      'wrong tmpfs size',
      ['hostConfigPolicy', 'mounts', '0', 'sizeBytes'],
      1073741824,
    ],
    ['missing tmpfs', ['hostConfigPolicy', 'mounts'], []],
    ['host binds', ['hostConfigPolicy', 'binds'], ['/host:/data']],
    ['volumes-from', ['hostConfigPolicy', 'volumesFrom'], ['business']],
    ['init script', ['hostConfigPolicy', 'initScripts'], ['/host/init.sql']],
    ['extra WAL', ['hostConfigPolicy', 'walMounts'], ['/host/wal']],
    ['secret mount', ['hostConfigPolicy', 'secrets'], ['business-secret']],
    ['privileged', ['hostConfigPolicy', 'privileged'], true],
    ['capabilities', ['hostConfigPolicy', 'capAdd'], ['SYS_ADMIN']],
    ['device', ['hostConfigPolicy', 'devices'], ['/dev/sda']],
    ['extra host', ['hostConfigPolicy', 'extraHosts'], ['host:host-gateway']],
    ['host PID', ['hostConfigPolicy', 'pidMode'], 'host'],
    ['host IPC', ['hostConfigPolicy', 'ipcMode'], 'host'],
    ['restart policy', ['hostConfigPolicy', 'restartPolicy'], 'always'],
    ['memory unlimited', ['hostConfigPolicy', 'memoryBytes'], 0],
    ['CPU unlimited', ['hostConfigPolicy', 'nanoCpus'], 0],
    ['PID unlimited', ['hostConfigPolicy', 'pidsLimit'], -1],
    [
      'unknown HostConfig option',
      ['hostConfigPolicy', 'SecurityOpt'],
      ['seccomp=unconfined'],
    ],
    [
      'command override',
      ['hostConfigPolicy', 'Cmd'],
      ['sh', '-c', 'synthetic command'],
    ],
    [
      'all-interface port',
      ['hostConfigPolicy', 'ports', '0', 'hostIp'],
      '0.0.0.0',
    ],
    ['IPv6 port', ['hostConfigPolicy', 'ports', '0', 'hostIp'], '::1'],
    ['fixed host port', ['hostConfigPolicy', 'ports', '0', 'hostPort'], 5432],
    [
      'caller port allocation',
      ['hostConfigPolicy', 'ports', '0', 'allocation'],
      'CALLER_ASSIGNED',
    ],
    [
      'wrong server port',
      ['hostConfigPolicy', 'ports', '0', 'containerPort'],
      5433,
    ],
    ['UDP', ['hostConfigPolicy', 'ports', '0', 'protocol'], 'udp'],
    ['external network', ['hostConfigPolicy', 'network', 'external'], true],
    [
      'unexpected internal network',
      ['hostConfigPolicy', 'network', 'internal'],
      true,
    ],
    ['overlay network', ['hostConfigPolicy', 'network', 'driver'], 'overlay'],
    ['host network', ['hostConfigPolicy', 'network', 'mode'], 'host'],
    [
      'caller-owned network',
      ['hostConfigPolicy', 'network', 'ownership'],
      'CALLER_VERIFIED',
    ],
    ['old Engine', ['engineMinimum', 'major'], 27],
    ['unknown profile', ['profileId'], 'other'],
    ['claimed compatibility', ['deploymentCompatibility'], 'VERIFIED'],
    [
      'claimed Docker compatibility',
      ['dockerDesktopCompatibility'],
      'VERIFIED',
    ],
    ['claimed connection authority', ['connectionAuthorized'], true],
    ['claimed migration authority', ['migrationAuthorized'], true],
  ];
  it.each(invalid)(
    'rejects %s without changing the approved profile',
    (_label, path, value) => {
      const input = profile();
      mutate(input, path, value);
      expect(ProvisionalPostgresProfileSchema.safeParse(input).success).toBe(
        false,
      );
    },
  );
  it.each([
    'password',
    'credentials',
    'DATABASE_URL',
    'environment',
    'overrides',
    'verified',
    'HostConfig',
  ])('rejects unknown/sensitive top-level %s', (key) => {
    expect(
      ProvisionalPostgresProfileSchema.safeParse({
        ...profile(),
        [key]: 'synthetic-forbidden',
      }).success,
    ).toBe(false);
    expect(
      PostgresProfileRequestSchema.safeParse({
        profileId: PROVISIONAL_POSTGRES_PROFILE.profileId,
        [key]: 'synthetic-forbidden',
      }).success,
    ).toBe(false);
  });
  it('permits only candidate selection, never caller-selected image or option payloads', () => {
    expect(
      PostgresProfileRequestSchema.parse({
        profileId: PROVISIONAL_POSTGRES_PROFILE.profileId,
      }),
    ).toEqual({ profileId: PROVISIONAL_POSTGRES_PROFILE.profileId });
    for (const input of [
      null,
      {},
      'postgres:latest',
      { profileId: 'other' },
      {
        profileId: PROVISIONAL_POSTGRES_PROFILE.profileId,
        image: profile().image,
      },
    ])
      expect(PostgresProfileRequestSchema.safeParse(input).success).toBe(false);
  });
  it('rejects extra ports and mounts even when the first member is valid', () => {
    for (const key of ['ports', 'mounts'] as const) {
      const input = profile();
      mutate(
        input,
        ['hostConfigPolicy', key],
        [...input.hostConfigPolicy[key], ...input.hostConfigPolicy[key]],
      );
      expect(ProvisionalPostgresProfileSchema.safeParse(input).success).toBe(
        false,
      );
    }
  });
});

describe('B1 phase/boot/provenance/role descriptions confer no authority', () => {
  it('separates daemon identity from an unverified daemon boot instance', () => {
    expect(TargetBootDescriptionSchema.parse(boot())).toEqual(boot());
    expect(
      TargetBootDescriptionSchema.safeParse({
        ...boot(),
        daemonBootInstance: boot().daemonId,
      }).success,
    ).toBe(false);
  });
  it.each([
    ['daemonId', ''],
    ['daemonId', 'daemon\n'],
    ['containerId', 'short'],
    ['startedAt', 'invalid'],
    ['startedAt', '2026-10-11T00:00:00+07:00'],
    ['pid', 0],
    ['pid', 0.5],
    ['pid', '123'],
    ['pid', 2147483648],
    ['restartCount', -1],
    ['restartCount', 0.5],
    ['restartCount', null],
    ['verified', true],
    ['daemonBootInstance', 'VERIFIED'],
  ])('rejects malformed boot %s=%p', (key, value) => {
    expect(
      TargetBootDescriptionSchema.safeParse({ ...boot(), [key]: value })
        .success,
    ).toBe(false);
  });
  it.each(['MOCK', 'REAL_DOCKER_API'])(
    'does not trust a %s provenance label',
    (claimedSource) => {
      const parsed = TargetProvenanceDescriptionSchema.parse({
        ...observation(),
        claimedSource,
      });
      expect(checkTargetConsistency(parsed)).toMatchObject({
        status: 'REJECTED',
        connectionAuthorized: false,
      });
    },
  );
  it.each([
    ['sessionNonce', 'short'],
    ['capturedAtMonotonicMs', -1],
    ['capturedAtMonotonicMs', Infinity],
    ['capturedAtMonotonicMs', NaN],
    ['capturedAtMonotonicMs', Number.MAX_SAFE_INTEGER + 1],
    ['capturedAtMonotonicMs', '100'],
    ['claimedSource', 'CALLER'],
    ['boot', null],
    ['verified', true],
  ])('rejects malformed provenance %s=%p', (key, value) => {
    expect(
      TargetProvenanceDescriptionSchema.safeParse({
        ...observation(),
        [key]: value,
      }).success,
    ).toBe(false);
  });
  it.each([
    'NEW',
    'RESOURCE_CREATED',
    'EXTERNAL_VERIFIED',
    'CONNECTABLE',
    'DB_VERIFIED',
    'CLOSING',
    'CLOSED',
    'REVOKED',
  ])('parses %s only as an unauthorized description', (phase) => {
    const hasExternal = [
      'EXTERNAL_VERIFIED',
      'CONNECTABLE',
      'DB_VERIFIED',
    ].includes(phase);
    const parsed = TargetPhaseDescriptionSchema.parse({
      phase,
      connectionAuthorized: false,
      migrationAuthorized: false,
      externalObservation: hasExternal ? observation() : null,
      databaseRole: phase === 'DB_VERIFIED' ? role() : null,
    });
    expect(parsed.connectionAuthorized).toBe(false);
    expect(parsed.migrationAuthorized).toBe(false);
    expect(checkTargetConsistency(parsed).connectionAuthorized).toBe(false);
  });
  it.each([
    { phase: 'VERIFIED', externalObservation: null, databaseRole: null },
    {
      phase: 'EXTERNAL_VERIFIED',
      externalObservation: null,
      databaseRole: null,
    },
    {
      phase: 'DB_VERIFIED',
      externalObservation: observation(),
      databaseRole: null,
    },
    { phase: 'NEW', externalObservation: observation(), databaseRole: null },
    {
      phase: 'EXTERNAL_VERIFIED',
      externalObservation: observation(),
      databaseRole: role(),
    },
  ])('rejects inconsistent phase description $phase', (value) => {
    expect(
      TargetPhaseDescriptionSchema.safeParse({
        ...value,
        connectionAuthorized: false,
        migrationAuthorized: false,
      }).success,
    ).toBe(false);
  });
  it.each(['BOOTSTRAP', 'PROBE', 'FUTURE_MIGRATION'])(
    'keeps %s role declaration separate from migration rights',
    (purpose) => {
      const input =
        purpose === 'BOOTSTRAP'
          ? {
              purpose,
              database: 'synthetic_test',
              user: 'synthetic_user',
              superuser: true,
              migrationAuthorized: false,
            }
          : { ...role(), purpose };
      expect(
        TargetDatabaseRoleDescriptionSchema.parse(input).migrationAuthorized,
      ).toBe(false);
      expect(
        TargetDatabaseRoleDescriptionSchema.safeParse({
          ...input,
          migrationAuthorized: true,
        }).success,
      ).toBe(false);
      expect(
        TargetDatabaseRoleDescriptionSchema.safeParse({
          ...input,
          password: 'synthetic-forbidden',
        }).success,
      ).toBe(false);
    },
  );
  it.each(['superuser', 'createDatabase', 'createRole'])(
    'rejects PROBE privilege escalation %s',
    (key) => {
      expect(
        TargetDatabaseRoleDescriptionSchema.safeParse({
          ...role(),
          [key]: true,
        }).success,
      ).toBe(false);
    },
  );
  it.each(['CONNECT', 'FUTURE_MIGRATE'])(
    'permission %s is not an issued handle',
    (kind) => {
      const input = {
        kind,
        issued: false,
        connectionAuthorized: false,
        migrationAuthorized: false,
      };
      const parsed = TargetPermissionDescriptionSchema.parse(input);
      expect(checkTargetConsistency(parsed).connectionAuthorized).toBe(false);
      for (const key of [
        'issued',
        'connectionAuthorized',
        'migrationAuthorized',
      ])
        expect(
          TargetPermissionDescriptionSchema.safeParse({ ...input, [key]: true })
            .success,
        ).toBe(false);
      expect(
        TargetPermissionDescriptionSchema.safeParse({
          ...input,
          verified: true,
        }).success,
      ).toBe(false);
    },
  );
  it('rejects unknown permission, incomplete phase and forged authority fields', () => {
    expect(
      TargetPermissionDescriptionSchema.safeParse({
        kind: 'ADMIN',
        issued: false,
        connectionAuthorized: false,
        migrationAuthorized: false,
      }).success,
    ).toBe(false);
    expect(
      TargetPhaseDescriptionSchema.safeParse({ phase: 'NEW' }).success,
    ).toBe(false);
    for (const key of [
      'connectionAuthorized',
      'migrationAuthorized',
      'verified',
    ])
      expect(
        TargetPhaseDescriptionSchema.safeParse({
          phase: 'DB_VERIFIED',
          externalObservation: observation(),
          databaseRole: role(),
          connectionAuthorized: false,
          migrationAuthorized: false,
          [key]: true,
        }).success,
      ).toBe(false);
  });
  it('imports pure profile/contracts without configuration, infrastructure or environment access', () => {
    const forbidden = [
      'typeorm',
      'pg',
      'dotenv',
      'node:child_process',
      'node:http',
      'node:https',
      'node:net',
      'node:fs',
      '../../src/app.module',
    ];
    const calls = jest.fn(() => {
      throw new Error('Infrastructure import forbidden');
    });
    const original = process.env;
    const secretReads = jest.fn();
    try {
      process.env = new Proxy(original, {
        get(target, key) {
          if (typeof key !== 'string') return undefined;
          if (
            /^(DATABASE_URL|DB_|PG|POSTGRES|DOCKER|OPENROUTER)|SECRET|PASSWORD/.test(
              key,
            )
          ) {
            secretReads(key);
            throw new Error('Environment access forbidden');
          }
          return target[key];
        },
      });
      for (const name of forbidden) jest.doMock(name, calls);
      jest.isolateModules(() => {
        const candidate = jest.requireActual<
          typeof import('./postgres-image-profile')
        >('./postgres-image-profile');
        const contracts =
          jest.requireActual<typeof import('./target-contracts')>(
            './target-contracts',
          );
        expect(
          candidate.PROVISIONAL_POSTGRES_PROFILE.connectionAuthorized,
        ).toBe(false);
        expect(
          contracts.TargetBootDescriptionSchema.parse(boot())
            .daemonBootInstance,
        ).toBe('UNVERIFIED');
      });
      expect(calls).not.toHaveBeenCalled();
      expect(secretReads).not.toHaveBeenCalled();
    } finally {
      process.env = original;
      for (const name of forbidden) jest.dontMock(name);
    }
  });
});
