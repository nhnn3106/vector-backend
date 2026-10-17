import { createHash } from 'node:crypto';
import { PROVISIONAL_POSTGRES_PROFILE as profile } from './postgres-image-profile';
import { TARGET_DATA_SOURCE_FLAGS } from './target-contracts';
import { checkTargetConsistency } from './target-guard';
import {
  validateCleanupContainerInspection,
  validateCleanupAttachedNetworkInspection,
  validateCleanupEmptyNetworkInspection,
  validateCleanupMarkerArchive,
  validateRawCreatedContainerInspection,
  validateRawLifecycleContainerInspection,
  validateRawEmptyOwnedNetworkInspection,
  validateLifecycleExpectation,
  decodeOwnershipMarkerArchive,
  encodeOwnershipMarkerArchive,
  validateEngineInfo,
  validateEngineVersion,
  validateRawContainerInspection,
  validateRawImageInspection,
  validateRawNetworkInspection,
} from './docker-inspection';

// Synthetic API1.48 observations, never real environment verification.
const imageEnv = {
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/17/bin',
  GOSU_VERSION: '1.19',
  LANG: 'en_US.utf8',
  PG_MAJOR: '17',
  PG_VERSION: '17.11-1.pgdg12+2',
  PGDATA: '/var/lib/postgresql/data',
};
function fixture() {
  const containerId = 'b'.repeat(64),
    networkId = 'd'.repeat(64),
    sessionNonce = 'a'.repeat(64);
  const labels = {
    'vector.agent.owner': 'agent-postgres-test-session-v1',
    'vector.agent.session': sessionNonce,
    'vector.agent.disposable': 'true',
  };
  const env = {
    ...imageEnv,
    POSTGRES_DB: 'agent_test',
    POSTGRES_USER: 'agent_user',
    POSTGRES_PASSWORD: 'synthetic-only-not-a-secret',
  };
  const record = {
    sessionNonce,
    containerId,
    imageId: profile.image.platformManifestDigest,
    networkId,
    database: env.POSTGRES_DB,
    user: env.POSTGRES_USER,
    markerToken: 'e'.repeat(64),
    host: '127.0.0.1',
    port: 54321,
    dataDirectory: imageEnv.PGDATA,
    environment: Object.entries(env).map(([name, value]) => ({
      name,
      valueDigest: createHash('sha256').update(value).digest('hex'),
    })),
  };
  const config = {
    User: '',
    Env: Object.entries(imageEnv).map(([key, value]) => `${key}=${value}`),
    Entrypoint: ['docker-entrypoint.sh'],
    Cmd: ['postgres'],
    WorkingDir: '',
    Volumes: { [imageEnv.PGDATA]: {} },
    ExposedPorts: { '5432/tcp': {} },
    StopSignal: 'SIGINT',
    Labels: null,
  };
  const image = {
    Id: profile.image.platformManifestDigest,
    RepoDigests: [profile.image.pullReference],
    Os: 'linux',
    Architecture: 'amd64',
    Config: config,
  };
  const binding = { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '54321' }] };
  const createdAt = '2026-10-11T00:00:00.000Z';
  const container = {
    Id: containerId,
    Image: profile.image.platformManifestDigest,
    Created: createdAt,
    RestartCount: 0,
    Path: 'docker-entrypoint.sh',
    Args: ['postgres'],
    State: {
      Status: 'running',
      Running: true,
      Paused: false,
      Restarting: false,
      OOMKilled: false,
      Dead: false,
      Pid: 123,
      ExitCode: 0,
      Error: '',
      StartedAt: '2026-10-11T00:00:01.000Z',
    },
    Config: {
      ...config,
      Env: Object.entries(env).map(([key, value]) => `${key}=${value}`),
      Labels: labels,
      Image: profile.image.pullReference,
      Hostname: containerId.slice(0, 12),
      AttachStdout: true,
      AttachStderr: true,
    },
    HostConfig: {
      Binds: null,
      Mounts: [
        {
          Type: 'tmpfs',
          Target: imageEnv.PGDATA,
          Source: '',
          ReadOnly: false,
          TmpfsOptions: { SizeBytes: 536870912, Mode: 0 },
        },
      ],
      VolumesFrom: null,
      Privileged: false,
      CapAdd: null,
      Devices: [],
      PidMode: '',
      IpcMode: 'private',
      NetworkMode: networkId,
      RestartPolicy: { Name: 'no', MaximumRetryCount: 0 },
      ExtraHosts: null,
      PortBindings: binding,
      PublishAllPorts: false,
      ReadonlyRootfs: false,
      AutoRemove: false,
      Memory: 2147483648,
      NanoCpus: 1000000000,
      PidsLimit: 128,
    },
    Mounts: [
      {
        Type: 'tmpfs',
        Source: '',
        Destination: imageEnv.PGDATA,
        Mode: '',
        RW: true,
        Propagation: '',
      },
    ],
    NetworkSettings: {
      Ports: structuredClone(binding),
      Networks: { owned: { NetworkID: networkId } },
    },
  };
  const network = {
    Id: networkId,
    Driver: 'bridge',
    Scope: 'local',
    Internal: false,
    Labels: labels,
    Attachable: false,
    Ingress: false,
    ConfigOnly: false,
    EnableIPv6: false,
    Options: {},
    Containers: {
      [containerId]: { EndpointID: 'f'.repeat(64), Name: 'owned' },
    },
    IPAM: {
      Driver: 'default',
      Options: {},
      Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.28.0.1' }],
    },
  };
  const marker = {
    kind: 'agent-disposable-target-v1',
    sessionNonce,
    containerId,
    token: record.markerToken,
    database: record.database,
    user: record.user,
  };
  return {
    record,
    expected: { record, createdAt },
    image,
    container,
    network,
    marker,
  };
}
describe('cleanup-only nonsecret descriptions', () => {
  function cleanup(
    phase: 'CREATED_NEVER_STARTED' | 'RUNNING_PINNED' | 'STOPPED_PINNED',
  ) {
    const f = fixture();
    const identity = {
      sessionNonce: f.record.sessionNonce,
      containerId: f.record.containerId,
      networkId: f.record.networkId,
      imageId: f.record.imageId,
      profileId: profile.profileId,
      daemonId: 'synthetic-daemon',
      database: f.record.database,
      user: f.record.user,
      host: f.record.host,
      dataDirectory: f.record.dataDirectory,
      createdAt: f.container.Created,
      environment: f.record.environment,
    };
    const boot = {
      startedAt: f.container.State.StartedAt,
      pid: 123,
      restartCount: 0,
    };
    f.container.HostConfig.PortBindings['5432/tcp'][0].HostPort = '';
    if (phase === 'CREATED_NEVER_STARTED') {
      Object.assign(f.container.State, {
        Status: 'created',
        Running: false,
        Pid: 0,
        StartedAt: '0001-01-01T00:00:00Z',
        FinishedAt: '0001-01-01T00:00:00Z',
      });
      f.container.Mounts = [];
      Reflect.set(f.container.NetworkSettings, 'Ports', {});
    } else if (phase === 'STOPPED_PINNED') {
      Object.assign(f.container.State, {
        Status: 'exited',
        Running: false,
        Pid: 0,
        FinishedAt: '2026-10-11T00:00:02.000Z',
      });
      Reflect.set(f.container.NetworkSettings, 'Ports', {});
    }
    return {
      ...f,
      expectation: {
        phase,
        identity,
        actualPort: phase === 'CREATED_NEVER_STARTED' ? null : f.record.port,
        boot: phase === 'CREATED_NEVER_STARTED' ? null : boot,
      },
    };
  }
  const phases = [
    'CREATED_NEVER_STARTED',
    'RUNNING_PINNED',
    'STOPPED_PINNED',
  ] as const;
  it.each(phases)('validates %s without credentials or authority', (phase) => {
    const f = cleanup(phase);
    const result = validateCleanupContainerInspection(
      f.container,
      f.expectation,
    );
    expect(result).toMatchObject({
      ok: true,
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(JSON.stringify(result)).not.toContain('synthetic-only-not-a-secret');
    expect(JSON.stringify(result)).not.toContain('markerToken');
    if (result.ok)
      expect(result.value.actualPort).toBe(
        phase === 'RUNNING_PINNED' ? f.record.port : null,
      );
  });
  const unsafe: [string, unknown][] = [
    ['Id', 'c'.repeat(64)],
    ['Image', 'sha256:' + 'c'.repeat(64)],
    ['Created', '2026-10-11T00:00:00.001Z'],
    ['Created', undefined],
    ['Config.Labels', {}],
    ['Config.Env', []],
    ['HostConfig.Binds', ['/prod:/tmp']],
    ['HostConfig.Mounts', []],
    ['HostConfig.Privileged', true],
    ['HostConfig.Memory', 1],
    ['HostConfig.NanoCpus', 1],
    ['HostConfig.PidsLimit', 1],
    ['HostConfig.NetworkMode', 'host'],
    ['HostConfig.UnknownOption', true],
    ['HostConfig.PortBindings.5432/tcp.0.HostIp', '::1'],
    ['NetworkSettings.Networks', {}],
    ['State.OOMKilled', true],
    ['State.Dead', true],
    ['State.ExitCode', 137],
    ['RestartCount', 1],
    ['State.Error', 'raw-secret-exception'],
    ['Config.Env', ['POSTGRES_PASSWORD=unexpected']],
  ];
  describe.each(phases)('%s retains complete raw predicates', (phase) => {
    it.each(unsafe)('rejects %s / %j', (path, value) => {
      const f = cleanup(phase);
      mutate(f.container, path, value);
      const result = validateCleanupContainerInspection(
        f.container,
        f.expectation,
      );
      expect(result.ok).toBe(false);
      expect(result).toMatchObject({
        connectionAuthorized: false,
        migrationAuthorized: false,
      });
      expect(JSON.stringify(result)).not.toContain('raw-secret-exception');
    });
    it.each(['missing', 'duplicate', 'unknown', 'changed'])(
      'rejects %s environment inventory',
      (mode) => {
        const f = cleanup(phase);
        if (mode === 'missing') f.container.Config.Env.pop();
        if (mode === 'duplicate')
          f.container.Config.Env.push(f.container.Config.Env[0]);
        if (mode === 'unknown')
          f.container.Config.Env.push('DATABASE_URL=synthetic');
        if (mode === 'changed')
          f.container.Config.Env[f.container.Config.Env.length - 1] =
            'POSTGRES_PASSWORD=đã-thay-đổi';
        expect(
          validateCleanupContainerInspection(f.container, f.expectation).ok,
        ).toBe(false);
      },
    );
  });
  it.each([
    ['identity.markerToken', 'e'.repeat(64)],
    ['identity.password', 'synthetic'],
    ['identity.environment', []],
    ['actualPort', undefined],
    ['boot', {}],
    ['phase', 'RUNNING'],
    ['identity.imageId', 'sha256:' + 'c'.repeat(64)],
    ['identity.profileId', 'other'],
    ['identity.createdAt', null],
    ['verified', true],
  ] as [string, unknown][])(
    'rejects malformed cleanup expectation %s',
    (path, value) => {
      const f = cleanup('RUNNING_PINNED');
      mutate(f.expectation, path, value);
      expect(
        validateCleanupContainerInspection(f.container, f.expectation).ok,
      ).toBe(false);
    },
  );
  it.each([
    ['State.Pid', 124],
    ['State.StartedAt', '2026-10-11T00:00:03Z'],
    ['NetworkSettings.Ports.5432/tcp.0.HostPort', '54322'],
    ['NetworkSettings.Ports.5432/tcp.0.HostIp', '0.0.0.0'],
    ['NetworkSettings.Ports', {}],
  ] as [string, unknown][])('rejects running mismatch %s', (path, value) => {
    const f = cleanup('RUNNING_PINNED');
    mutate(f.container, path, value);
    expect(
      validateCleanupContainerInspection(f.container, f.expectation).ok,
    ).toBe(false);
  });
  it('rejects stopped FinishedAt earlier than original boot', () => {
    const f = cleanup('STOPPED_PINNED');
    Reflect.set(f.container.State, 'FinishedAt', f.container.Created);
    expect(
      validateCleanupContainerInspection(f.container, f.expectation).ok,
    ).toBe(false);
  });
  it('accepts exit 137 only after an acknowledged stop with the same owned identity', () => {
    const f = cleanup('STOPPED_PINNED');
    Reflect.set(f.container.State, 'ExitCode', 137);
    expect(
      validateCleanupContainerInspection(f.container, f.expectation).ok,
    ).toBe(false);
    expect(
      validateCleanupContainerInspection(f.container, {
        ...f.expectation,
        stopAcknowledged: true,
      }).ok,
    ).toBe(true);
    Reflect.set(f.container.Config.Labels, 'vector.agent.owner', 'other-owner');
    expect(
      validateCleanupContainerInspection(f.container, {
        ...f.expectation,
        stopAcknowledged: true,
      }).ok,
    ).toBe(false);
  });
  it('rejects unexpected stopped process outcomes', () => {
    const f = cleanup('STOPPED_PINNED');
    Reflect.set(f.container.State, 'ExitCode', 42);
    expect(
      validateCleanupContainerInspection(f.container, {
        ...f.expectation,
        stopAcknowledged: true,
      }).ok,
    ).toBe(false);
  });
  it('validates attached and empty owned networks with no marker or port', () => {
    const f = fixture();
    const expected = {
      networkId: f.record.networkId,
      sessionNonce: f.record.sessionNonce,
    };
    expect(
      validateCleanupAttachedNetworkInspection(f.network, {
        ...expected,
        containerId: f.record.containerId,
      }),
    ).toMatchObject({ ok: true, migrationAuthorized: false });
    Reflect.set(f.network, 'Containers', {});
    expect(
      validateCleanupEmptyNetworkInspection(f.network, expected),
    ).toMatchObject({ ok: true, migrationAuthorized: false });
  });
  it.each([
    null,
    undefined,
    [],
    {},
    { ['c'.repeat(64)]: { EndpointID: 'f'.repeat(64), Name: 'other' } },
  ])('rejects attached network inventory %j', (attachments) => {
    const f = fixture();
    Reflect.set(f.network, 'Containers', attachments);
    expect(
      validateCleanupAttachedNetworkInspection(f.network, {
        networkId: f.record.networkId,
        sessionNonce: f.record.sessionNonce,
        containerId: f.record.containerId,
      }).ok,
    ).toBe(false);
  });
  it.each(['attached', 'unknown', 'internal', 'wrong-nonce'])(
    'rejects unsafe empty network %s',
    (mode) => {
      const f = fixture();
      if (mode !== 'attached') Reflect.set(f.network, 'Containers', {});
      if (mode === 'unknown') Reflect.set(f.network, 'Endpoints', {});
      if (mode === 'internal') f.network.Internal = true;
      if (mode === 'wrong-nonce')
        f.network.Labels['vector.agent.session'] = 'c'.repeat(64);
      expect(
        validateCleanupEmptyNetworkInspection(f.network, {
          networkId: f.record.networkId,
          sessionNonce: f.record.sessionNonce,
        }).ok,
      ).toBe(false);
    },
  );
  function markerFixture() {
    const f = fixture();
    const archive = encodeOwnershipMarkerArchive(f.marker);
    if (!archive.ok) throw new Error('Invalid synthetic marker');
    return {
      ...f,
      archive: archive.value,
      expected: {
        sessionNonce: f.record.sessionNonce,
        containerId: f.record.containerId,
        database: f.record.database,
        user: f.record.user,
        tokenDigest: createHash('sha256')
          .update(f.marker.token, 'utf8')
          .digest('hex'),
        representation: 'TOKEN_HEX_UTF8_SHA256_V1',
      },
    };
  }
  it('validates original token-hex UTF8 digest and exports no token/archive', () => {
    const f = markerFixture();
    const result = validateCleanupMarkerArchive(f.archive, f.expected);
    expect(result).toMatchObject({
      ok: true,
      connectionAuthorized: false,
      migrationAuthorized: false,
    });
    expect(JSON.stringify(result)).not.toContain(f.marker.token);
  });
  it.each(['raw-bytes', 'json', 'tar', 'uppercase', 'missing', 'extra-token'])(
    'rejects marker digest/shape %s',
    (mode) => {
      const f = markerFixture();
      if (mode === 'raw-bytes')
        f.expected.tokenDigest = createHash('sha256')
          .update(Buffer.from(f.marker.token, 'hex'))
          .digest('hex');
      if (mode === 'json')
        f.expected.tokenDigest = createHash('sha256')
          .update(JSON.stringify(f.marker))
          .digest('hex');
      if (mode === 'tar')
        f.expected.tokenDigest = createHash('sha256')
          .update(f.archive)
          .digest('hex');
      if (mode === 'uppercase')
        f.expected.tokenDigest = f.expected.tokenDigest.toUpperCase();
      if (mode === 'missing') Reflect.deleteProperty(f.expected, 'tokenDigest');
      if (mode === 'extra-token')
        Reflect.set(f.expected, 'token', f.marker.token);
      expect(validateCleanupMarkerArchive(f.archive, f.expected).ok).toBe(
        false,
      );
    },
  );
});

function mutate(input: object, path: string, value: unknown): void {
  const keys = path.split('.');
  let target = input;
  for (const key of keys.slice(0, -1)) {
    const next: unknown = Reflect.get(target, key);
    if (!next || typeof next !== 'object') throw new Error('Invalid test path');
    target = next;
  }
  if (value === undefined) Reflect.deleteProperty(target, keys.at(-1)!);
  else Reflect.set(target, keys.at(-1)!, value);
}
const version = {
  Version: '28.0.0',
  ApiVersion: '1.48',
  MinAPIVersion: '1.24',
  Os: 'linux',
  Arch: 'amd64',
};
describe('Docker inspection pure validation', () => {
  it('accepts Engine 29 containerd platform manifest identity without claiming config observation', () => {
    const f = fixture();
    const result = validateRawImageInspection(f.image);
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.value.imageId).toBe(profile.image.platformManifestDigest);
    expect(profile.image.configImageId).not.toBe(
      profile.image.platformManifestDigest,
    );
  });
  it('rejects mismatched containerd manifest provenance even with correct image config', () => {
    const f = fixture();
    mutate(f.image, 'RepoDigests', ['postgres@' + profile.image.configImageId]);
    expect(validateRawImageInspection(f.image).ok).toBe(false);
    mutate(f.image, 'RepoDigests', [profile.image.pullReference]);
    mutate(f.image, 'Id', 'sha256:' + 'f'.repeat(64));
    expect(validateRawImageInspection(f.image).ok).toBe(false);
  });
  it('normalizes complete synthetic observations without granting authority', () => {
    const f = fixture();
    const container = validateRawContainerInspection(f.container, f.expected);
    const network = validateRawNetworkInspection(f.network, f.record);
    expect(validateRawImageInspection(f.image).ok).toBe(true);
    if (!container.ok || !network.ok) throw new Error('Fixture rejected');
    const inspection = {
      ...container.value.snapshot,
      network: network.value,
      marker: f.marker,
    };
    expect(
      checkTargetConsistency({
        creationRecord: f.record,
        inspection,
        request: {
          host: f.record.host,
          port: f.record.port,
          database: f.record.database,
          user: f.record.user,
          options: TARGET_DATA_SOURCE_FLAGS,
          environmentOverrides: {},
        },
      }),
    ).toEqual({
      status: 'CONSISTENT_NOT_VERIFIED',
      connectionAuthorized: false,
    });
    expect(JSON.stringify(container)).not.toContain('synthetic-only');
    expect(container.connectionAuthorized).toBe(false);
  });
  it.each([
    ['Version', '27.9.0'],
    ['Version', '28.0.0-beta'],
    ['ApiVersion', '1.47'],
    ['MinAPIVersion', '1.49'],
    ['ApiVersion', null],
    ['MinAPIVersion', undefined],
    ['Os', 'windows'],
    ['Arch', 'arm64'],
    ['Version', 28],
  ])('rejects engine version %s=%s', (key, value) => {
    const raw = { ...version };
    mutate(raw, String(key), value);
    expect(validateEngineVersion(raw).ok).toBe(false);
  });
  it('supports newer API only through fixed 1.48 and never claims daemon boot', () => {
    expect(validateEngineVersion({ ...version, Version: '28.0.0\n' }).ok).toBe(
      false,
    );
    expect(validateEngineVersion({ ...version, ApiVersion: '1.48\n' }).ok).toBe(
      false,
    );
    expect(
      validateEngineVersion({ ...version, ApiVersion: '1.52' }),
    ).toMatchObject({ ok: true, value: { apiVersion: '1.48' } });
    expect(
      validateEngineInfo(
        {
          ID: 'daemon-id',
          OSType: 'linux',
          Architecture: 'x86_64',
          ServerVersion: '28.0.0',
          Swarm: { LocalNodeState: 'inactive' },
        },
        'daemon-id',
      ),
    ).toMatchObject({
      ok: true,
      value: { daemonBootInstance: 'UNVERIFIED' },
      connectionAuthorized: false,
    });
  });
  it.each([
    ['ID', 'wrong'],
    ['OSType', 'windows'],
    ['Architecture', 'aarch64'],
    ['ServerVersion', '27.0.0'],
    ['Swarm.LocalNodeState', 'active'],
    ['ID', undefined],
  ])('rejects daemon %s', (path, value) => {
    const raw = {
      ID: 'daemon-id',
      OSType: 'linux',
      Architecture: 'x86_64',
      ServerVersion: '28.0.0',
      Swarm: { LocalNodeState: 'inactive' },
    };
    mutate(raw, String(path), value);
    expect(validateEngineInfo(raw, 'daemon-id').ok).toBe(false);
  });
  it.each([
    ['Id', profile.image.configImageId],
    ['Id', profile.image.ociIndexDigest],
    ['Architecture', 'arm64'],
    ['Os', 'windows'],
    ['RepoDigests', [`postgres@${profile.image.ociIndexDigest}`]],
    ['RepoDigests', []],
    ['Config.User', 'root'],
    ['Config.Cmd', ['bash']],
    ['Config.Volumes', {}],
    ['Config.Volumes', { '/other': {} }],
    ['Config.ExposedPorts', { '80/tcp': {} }],
    ['Config.Labels', { secret: 'bad' }],
    ['Config.WorkingDir', '/tmp'],
    ['Config.Healthcheck', { Test: ['CMD', 'curl'] }],
    ['Config.Env', ['PGDATA=/other']],
    ['Config.Env', undefined],
  ])('rejects image %s', (path, value) => {
    const f = fixture();
    mutate(f.image, String(path), value);
    expect(validateRawImageInspection(f.image).ok).toBe(false);
  });
  const badContainer: [string, unknown][] = [
    ['Id', 'f'.repeat(64)],
    ['Image', profile.image.configImageId],
    ['Created', '2026-10-10T00:00:00.000Z'],
    ['RestartCount', 1],
    ['State.Status', 'exited'],
    ['State.Running', false],
    ['State.Paused', true],
    ['State.Restarting', true],
    ['State.OOMKilled', true],
    ['State.Dead', true],
    ['State.Pid', 0],
    ['State.ExitCode', 1],
    ['State.Error', 'raw-secret'],
    ['State.StartedAt', '2026-10-10T00:00:00.000Z'],
    ['State.Running', undefined],
    ['Config.Labels.vector.agent.session', 'f'.repeat(64)],
    ['Config.Image', 'postgres:latest'],
    ['Config.User', 'root'],
    ['Config.Cmd', ['sh']],
    ['Config.Volumes', { '/var/lib/postgresql/data': {}, '/extra': {} }],
    ['Config.ExposedPorts', { '5432/tcp': {}, '80/tcp': {} }],
    ['Config.Hostname', 'custom'],
    ['Config.Hostname', 'ffffffffffff'],
    ['HostConfig.Privileged', true],
    ['HostConfig.CapAdd', ['SYS_ADMIN']],
    ['HostConfig.CapDrop', ['ALL']],
    ['HostConfig.Devices', [{}]],
    ['HostConfig.DeviceRequests', [{}]],
    ['HostConfig.PidMode', 'host'],
    ['HostConfig.IpcMode', 'host'],
    ['HostConfig.NetworkMode', 'host'],
    ['HostConfig.Binds', ['/host:/container']],
    ['HostConfig.VolumesFrom', ['other']],
    ['HostConfig.ExtraHosts', ['prod:1.2.3.4']],
    ['HostConfig.SecurityOpt', ['seccomp=unconfined']],
    ['HostConfig.Runtime', 'unsafe'],
    ['HostConfig.PublishAllPorts', true],
    ['HostConfig.AutoRemove', true],
    ['HostConfig.Memory', 0],
    ['HostConfig.NanoCpus', 0],
    ['HostConfig.PidsLimit', -1],
    ['HostConfig.RestartPolicy.Name', 'always'],
    ['HostConfig.Mounts.0.TmpfsOptions.SizeBytes', 268435456],
    ['HostConfig.Mounts.0.TmpfsOptions.SizeBytes', undefined],
    ['HostConfig.Mounts.0.Type', 'volume'],
    ['HostConfig.Mounts.0.Target', '/other'],
    ['HostConfig.Mounts.0.Source', 'named'],
    ['HostConfig.Mounts.0.ReadOnly', true],
    ['HostConfig.Mounts.0.TmpfsOptions.Mode', 511],
    ['HostConfig.Tmpfs', { '/extra': 'size=1g' }],
    ['HostConfig.Unknown', true],
    ['HostConfig.Init', true],
    ['HostConfig.CgroupnsMode', 'host'],
    ['HostConfig.Dns', ['1.1.1.1']],
    ['HostConfig.Sysctls', { x: 'y' }],
    ['HostConfig.MaskedPaths', []],
    ['HostConfig.ReadonlyPaths', []],
    ['HostConfig.Privileged', undefined],
    [
      'HostConfig.PortBindings',
      { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '54321' }] },
    ],
    [
      'HostConfig.PortBindings',
      { '5432/tcp': [{ HostIp: '::1', HostPort: '54321' }] },
    ],
    [
      'HostConfig.PortBindings',
      { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '54322' }] },
    ],
    [
      'HostConfig.PortBindings',
      { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
    ],
    [
      'HostConfig.PortBindings',
      {
        '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '54321' }],
        '80/tcp': [],
      },
    ],
    ['Mounts', []],
    ['Mounts.0.Type', 'volume'],
    ['Mounts.0.Source', '/host'],
    ['Mounts.0.Destination', '/other'],
    ['Mounts.0.RW', false],
    ['Mounts.0.Type', undefined],
    ['NetworkSettings.Ports', { '5432/tcp': null }],
    ['NetworkSettings.Ports', { '5432/tcp': [] }],
    [
      'NetworkSettings.Ports',
      { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '54322' }] },
    ],
    ['NetworkSettings.Networks', {}],
    ['NetworkSettings.GlobalIPv6Address', '::1'],
    ['NetworkSettings.IPv6Gateway', '::1'],
    ['NetworkSettings.Networks.owned.GlobalIPv6Address', '::1'],
    ['NetworkSettings.Networks.owned.IPAMConfig', { IPv4Address: '1.2.3.4' }],
    ['NetworkSettings.Networks.owned.DriverOpts', { unsafe: 'x' }],
    [
      'NetworkSettings.Networks',
      {
        one: { NetworkID: 'd'.repeat(64) },
        two: { NetworkID: 'f'.repeat(64) },
      },
    ],
  ];
  it.each(badContainer)('rejects container %s=%s', (path, value) => {
    const f = fixture();
    if (path === 'Config.Labels.vector.agent.session')
      Reflect.set(f.container.Config.Labels, 'vector.agent.session', value);
    else mutate(f.container, path, value);
    expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
      false,
    );
  });
  it.each([
    'POSTGRES_PASSWORD=wrong',
    'POSTGRES_DB=wrong',
    'POSTGRES_USER=wrong',
    'PGDATA=/other',
    'AWS_SECRET_ACCESS_KEY=bad',
    'POSTGRES_INITDB_ARGS=--unsafe',
    'PATH=wrong',
    'MALFORMED',
  ])('rejects container environment %s', (entry) => {
    const f = fixture();
    f.container.Config.Env.push(entry);
    expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
      false,
    );
  });
  it('detects stale container boot and changed environment without returning raw data', () => {
    const f = fixture();
    const result = validateRawContainerInspection(f.container, {
      ...f.expected,
      boot: {
        startedAt: f.container.State.StartedAt,
        pid: 124,
        restartCount: 0,
      },
    });
    expect(result).toEqual({
      ok: false,
      code: 'CONTAINER_MISMATCH',
      connectionAuthorized: false,
    });
    f.container.Config.Env = f.container.Config.Env.map((entry) =>
      entry.startsWith('POSTGRES_PASSWORD=')
        ? 'POSTGRES_PASSWORD=raw-secret'
        : entry,
    );
    expect(
      JSON.stringify(validateRawContainerInspection(f.container, f.expected)),
    ).not.toContain('raw-secret');
  });
  it.each([
    ['Id', 'f'.repeat(64)],
    ['Driver', 'overlay'],
    ['Scope', 'swarm'],
    ['Internal', true],
    ['Attachable', true],
    ['Ingress', true],
    ['ConfigOnly', true],
    ['EnableIPv6', true],
    ['EnableIPv4', false],
    ['Options', { unsafe: 'x' }],
    ['Labels', {}],
    ['Containers', {}],
    [
      'Containers',
      {
        ['b'.repeat(64)]: { EndpointID: 'f'.repeat(64), Name: 'owned' },
        ['c'.repeat(64)]: { EndpointID: 'f'.repeat(64), Name: 'foreign' },
      },
    ],
    ['IPAM.Driver', 'external'],
    ['IPAM.Config.0.Gateway', '999.1.2.3'],
    ['IPAM.Config.0.Subnet', '172.28.0.0/99'],
    ['IPAM.Config', []],
    ['IPAM.Options', { external: 'x' }],
    ['ConfigFrom', { Network: 'foreign' }],
    ['Internal', undefined],
  ])('rejects network %s', (path, value) => {
    const f = fixture();
    mutate(f.network, String(path), value);
    expect(validateRawNetworkInspection(f.network, f.record).ok).toBe(false);
  });
  it.each([null, [], 'secret', 1])(
    'rejects malformed observations %s',
    (value) => {
      const f = fixture();
      expect(validateRawImageInspection(value).ok).toBe(false);
      expect(validateRawContainerInspection(value, f.expected).ok).toBe(false);
      expect(validateRawNetworkInspection(value, f.record).ok).toBe(false);
    },
  );
});

function archive(): Buffer {
  const encoded = encodeOwnershipMarkerArchive(fixture().marker);
  if (!encoded.ok) throw new Error('Invalid marker fixture');
  return Buffer.from(encoded.value);
}
function repairChecksum(bytes: Buffer): void {
  const sum = [...bytes.subarray(0, 512)].reduce(
    (value, byte, index) => value + (index >= 148 && index < 156 ? 32 : byte),
    0,
  );
  bytes.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
}
describe('bounded single marker tar codec', () => {
  it('round trips without granting authority or host extraction', () => {
    expect(decodeOwnershipMarkerArchive(archive())).toEqual({
      ok: true,
      value: fixture().marker,
      connectionAuthorized: false,
    });
  });
  it.each([
    '../vector-agent-ownership.json',
    '/tmp/vector-agent-ownership.json',
    'other.json',
    './vector-agent-ownership.json',
  ])('rejects member path %s', (name) => {
    const bytes = archive();
    bytes.fill(0, 0, 100);
    bytes.write(name);
    repairChecksum(bytes);
    expect(decodeOwnershipMarkerArchive(bytes).ok).toBe(false);
  });
  it.each(['1', '2', '3', '5', 'x', 'g', 'L', 'K', '\0'])(
    'rejects tar type %s',
    (kind) => {
      const bytes = archive();
      bytes.write(kind, 156);
      repairChecksum(bytes);
      expect(decodeOwnershipMarkerArchive(bytes).ok).toBe(false);
    },
  );
  it.each([
    [157, 'target'],
    [345, 'prefix'],
    [257, 'xxxxx'],
    [263, '01'],
    [265, 'foreign'],
    [297, 'foreign'],
    [100, '0000777'],
    [108, '0000001'],
    [116, '0000001'],
    [124, '00000020000'],
    [136, 'invalid'],
  ])('rejects metadata at %s', (offset, value) => {
    const bytes = archive();
    bytes.write(String(value), Number(offset));
    repairChecksum(bytes);
    expect(decodeOwnershipMarkerArchive(bytes).ok).toBe(false);
  });
  it('rejects duplicate member, corrupted padding/checksum and invalid UTF8', () => {
    const duplicate = archive();
    archive().subarray(0, 512).copy(duplicate, 1024);
    expect(decodeOwnershipMarkerArchive(duplicate).ok).toBe(false);
    const padding = archive();
    padding[padding.length - 1] = 1;
    expect(decodeOwnershipMarkerArchive(padding).ok).toBe(false);
    const checksum = archive();
    checksum[148] = 57;
    expect(decodeOwnershipMarkerArchive(checksum).ok).toBe(false);
    const utf8 = archive();
    utf8[512] = 255;
    expect(decodeOwnershipMarkerArchive(utf8).ok).toBe(false);
  });
  it.each([
    Buffer.alloc(0),
    Buffer.alloc(16385),
    Buffer.alloc(1024),
    'not-buffer',
    null,
  ])('rejects invalid archive size/type', (value) =>
    expect(decodeOwnershipMarkerArchive(value).ok).toBe(false),
  );
  it.each([
    { password: 'secret' },
    { token: null },
    { sessionNonce: 'wrong' },
    { kind: 'verified' },
    { connectionAuthorized: true },
    { database: 'postgres://secret' },
    { containerId: '../id' },
  ])('rejects strict marker payload %s', (change) =>
    expect(
      encodeOwnershipMarkerArchive({ ...fixture().marker, ...change }).ok,
    ).toBe(false),
  );
  it('rejects JSON unknown fields during decode, not only encode', () => {
    const bytes = archive();
    const payload = Buffer.from(
      JSON.stringify({ ...fixture().marker, secret: 'sensitive' }),
    );
    bytes.fill(0, 512);
    payload.copy(bytes, 512);
    bytes.write(payload.length.toString(8).padStart(11, '0') + '\0', 124, 12);
    repairChecksum(bytes);
    expect(decodeOwnershipMarkerArchive(bytes)).toEqual({
      ok: false,
      code: 'MARKER_INVALID',
      connectionAuthorized: false,
    });
  });
  it('is import isolated', () => {
    const env = { ...process.env };
    jest.isolateModules(() => {
      expect(() => {
        jest.requireActual<typeof import('./docker-inspection')>(
          './docker-inspection',
        );
      }).not.toThrow();
    });
    expect(process.env).toEqual(env);
  });
});

describe('lifecycle-aware raw predicates (synthetic, no authority)', () => {
  const phases = [
    'STOPPED_BEFORE_START',
    'RUNNING',
    'STOPPED_AFTER_STOP',
  ] as const;
  function lifecycle(phase: (typeof phases)[number]) {
    const f = fixture();
    const boot = {
      startedAt: f.container.State.StartedAt,
      pid: f.container.State.Pid,
      restartCount: 0 as const,
    };
    const expected =
      phase === 'STOPPED_AFTER_STOP'
        ? { ...f.expected, phase, boot }
        : { ...f.expected, phase, record: { ...f.record, port: null } };
    f.container.HostConfig.PortBindings['5432/tcp'][0].HostPort = '';
    if (phase !== 'RUNNING') {
      Object.assign(f.container.State, {
        Status: phase === 'STOPPED_BEFORE_START' ? 'created' : 'exited',
        Running: false,
        Pid: 0,
        StartedAt:
          phase === 'STOPPED_BEFORE_START'
            ? '0001-01-01T00:00:00Z'
            : boot.startedAt,
        FinishedAt:
          phase === 'STOPPED_BEFORE_START'
            ? '0001-01-01T00:00:00Z'
            : '2026-10-11T00:00:02.000Z',
      });
      Reflect.set(f.container.NetworkSettings, 'Ports', { '5432/tcp': null });
      if (phase === 'STOPPED_BEFORE_START') f.container.Mounts = [];
    }
    return { ...f, expected };
  }
  it.each(phases)(
    'accepts complete %s without inventing observations',
    (phase) => {
      const f = lifecycle(phase);
      const result = validateRawLifecycleContainerInspection(
        f.container,
        f.expected,
      );
      expect(result).toMatchObject({
        ok: true,
        connectionAuthorized: false,
        value: { phase },
      });
      if (phase !== 'RUNNING')
        expect(result).toMatchObject({ value: { actualBinding: null } });
      expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
        false,
      );
    },
  );
  it('reports historical boot separately from the observed stopped state', () => {
    const f = lifecycle('STOPPED_AFTER_STOP');
    expect(
      validateRawLifecycleContainerInspection(f.container, f.expected),
    ).toMatchObject({
      value: {
        boot: null,
        priorRunningBoot: { pid: 123 },
        stoppedAt: '2026-10-11T00:00:02.000Z',
      },
    });
  });
  it('discovers actual port from observation and later pins port and boot', () => {
    const f = lifecycle('RUNNING');
    expect(
      validateRawLifecycleContainerInspection(f.container, f.expected),
    ).toMatchObject({
      value: { actualBinding: { hostIp: '127.0.0.1', hostPort: 54321 } },
    });
    const pinned = {
      ...f.expected,
      record: f.record,
      boot: {
        startedAt: f.container.State.StartedAt,
        pid: 123,
        restartCount: 0,
      },
    };
    expect(
      validateRawLifecycleContainerInspection(f.container, pinned).ok,
    ).toBe(true);
    expect(
      validateRawLifecycleContainerInspection(f.container, {
        ...pinned,
        record: { ...f.record, port: 54322 },
      }).ok,
    ).toBe(false);
    expect(
      validateRawLifecycleContainerInspection(f.container, {
        ...pinned,
        boot: { ...pinned.boot, pid: 124 },
      }).ok,
    ).toBe(false);
  });
  const unsafe: [string, unknown][] = [
    ['Id', 'c'.repeat(64)],
    ['Image', 'sha256:' + 'c'.repeat(64)],
    ['Created', '2026-10-11T00:00:03Z'],
    ['Config.Labels.vector.agent.session', 'c'.repeat(64)],
    ['Config.Image', 'postgres:latest'],
    ['Config.Hostname', 'c'.repeat(12)],
    ['Config.Env', ['POSTGRES_PASSWORD=secret']],
    ['Config.ExposedPorts', { '5432/tcp': {}, '22/tcp': {} }],
    ['HostConfig.Privileged', true],
    ['HostConfig.Binds', ['/tmp:/tmp']],
    ['HostConfig.VolumesFrom', ['other']],
    ['HostConfig.Mounts', []],
    ['HostConfig.Mounts.0.Type', 'volume'],
    ['HostConfig.Mounts.0.TmpfsOptions.SizeBytes', 1],
    ['HostConfig.Memory', 1],
    ['HostConfig.NanoCpus', 0],
    ['HostConfig.PidsLimit', 0],
    ['HostConfig.CapAdd', ['SYS_ADMIN']],
    ['HostConfig.Devices', [{}]],
    ['HostConfig.NetworkMode', 'host'],
    ['HostConfig.RestartPolicy.Name', 'always'],
    ['HostConfig.unknownUnsafe', true],
    ['HostConfig.PortBindings.5432/tcp.0.HostIp', '0.0.0.0'],
    ['HostConfig.PortBindings.5432/tcp.0.HostPort', '54321'],
    ['State.Paused', true],
    ['State.Restarting', true],
    ['State.Dead', true],
    ['State.OOMKilled', true],
    ['State.Error', 'raw-secret'],
    ['State.ExitCode', 1],
    ['State.Pid', undefined],
    ['State.StartedAt', undefined],
    ['RestartCount', 1],
    ['NetworkSettings.Networks', {}],
    ['NetworkSettings.Networks.owned.NetworkID', 'c'.repeat(64)],
  ];
  for (const phase of phases) {
    it.each(unsafe)('rejects ' + phase + ' unsafe %s', (path, value) => {
      const f = lifecycle(phase);
      // Dotted label keys are intentionally handled without path splitting.
      if (path === 'Config.Labels.vector.agent.session')
        Reflect.set(f.container.Config.Labels, 'vector.agent.session', value);
      else mutate(f.container, path, value);
      const result = validateRawLifecycleContainerInspection(
        f.container,
        f.expected,
      );
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('raw-secret');
    });
  }
  it.each([
    ['State.Status', 'running'],
    ['State.Running', true],
    ['State.Pid', 1],
    ['State.StartedAt', '2026-10-11T00:00:01Z'],
    ['State.FinishedAt', undefined],
    ['Mounts', [...fixture().container.Mounts, ...fixture().container.Mounts]],
    ['NetworkSettings.Ports', fixture().container.NetworkSettings.Ports],
  ] as [string, unknown][])('rejects pre-start wrong %s', (path, value) => {
    const f = lifecycle('STOPPED_BEFORE_START');
    mutate(f.container, path, value);
    expect(
      validateRawLifecycleContainerInspection(f.container, f.expected).ok,
    ).toBe(false);
  });
  it.each([
    ['State.Status', 'created'],
    ['State.Running', true],
    ['State.Pid', 1],
    ['State.FinishedAt', undefined],
    ['State.FinishedAt', '2026-10-10T00:00:00Z'],
    ['State.StartedAt', '2026-10-11T00:00:00.500Z'],
    ['Mounts', []],
    ['Mounts.0.Type', 'volume'],
    ['NetworkSettings.Ports', fixture().container.NetworkSettings.Ports],
  ] as [string, unknown][])('rejects post-stop wrong %s', (path, value) => {
    const f = lifecycle('STOPPED_AFTER_STOP');
    mutate(f.container, path, value);
    expect(
      validateRawLifecycleContainerInspection(f.container, f.expected).ok,
    ).toBe(false);
  });
  it.each([
    ['NetworkSettings.Ports', {}],
    ['NetworkSettings.Ports.5432/tcp', null],
    ['NetworkSettings.Ports.5432/tcp.0.HostIp', '::1'],
    ['NetworkSettings.Ports.5432/tcp.0.HostPort', '0'],
    ['NetworkSettings.Ports.5432/tcp.0.HostPort', '65536'],
    ['State.Pid', 0],
    ['State.StartedAt', 'malformed'],
  ] as [string, unknown][])('rejects discovery wrong %s', (path, value) => {
    const f = lifecycle('RUNNING');
    mutate(f.container, path, value);
    expect(
      validateRawLifecycleContainerInspection(f.container, f.expected).ok,
    ).toBe(false);
  });
  it.each([
    null,
    {},
    { phase: 'UNKNOWN' },
    { ...lifecycle('RUNNING').expected, verified: true },
    { ...lifecycle('STOPPED_AFTER_STOP').expected, boot: undefined },
    { ...lifecycle('STOPPED_BEFORE_START').expected, record: fixture().record },
  ])('rejects malformed phase expectations', (value) => {
    expect(validateLifecycleExpectation(value).ok).toBe(false);
  });
  function empty() {
    const f = fixture();
    Reflect.set(f.network, 'Containers', {});
    return f;
  }
  function observedNetwork(f: ReturnType<typeof fixture>) {
    return {
      ...f.network,
      EnableIPv4: true,
      ConfigFrom: { Network: '' },
      Options: { 'com.docker.network.enable_ipv4': 'true' },
      Status: {
        IPAM: {
          Subnets: {
            [f.network.IPAM.Config[0].Subnet]: {
              IPsInUse: 3,
              DynamicIPsAvailable: 65533,
            },
          },
        },
      },
    };
  }
  it('accepts the observed bounded Docker network shape for empty and attached inspections', () => {
    const f = empty();
    const raw = observedNetwork(f);
    const expected = {
      networkId: f.record.networkId,
      sessionNonce: f.record.sessionNonce,
    };
    expect(validateRawEmptyOwnedNetworkInspection(raw, expected).ok).toBe(true);
    expect(validateCleanupEmptyNetworkInspection(raw, expected).ok).toBe(true);
    const attached = fixture();
    const attachedRaw = observedNetwork(attached);
    expect(validateRawNetworkInspection(attachedRaw, attached.record).ok).toBe(
      true,
    );
    expect(
      validateCleanupAttachedNetworkInspection(attachedRaw, {
        networkId: attached.record.networkId,
        sessionNonce: attached.record.sessionNonce,
        containerId: attached.record.containerId,
      }).ok,
    ).toBe(true);
  });
  it('rejects inconsistent status subnet and altered IPv4 bridge option', () => {
    const f = empty();
    const expected = {
      networkId: f.record.networkId,
      sessionNonce: f.record.sessionNonce,
    };
    const wrongSubnet = observedNetwork(f);
    wrongSubnet.Status.IPAM.Subnets = {
      '172.21.0.0/16': { IPsInUse: 3, DynamicIPsAvailable: 65533 },
    };
    expect(
      validateRawEmptyOwnedNetworkInspection(wrongSubnet, expected).ok,
    ).toBe(false);
    const wrongOption = observedNetwork(f);
    wrongOption.Options['com.docker.network.enable_ipv4'] = 'false';
    expect(
      validateRawEmptyOwnedNetworkInspection(wrongOption, expected).ok,
    ).toBe(false);
  });
  it('accepts explicit empty owned network and preserves existing one-attachment predicate', () => {
    const f = empty();
    expect(
      validateRawEmptyOwnedNetworkInspection(f.network, {
        networkId: f.record.networkId,
        sessionNonce: f.record.sessionNonce,
      }),
    ).toMatchObject({
      ok: true,
      connectionAuthorized: false,
      value: { phase: 'EMPTY_OWNED_NETWORK', attachedContainerIds: [] },
    });
    expect(validateRawNetworkInspection(f.network, f.record).ok).toBe(false);
    expect(
      validateRawNetworkInspection(fixture().network, fixture().record).ok,
    ).toBe(true);
  });
  it.each([
    ['Containers', undefined],
    ['Containers', null],
    ['Containers', []],
    ['Endpoints', { unexpected: {} }],
    ['Services', { unexpected: {} }],
    ['Peers', []],
    ['unknownAttachmentRepresentation', {}],
    ['Containers', fixture().network.Containers],
    [
      'Containers',
      {
        ...fixture().network.Containers,
        ['c'.repeat(64)]: { EndpointID: 'f'.repeat(64), Name: 'other' },
      },
    ],
    ['Id', 'c'.repeat(64)],
    ['Labels', {}],
    ['Internal', true],
    ['Driver', 'host'],
    ['Scope', 'swarm'],
    ['Attachable', true],
    ['Ingress', true],
    ['ConfigOnly', true],
    ['EnableIPv6', true],
    ['Options', { unsafe: 'true' }],
    ['IPAM', {}],
    ['ConfigFrom', { Network: 'external' }],
  ] as [string, unknown][])(
    'rejects empty-network invalid %s',
    (path, value) => {
      const f = empty();
      mutate(f.network, path, value);
      expect(
        validateRawEmptyOwnedNetworkInspection(f.network, {
          networkId: f.record.networkId,
          sessionNonce: f.record.sessionNonce,
        }).ok,
      ).toBe(false);
    },
  );
});

describe('initial Created description and shared validated snapshot', () => {
  function stopped() {
    const f = fixture();
    f.container.HostConfig.PortBindings['5432/tcp'][0].HostPort = '';
    Object.assign(f.container.State, {
      Status: 'created',
      Running: false,
      Pid: 0,
      StartedAt: '0001-01-01T00:00:00Z',
      FinishedAt: '0001-01-01T00:00:00Z',
    });
    f.container.Mounts = [];
    Reflect.set(f.container.NetworkSettings, 'Ports', {});
    return { ...f, pending: { ...f.record, port: null } };
  }
  it('validates actual creation time and all stopped fields without authorizing provenance', () => {
    const f = stopped();
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending),
    ).toMatchObject({
      ok: true,
      connectionAuthorized: false,
      value: {
        createdAt: f.container.Created,
        actualBinding: null,
        boot: null,
      },
    });
  });
  it('accepts observed created-phase tmpfs and neutral Docker omissions without weakening isolation', () => {
    const f = stopped();
    Reflect.deleteProperty(f.container.HostConfig.Mounts[0], 'ReadOnly');
    Reflect.set(f.container.HostConfig, 'CgroupnsMode', 'private');
    Reflect.set(f.container.HostConfig, 'UTSMode', '');
    Reflect.set(f.container.HostConfig, 'UsernsMode', '');
    f.container.Mounts = fixture().container.Mounts;
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending),
    ).toMatchObject({
      ok: true,
      connectionAuthorized: false,
    });
    f.container.Mounts = [];
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(false);
    f.container.Mounts = fixture().container.Mounts;
    Reflect.set(f.container.HostConfig, 'CgroupnsMode', 'host');
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(false);
  });
  it('accepts an unassigned Docker NetworkID only for the owned created-phase network', () => {
    const f = stopped();
    Reflect.set(f.container.NetworkSettings, 'Networks', {
      [`agent_${f.record.sessionNonce.slice(0, 32)}`]: { NetworkID: '' },
    });
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending),
    ).toMatchObject({
      ok: true,
      connectionAuthorized: false,
    });
    expect(
      validateRawLifecycleContainerInspection(f.container, {
        ...f.expected,
        phase: 'STOPPED_BEFORE_START',
        record: f.pending,
      }).ok,
    ).toBe(true);
    expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
      false,
    );
  });
  it('rejects an unassigned NetworkID with wrong ownership or network mode', () => {
    const f = stopped();
    Reflect.set(f.container.NetworkSettings, 'Networks', {
      [`agent_${f.record.sessionNonce.slice(0, 32)}`]: { NetworkID: '' },
    });
    f.container.HostConfig.NetworkMode = 'f'.repeat(64);
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(false);
    f.container.HostConfig.NetworkMode = f.record.networkId;
    Reflect.set(f.container.NetworkSettings, 'Networks', {
      other: { NetworkID: '' },
    });
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(false);
  });
  it('accepts only the additional observed masked path and neutral namespace defaults', () => {
    const f = stopped();
    const masked = [
      '/proc/asound',
      '/proc/acpi',
      '/proc/kcore',
      '/proc/keys',
      '/proc/latency_stats',
      '/proc/timer_list',
      '/proc/timer_stats',
      '/proc/sched_debug',
      '/proc/scsi',
      '/sys/firmware',
      '/sys/devices/virtual/powercap',
      '/proc/interrupts',
    ];
    Reflect.set(f.container.HostConfig, 'MaskedPaths', masked);
    Reflect.set(f.container.HostConfig, 'UTSMode', '');
    Reflect.set(f.container.HostConfig, 'UsernsMode', '');
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(true);
    Reflect.set(f.container.HostConfig, 'MaskedPaths', masked.slice(1));
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(false);
    Reflect.set(f.container.HostConfig, 'MaskedPaths', [...masked, '/extra']);
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(false);
    Reflect.set(f.container.HostConfig, 'MaskedPaths', masked);
    Reflect.set(f.container.HostConfig, 'UsernsMode', 'host');
    expect(
      validateRawCreatedContainerInspection(f.container, f.pending).ok,
    ).toBe(false);
  });
  it('does not accept an unassigned NetworkID after the container starts', () => {
    const f = fixture();
    Reflect.set(f.container.NetworkSettings, 'Networks', {
      [`agent_${f.record.sessionNonce.slice(0, 32)}`]: { NetworkID: '' },
    });
    expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
      false,
    );
  });
  it.each([undefined, null, 0, '', 'not-a-date', '2026-99-99T00:00:00Z'])(
    'rejects missing/invalid Created %s',
    (value) => {
      const f = stopped();
      mutate(f.container, 'Created', value);
      expect(
        validateRawCreatedContainerInspection(f.container, f.pending).ok,
      ).toBe(false);
    },
  );
  it.each([
    ['Id', 'c'.repeat(64)],
    ['Image', 'sha256:' + 'c'.repeat(64)],
    ['Config.Labels', {}],
    ['Config.Env', []],
    ['HostConfig.Privileged', true],
    ['HostConfig.Mounts', []],
    ['HostConfig.Binds', ['/tmp:/tmp']],
    ['HostConfig.NetworkMode', 'host'],
    ['NetworkSettings.Networks', {}],
    ['Mounts', [...fixture().container.Mounts, ...fixture().container.Mounts]],
    ['State.Pid', 1],
    ['State.Running', true],
    ['HostConfig.PortBindings.5432/tcp.0.HostIp', '0.0.0.0'],
  ] as [string, unknown][])(
    'rejects initial observation unsafe %s',
    (path, value) => {
      const f = stopped();
      mutate(f.container, path, value);
      expect(
        validateRawCreatedContainerInspection(f.container, f.pending).ok,
      ).toBe(false);
    },
  );
  it.each([
    {},
    null,
    { verified: true },
    { ...stopped().pending, createdAt: '2026-10-11T00:00:00Z' },
    { ...stopped().pending, rawInspection: {} },
  ])('rejects malformed or extended pending descriptions', (record) => {
    expect(
      validateRawCreatedContainerInspection(stopped().container, record).ok,
    ).toBe(false);
  });
  it('builds a full sanitized running snapshot compatible with the existing pure guard', () => {
    const f = fixture();
    f.container.HostConfig.PortBindings['5432/tcp'][0].HostPort = '';
    const result = validateRawLifecycleContainerInspection(f.container, {
      ...f.expected,
      phase: 'RUNNING',
      record: { ...f.record, port: null },
    });
    const network = validateRawNetworkInspection(f.network, f.record);
    if (!result.ok || !('snapshot' in result.value) || !network.ok)
      throw new Error('Rejected fixture');
    const snapshot = result.value.snapshot;
    expect(snapshot).toBeDefined();
    expect(
      checkTargetConsistency({
        creationRecord: f.record,
        inspection: { ...snapshot, network: network.value, marker: f.marker },
        request: {
          host: f.record.host,
          port: f.record.port,
          database: f.record.database,
          user: f.record.user,
          options: TARGET_DATA_SOURCE_FLAGS,
          environmentOverrides: {},
        },
      }),
    ).toEqual({
      status: 'CONSISTENT_NOT_VERIFIED',
      connectionAuthorized: false,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('synthetic-only-not-a-secret');
    expect(serialized).not.toContain('POSTGRES_PASSWORD=');
    expect(serialized).not.toContain('Config');
    expect(snapshot?.portBindings[0].hostPort).toBe(54321);
  });
  it('shares normalization with legacy running without changing requested port semantics', () => {
    const f = fixture();
    const legacy = validateRawContainerInspection(f.container, f.expected);
    f.container.HostConfig.PortBindings['5432/tcp'][0].HostPort = '';
    const lifecycle = validateRawLifecycleContainerInspection(f.container, {
      ...f.expected,
      phase: 'RUNNING',
    });
    if (!legacy.ok || !lifecycle.ok || !('snapshot' in lifecycle.value))
      throw new Error('Rejected fixture');
    expect(lifecycle.value.snapshot).toEqual(legacy.value.snapshot);
    expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
      false,
    );
  });
  it('never exposes a running snapshot for a stopped observation', () => {
    const f = stopped();
    const result = validateRawCreatedContainerInspection(
      f.container,
      f.pending,
    );
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && 'snapshot' in result.value).toBe(false);
  });
});

describe('Image Inspect optional OCI metadata compatibility', () => {
  it('accepts only an empty Image field in expanded image metadata', () => {
    const f = fixture();
    Reflect.set(f.image.Config, 'Image', '');
    expect(validateRawImageInspection(f.image).ok).toBe(true);
    Reflect.set(f.image.Config, 'Image', 'postgres:latest');
    expect(validateRawImageInspection(f.image).ok).toBe(false);
    Reflect.set(f.image.Config, 'Image', null);
    expect(validateRawImageInspection(f.image).ok).toBe(false);
  });
  it.each(['User', 'WorkingDir', 'Labels'])(
    'accepts omitted %s without mutating the observation',
    (field) => {
      const f = fixture();
      Reflect.deleteProperty(f.image.Config, field);
      expect(validateRawImageInspection(f.image).ok).toBe(true);
      expect(Object.hasOwn(f.image.Config, field)).toBe(false);
      expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
        true,
      );
      Reflect.deleteProperty(f.container.Config, field);
      expect(validateRawContainerInspection(f.container, f.expected).ok).toBe(
        false,
      );
    },
  );
  it('accepts all three omitted while retaining explicit empty/null values', () => {
    const f = fixture();
    expect(validateRawImageInspection(f.image).ok).toBe(true);
    Reflect.set(f.image.Config, 'Labels', {});
    expect(validateRawImageInspection(f.image).ok).toBe(true);
    for (const field of ['User', 'WorkingDir', 'Labels'])
      Reflect.deleteProperty(f.image.Config, field);
    expect(validateRawImageInspection(f.image).ok).toBe(true);
    for (const field of ['User', 'WorkingDir', 'Labels'])
      expect(Object.hasOwn(f.image.Config, field)).toBe(false);
  });
  it.each([
    ['User', 'root'],
    ['User', null],
    ['User', 0],
    ['User', {}],
    ['WorkingDir', '/tmp'],
    ['WorkingDir', null],
    ['WorkingDir', false],
    ['WorkingDir', []],
    ['Labels', { owner: 'other' }],
    ['Labels', ''],
    ['Labels', []],
    ['Labels', false],
  ])('rejects invalid %s metadata: %j', (field, value) => {
    const f = fixture();
    Reflect.set(f.image.Config, String(field), value);
    expect(validateRawImageInspection(f.image).ok).toBe(false);
  });
  it.each([
    'Env',
    'Entrypoint',
    'Cmd',
    'Volumes',
    'ExposedPorts',
    'StopSignal',
  ])('still requires %s', (field) => {
    const f = fixture();
    Reflect.deleteProperty(f.image.Config, field);
    expect(validateRawImageInspection(f.image).ok).toBe(false);
  });
  it('still rejects unknown Config fields', () => {
    const f = fixture();
    Reflect.set(f.image.Config, 'Unknown', 'synthetic');
    expect(validateRawImageInspection(f.image).ok).toBe(false);
  });
});
