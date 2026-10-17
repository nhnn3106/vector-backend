import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { z } from 'zod';
import { PROVISIONAL_POSTGRES_PROFILE as profile } from './postgres-image-profile';
import {
  OwnershipLabelsSchema,
  TargetCreationRecordSchema,
  TargetInspectionSchema,
} from './target-contracts';

export type DockerErrorCode =
  | 'INVALID_REQUEST'
  | 'ENVIRONMENT_CONTAMINATION'
  | 'UNSUPPORTED_PLATFORM'
  | 'UNSUPPORTED_ENGINE'
  | 'UNSUPPORTED_API'
  | 'TRANSPORT_ERROR'
  | 'HTTP_STATUS'
  | 'TIMEOUT'
  | 'BODY_TOO_LARGE'
  | 'BODY_TRUNCATED'
  | 'MALFORMED_JSON'
  | 'RESPONSE_INVALID'
  | 'IMAGE_MISMATCH'
  | 'CONTAINER_MISMATCH'
  | 'NETWORK_MISMATCH'
  | 'POLICY_MISMATCH'
  | 'MARKER_INVALID';
export type DockerResult<T> =
  | Readonly<{ ok: true; value: T; connectionAuthorized: false }>
  | Readonly<{ ok: false; code: DockerErrorCode; connectionAuthorized: false }>;
export const dockerFailure = (code: DockerErrorCode): DockerResult<never> =>
  Object.freeze({ ok: false, code, connectionAuthorized: false });
const success = <T>(value: T): DockerResult<T> =>
  Object.freeze({ ok: true, value, connectionAuthorized: false });
class Invalid extends Error {
  constructor(readonly code: DockerErrorCode) {
    super(code);
  }
}
const requireMatch = (condition: boolean, code: DockerErrorCode) => {
  if (!condition) throw new Invalid(code);
};
function validate<T>(work: () => T, code: DockerErrorCode): DockerResult<T> {
  try {
    return success(work());
  } catch (error) {
    return dockerFailure(error instanceof Invalid ? error.code : code);
  }
}
export const FullDockerIdSchema = z
  .string()
  .length(64)
  .regex(/^[a-f0-9]{64}$/);
const digest = z
  .string()
  .length(71)
  .regex(/^sha256:[a-f0-9]{64}$/);
const emptyObject = z.strictObject({});
const emptyArray = z.tuple([]);
const nilArray = z.union([z.null(), emptyArray]);
const date = z.iso.datetime();
const ipv4 = z
  .string()
  .max(15)
  .refine((value) => {
    const parts = value.split('.');
    return (
      parts.length === 4 &&
      parts.every(
        (part) => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255,
      )
    );
  });
const subnet = z
  .string()
  .max(18)
  .refine((value) => {
    const parts = value.split('/');
    return (
      parts.length === 2 &&
      ipv4.safeParse(parts[0]).success &&
      /^(0|[1-9][0-9]?)$/.test(parts[1]) &&
      Number(parts[1]) <= 32
    );
  });
const daemonId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$(?![\s\S])/);

// No boot-instance inference: an Engine ID identifies a daemon, not its boot.
export function validateEngineVersion(
  raw: unknown,
): DockerResult<{ version: string; apiVersion: '1.48' }> {
  return validate(() => {
    const value = z
      .looseObject({
        Version: z
          .string()
          .max(32)
          .regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$(?![\s\S])/),
        ApiVersion: z
          .string()
          .max(8)
          .regex(/^1\.\d{1,3}$(?![\s\S])/),
        MinAPIVersion: z
          .string()
          .max(8)
          .regex(/^1\.\d{1,3}$(?![\s\S])/),
        Os: z.literal('linux'),
        Arch: z.literal('amd64'),
      })
      .parse(raw);
    requireMatch(
      Number(value.Version.split('.')[0]) >= 28,
      'UNSUPPORTED_ENGINE',
    );
    requireMatch(
      Number(value.ApiVersion.split('.')[1]) >= 48 &&
        Number(value.MinAPIVersion.split('.')[1]) <= 48,
      'UNSUPPORTED_API',
    );
    return { version: value.Version, apiVersion: '1.48' as const };
  }, 'RESPONSE_INVALID');
}
export function validateEngineInfo(
  raw: unknown,
  expectedId: unknown,
): DockerResult<{ daemonId: string; daemonBootInstance: 'UNVERIFIED' }> {
  return validate(() => {
    const expected = daemonId.parse(expectedId);
    const info = z
      .looseObject({
        ID: daemonId,
        OSType: z.literal('linux'),
        Architecture: z.literal('x86_64'),
        ServerVersion: z
          .string()
          .regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$(?![\s\S])/),
        Swarm: z.looseObject({ LocalNodeState: z.literal('inactive') }),
      })
      .parse(raw);
    requireMatch(info.ID === expected, 'CONTAINER_MISMATCH');
    requireMatch(
      Number(info.ServerVersion.split('.')[0]) >= 28,
      'UNSUPPORTED_ENGINE',
    );
    return { daemonId: info.ID, daemonBootInstance: 'UNVERIFIED' as const };
  }, 'RESPONSE_INVALID');
}

/** Pure description only. Only the fixed adapter may capture/pin provenance. */
export function describeInitialEngineInfo(raw: unknown) {
  const identity = z.looseObject({ ID: daemonId }).safeParse(raw);
  return identity.success
    ? validateEngineInfo(raw, identity.data.ID)
    : dockerFailure('RESPONSE_INVALID');
}

// Values from the reviewed PG17.11 bookworm config, never a live/tag lookup.
const imageEnvironment = Object.freeze({
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/17/bin',
  GOSU_VERSION: '1.19',
  LANG: 'en_US.utf8',
  PG_MAJOR: '17',
  PG_VERSION: '17.11-1.pgdg12+2',
  PGDATA: '/var/lib/postgresql/data',
});
function readEnvironment(raw: string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (const entry of raw) {
    const separator = entry.indexOf('=');
    requireMatch(separator > 0, 'POLICY_MISMATCH');
    const name = entry.slice(0, separator);
    requireMatch(!values.has(name), 'POLICY_MISMATCH');
    values.set(name, entry.slice(separator + 1));
  }
  return values;
}
const environmentSchema = z.array(z.string().max(4096)).min(6).max(10);
const imageConfigShape = {
  User: z.literal(''),
  Env: environmentSchema,
  Entrypoint: z.tuple([z.literal('docker-entrypoint.sh')]),
  Cmd: z.tuple([z.literal('postgres')]),
  WorkingDir: z.literal(''),
  Volumes: z.strictObject({ '/var/lib/postgresql/data': emptyObject }),
  ExposedPorts: z.strictObject({ '5432/tcp': emptyObject }),
  StopSignal: z.literal('SIGINT'),
  Labels: z.union([z.null(), emptyObject]),
  Image: z.literal('').optional(),
  Hostname: z.literal('').optional(),
  Domainname: z.literal('').optional(),
  AttachStdin: z.literal(false).optional(),
  AttachStdout: z.literal(false).optional(),
  AttachStderr: z.literal(false).optional(),
  Tty: z.literal(false).optional(),
  OpenStdin: z.literal(false).optional(),
  StdinOnce: z.literal(false).optional(),
  ArgsEscaped: z.literal(false).optional(),
  OnBuild: nilArray.optional(),
  Shell: z.tuple([z.literal('/bin/sh'), z.literal('-c')]).optional(),
};
export function validateRawImageInspection(
  raw: unknown,
): DockerResult<{ imageId: string; artifact: string }> {
  return validate(() => {
    const image = z
      .looseObject({
        Id: digest,
        RepoDigests: z
          .array(
            z.enum([
              profile.image.pullReference,
              `postgres@${profile.image.platformManifestDigest}`,
            ]),
          )
          .length(1),
        Os: z.literal('linux'),
        Architecture: z.literal('amd64'),
        Config: z.strictObject({
          ...imageConfigShape,
          // OCI image metadata omission is not proof of container execution defaults.
          User: imageConfigShape.User.optional(),
          WorkingDir: imageConfigShape.WorkingDir.optional(),
          Labels: imageConfigShape.Labels.optional(),
        }),
      })
      .parse(raw);
    // Engine 29 containerd identity is the platform manifest, not OCI config.
    // The pinned config digest remains reviewed provenance; Inspect does not read it.
    requireMatch(
      image.Id === profile.image.platformManifestDigest,
      'IMAGE_MISMATCH',
    );
    const env = readEnvironment(image.Config.Env);
    requireMatch(
      env.size === Object.keys(imageEnvironment).length &&
        Object.entries(imageEnvironment).every(
          ([key, value]) => env.get(key) === value,
        ),
      'IMAGE_MISMATCH',
    );
    return { imageId: image.Id, artifact: profile.image.pullReference };
  }, 'IMAGE_MISMATCH');
}

// Engine 28/API1.48 core safety fields are required; known omitempty neutral
// defaults below are optional but are validated if present. Never fill in fields.
const binding = z.strictObject({
  HostIp: z.literal('127.0.0.1'),
  HostPort: z
    .string()
    .max(5)
    .regex(/^[1-9][0-9]{3,4}$/)
    .refine((v) => Number(v) >= 1024 && Number(v) <= 65535),
});
const bindings = z.strictObject({ '5432/tcp': z.tuple([binding]) });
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
];
const readOnly = [
  '/proc/bus',
  '/proc/fs',
  '/proc/irq',
  '/proc/sys',
  '/proc/sysrq-trigger',
];
const exactPaths = (paths: string[]) =>
  z
    .array(z.string())
    .refine(
      (values) =>
        values.length === paths.length &&
        new Set(values).size === values.length &&
        paths.every((path) => values.includes(path)),
    );
const zero = z.literal(0).optional();
const emptyString = z.literal('').optional();
const neutralArray = nilArray.optional();
const hostConfigSchema = z.strictObject({
  Binds: nilArray,
  Mounts: z.tuple([
    z.strictObject({
      Type: z.literal('tmpfs'),
      Target: z.literal('/var/lib/postgresql/data'),
      Source: z.literal('').optional(),
      ReadOnly: z.literal(false).optional(),
      TmpfsOptions: z.strictObject({
        SizeBytes: z.literal(536870912),
        Mode: z.literal(0).optional(),
      }),
    }),
  ]),
  Tmpfs: emptyObject.optional(),
  VolumesFrom: nilArray,
  Privileged: z.literal(false),
  CapAdd: nilArray,
  CapDrop: neutralArray,
  Devices: emptyArray,
  DeviceRequests: neutralArray,
  PidMode: z.literal(''),
  IpcMode: z.literal('private'),
  NetworkMode: FullDockerIdSchema,
  RestartPolicy: z.strictObject({
    Name: z.literal('no'),
    MaximumRetryCount: z.literal(0),
  }),
  ExtraHosts: nilArray,
  PortBindings: bindings,
  PublishAllPorts: z.literal(false),
  ReadonlyRootfs: z.literal(false),
  AutoRemove: z.literal(false),
  Memory: z.literal(2147483648),
  NanoCpus: z.literal(1000000000),
  PidsLimit: z.literal(128),
  SecurityOpt: neutralArray,
  Runtime: z.literal('runc').optional(),
  CgroupnsMode: z.literal('private').optional(),
  UTSMode: z.literal('').optional(),
  UsernsMode: z.literal('').optional(),
  MaskedPaths: z
    .union([exactPaths(masked), exactPaths([...masked, '/proc/interrupts'])])
    .optional(),
  ReadonlyPaths: exactPaths(readOnly).optional(),
  LogConfig: z
    .strictObject({
      Type: z.enum(['json-file', 'local', 'none']),
      Config: emptyObject,
    })
    .optional(),
  ContainerIDFile: emptyString,
  CgroupParent: emptyString,
  Cgroup: emptyString,
  Dns: neutralArray,
  DnsOptions: neutralArray,
  DnsSearch: neutralArray,
  Links: neutralArray,
  GroupAdd: neutralArray,
  CpuShares: zero,
  CpuPeriod: zero,
  CpuQuota: zero,
  CpuRealtimePeriod: zero,
  CpuRealtimeRuntime: zero,
  CpusetCpus: emptyString,
  CpusetMems: emptyString,
  BlkioWeight: zero,
  BlkioWeightDevice: neutralArray,
  BlkioDeviceReadBps: neutralArray,
  BlkioDeviceWriteBps: neutralArray,
  BlkioDeviceReadIOps: neutralArray,
  BlkioDeviceWriteIOps: neutralArray,
  DeviceCgroupRules: neutralArray,
  MemoryReservation: zero,
  MemorySwap: z.union([z.literal(0), z.literal(4294967296)]).optional(),
  MemorySwappiness: z.null().optional(),
  OomKillDisable: z.literal(false).optional(),
  OomScoreAdj: zero,
  Ulimits: neutralArray,
  ShmSize: z.literal(67108864).optional(),
  Isolation: z.literal('').optional(),
  Init: z.union([z.null(), z.literal(false)]).optional(),
  Annotations: emptyObject.optional(),
  StorageOpt: emptyObject.optional(),
  Sysctls: emptyObject.optional(),
  VolumeDriver: emptyString,
  ConsoleSize: z.tuple([z.literal(0), z.literal(0)]).optional(),
  CpuCount: zero,
  CpuPercent: zero,
  IOMaximumIOps: zero,
  IOMaximumBandwidth: zero,
});
const bootSchema = z.strictObject({
  startedAt: date,
  pid: z.int().min(1).max(2147483647),
  restartCount: z.literal(0),
});
const expectedSchema = z.strictObject({
  record: TargetCreationRecordSchema,
  createdAt: date,
  boot: bootSchema.optional(),
});
export type ContainerExpectation = z.infer<typeof expectedSchema>;
type Inspection = z.infer<typeof TargetInspectionSchema>;
export type ContainerObservation = {
  boot: z.infer<typeof bootSchema>;
  snapshot: Pick<
    Inspection,
    | 'containerId'
    | 'imageId'
    | 'labels'
    | 'running'
    | 'database'
    | 'user'
    | 'environment'
    | 'portBindings'
    | 'mounts'
    | 'binds'
    | 'volumesFrom'
    | 'secrets'
    | 'privileged'
    | 'capabilitiesAdded'
    | 'devices'
    | 'extraHosts'
    | 'pidMode'
    | 'ipcMode'
    | 'networkMode'
  >;
};
export function validateContainerExpectation(
  input: unknown,
): DockerResult<ContainerExpectation> {
  return validate(() => expectedSchema.parse(input), 'INVALID_REQUEST');
}
const effectiveMounts = z.tuple([
  z.strictObject({
    Type: z.literal('tmpfs'),
    Source: z.literal(''),
    Destination: z.literal('/var/lib/postgresql/data'),
    Mode: z.literal(''),
    RW: z.literal(true),
    Propagation: z.literal(''),
  }),
]);

const ZERO_TIME = '0001-01-01T00:00:00Z';
const pendingBindings = z.strictObject({
  '5432/tcp': z.tuple([
    z.strictObject({ HostIp: z.literal('127.0.0.1'), HostPort: z.literal('') }),
  ]),
});
const inactivePorts = z.union([
  emptyObject,
  z.strictObject({ '5432/tcp': z.null() }),
]);
type ContainerPhase = 'STOPPED_BEFORE_START' | 'RUNNING' | 'STOPPED_AFTER_STOP';
const pendingRecord = TargetCreationRecordSchema.extend({ port: z.null() });

/** Pure structural validation, never proof of a successful create or its owner. */
export function validatePendingCreationDescription(input: unknown) {
  return validate(() => pendingRecord.parse(input), 'INVALID_REQUEST');
}
/** Pure initial observation: the adapter separately requires private create provenance. */
export function validateRawCreatedContainerInspection(
  raw: unknown,
  recordInput: unknown,
) {
  return validate(() => {
    const record = pendingRecord.parse(recordInput);
    const observedTime = z.looseObject({ Created: date }).parse(raw).Created;
    const { container } = inspectCommon(
      raw,
      record,
      observedTime,
      'STOPPED_BEFORE_START',
    );
    return {
      phase: 'STOPPED_BEFORE_START' as const,
      containerId: container.Id,
      createdAt: container.Created,
      actualBinding: null,
      boot: null,
    };
  }, 'POLICY_MISMATCH');
}

const lifecycleExpectation = z.discriminatedUnion('phase', [
  z.strictObject({
    phase: z.literal('STOPPED_BEFORE_START'),
    record: pendingRecord,
    createdAt: date,
  }),
  z.strictObject({
    phase: z.literal('RUNNING'),
    record: TargetCreationRecordSchema.extend({
      port: TargetCreationRecordSchema.shape.port.nullable(),
    }),
    createdAt: date,
    boot: bootSchema.optional(),
  }),
  z.strictObject({
    phase: z.literal('STOPPED_AFTER_STOP'),
    record: TargetCreationRecordSchema,
    createdAt: date,
    boot: bootSchema,
  }),
]);
export function validateLifecycleExpectation(input: unknown) {
  return validate(() => lifecycleExpectation.parse(input), 'INVALID_REQUEST');
}
function rawContainerSchema(
  phase: ContainerPhase,
  discover: boolean,
  cleanup = false,
) {
  return z.looseObject({
    Id: FullDockerIdSchema,
    Image: digest,
    Created: date,
    RestartCount: z.literal(0),
    Path: z.literal('docker-entrypoint.sh'),
    Args: z.tuple([z.literal('postgres')]),
    State: z.strictObject({
      Status:
        phase === 'STOPPED_BEFORE_START'
          ? z.literal('created')
          : phase === 'STOPPED_AFTER_STOP'
            ? z.literal('exited')
            : z.literal('running'),
      Running: z.literal(phase === 'RUNNING'),
      Paused: z.literal(false),
      Restarting: z.literal(false),
      OOMKilled: z.literal(false),
      Dead: z.literal(false),
      Pid: phase === 'RUNNING' ? z.int().min(1).max(2147483647) : z.literal(0),
      // Process exit is assessed separately from the owned container identity.
      ExitCode:
        phase === 'STOPPED_AFTER_STOP' && cleanup
          ? z.int().min(0).max(255)
          : z.literal(0),
      Error: z.literal(''),
      StartedAt: phase === 'STOPPED_BEFORE_START' ? z.literal(ZERO_TIME) : date,
      FinishedAt:
        phase === 'STOPPED_AFTER_STOP'
          ? date
          : phase === 'STOPPED_BEFORE_START'
            ? z.literal(ZERO_TIME)
            : z.literal(ZERO_TIME).optional(),
    }),
    Config: z.strictObject({
      ...imageConfigShape,
      Labels: OwnershipLabelsSchema,
      Image: z.literal(profile.image.pullReference),
      Hostname: z
        .string()
        .max(64)
        .regex(/^[a-f0-9]{12}$/),
      AttachStdout: z.literal(true),
      AttachStderr: z.literal(true),
    }),
    HostConfig:
      phase === 'RUNNING' && !discover
        ? hostConfigSchema
        : hostConfigSchema.extend({ PortBindings: pendingBindings }),
    Mounts:
      phase === 'STOPPED_BEFORE_START'
        ? z.union([emptyArray, effectiveMounts])
        : effectiveMounts,
    NetworkSettings: z.looseObject({
      Ports: phase === 'RUNNING' ? bindings : inactivePorts,
      IPv6Gateway: z.literal('').optional(),
      GlobalIPv6Address: z.literal('').optional(),
      GlobalIPv6PrefixLen: z.literal(0).optional(),
      Networks: z.record(
        z.string().min(1).max(128),
        z.looseObject({
          NetworkID:
            phase === 'STOPPED_BEFORE_START'
              ? z.union([FullDockerIdSchema, z.literal('')])
              : FullDockerIdSchema,
          IPv6Gateway: z.literal('').optional(),
          GlobalIPv6Address: z.literal('').optional(),
          GlobalIPv6PrefixLen: z.literal(0).optional(),
          IPAMConfig: z.null().optional(),
          DriverOpts: z.union([z.null(), emptyObject]).optional(),
        }),
      ),
    }),
    AppArmorProfile: z.enum(['', 'docker-default']).optional(),
    ProcessLabel: z.literal('').optional(),
    MountLabel: z.literal('').optional(),
    ExecIDs: nilArray.optional(),
  });
}
function inspectCommon(
  raw: unknown,
  expected: Omit<z.infer<typeof pendingRecord>, 'markerToken' | 'port'> & {
    port: number | null;
  },
  createdAt: string,
  phase: ContainerPhase,
  discover = false,
  cleanup = false,
) {
  const container = rawContainerSchema(phase, discover, cleanup).parse(raw);
  requireMatch(
    container.HostConfig.Mounts[0].ReadOnly === false ||
      container.Mounts.length === 1,
    'POLICY_MISMATCH',
  );
  requireMatch(
    container.Id === expected.containerId &&
      container.Image === expected.imageId &&
      container.Image === profile.image.platformManifestDigest &&
      container.Created === createdAt,
    'CONTAINER_MISMATCH',
  );
  requireMatch(
    container.Config.Labels['vector.agent.session'] === expected.sessionNonce &&
      container.Config.Hostname === expected.containerId.slice(0, 12),
    'CONTAINER_MISMATCH',
  );
  const networks = Object.entries(container.NetworkSettings.Networks);
  const [networkName, network] = networks[0] ?? [];
  requireMatch(
    networks.length === 1 &&
      container.HostConfig.NetworkMode === expected.networkId &&
      (network?.NetworkID === expected.networkId ||
        (phase === 'STOPPED_BEFORE_START' &&
          network?.NetworkID === '' &&
          networkName === `agent_${expected.sessionNonce.slice(0, 32)}`)),
    'NETWORK_MISMATCH',
  );
  if (phase === 'RUNNING') {
    const actual = bindings.parse(container.NetworkSettings.Ports)[
      '5432/tcp'
    ][0].HostPort;
    requireMatch(
      (discover && expected.port === null) || actual === String(expected.port),
      'POLICY_MISMATCH',
    );
    requireMatch(
      container.HostConfig.PortBindings['5432/tcp'][0].HostPort ===
        (discover ? '' : String(expected.port)),
      'POLICY_MISMATCH',
    );
  }
  const values = readEnvironment(container.Config.Env);
  requireMatch(
    values.get('POSTGRES_DB') === expected.database &&
      values.get('POSTGRES_USER') === expected.user &&
      values.get('PGDATA') === expected.dataDirectory,
    'POLICY_MISMATCH',
  );
  requireMatch(
    Object.entries(imageEnvironment).every(
      ([key, value]) => values.get(key) === value,
    ),
    'IMAGE_MISMATCH',
  );
  const env = [...values].map(([name, value]) => ({
    name,
    valueDigest: createHash('sha256').update(value, 'utf8').digest('hex'),
  }));
  requireMatch(
    env.length === expected.environment.length &&
      expected.environment.every((entry) =>
        env.some(
          (observed) =>
            observed.name === entry.name &&
            observed.valueDigest === entry.valueDigest,
        ),
      ),
    'POLICY_MISMATCH',
  );
  return { container, env, values };
}

// Module-private: only inspectCommon can supply this parsed observation.
function buildRunningSnapshot({
  container,
  env,
  values,
}: ReturnType<typeof inspectCommon>) {
  // Use observed fields. Empty flags below come from validated core raw values;
  // no missing observation is replaced with a purported verified safe default.
  return TargetInspectionSchema.omit({
    network: true,
    marker: true,
  }).parse({
    containerId: container.Id,
    imageId: container.Image,
    labels: container.Config.Labels,
    running: z.literal(true).parse(container.State.Running),
    database: values.get('POSTGRES_DB'),
    user: values.get('POSTGRES_USER'),
    environment: env,
    portBindings: [
      {
        containerPort: 5432,
        protocol: 'tcp',
        hostIp: bindings.parse(container.NetworkSettings.Ports)['5432/tcp'][0]
          .HostIp,
        hostPort: Number(
          bindings.parse(container.NetworkSettings.Ports)['5432/tcp'][0]
            .HostPort,
        ),
      },
    ],
    mounts: [
      {
        type: effectiveMounts.parse(container.Mounts)[0].Type,
        destination: effectiveMounts.parse(container.Mounts)[0].Destination,
        sizeBytes: container.HostConfig.Mounts[0].TmpfsOptions.SizeBytes,
      },
    ],
    binds: container.HostConfig.Binds ?? [],
    volumesFrom: container.HostConfig.VolumesFrom ?? [],
    secrets: [],
    privileged: container.HostConfig.Privileged,
    capabilitiesAdded: container.HostConfig.CapAdd ?? [],
    devices: container.HostConfig.Devices,
    extraHosts: container.HostConfig.ExtraHosts ?? [],
    pidMode: container.HostConfig.PidMode,
    ipcMode: container.HostConfig.IpcMode,
    networkMode: container.HostConfig.NetworkMode,
  });
}

export function validateRawContainerInspection(
  raw: unknown,
  expectedInput: unknown,
): DockerResult<ContainerObservation> {
  return validate(() => {
    const {
      record: expected,
      createdAt,
      boot: baseline,
    } = expectedSchema.parse(expectedInput);
    const { container, env, values } = inspectCommon(
      raw,
      expected,
      createdAt,
      'RUNNING',
    );
    const boot = {
      startedAt: container.State.StartedAt,
      pid: container.State.Pid,
      restartCount: container.RestartCount,
    };
    requireMatch(
      Date.parse(boot.startedAt) >= Date.parse(createdAt),
      'CONTAINER_MISMATCH',
    );
    if (baseline)
      requireMatch(
        boot.startedAt === baseline.startedAt &&
          boot.pid === baseline.pid &&
          boot.restartCount === baseline.restartCount,
        'CONTAINER_MISMATCH',
      );
    const snapshot = buildRunningSnapshot({ container, env, values });
    return { snapshot, boot };
  }, 'POLICY_MISMATCH');
}
const rawNetworkSchema = z.looseObject({
  Id: FullDockerIdSchema,
  Driver: z.literal('bridge'),
  Scope: z.literal('local'),
  Internal: z.literal(false),
  Labels: OwnershipLabelsSchema,
  Attachable: z.literal(false),
  Ingress: z.literal(false),
  ConfigOnly: z.literal(false),
  EnableIPv6: z.literal(false),
  EnableIPv4: z.literal(true).optional(),
  Options: z.union([
    z.null(),
    emptyObject,
    z.strictObject({ 'com.docker.network.enable_ipv4': z.literal('true') }),
  ]),
  Containers: z.record(
    FullDockerIdSchema,
    z.looseObject({
      EndpointID: FullDockerIdSchema,
      Name: z.string().min(1).max(128),
    }),
  ),
  ConfigFrom: z.strictObject({ Network: z.literal('') }).optional(),
  IPAM: z.strictObject({
    Driver: z.literal('default'),
    Options: z.union([z.null(), emptyObject]),
    Config: z
      .array(
        z.strictObject({
          Subnet: subnet,
          Gateway: ipv4,
        }),
      )
      .length(1),
  }),
  Status: z
    .strictObject({
      IPAM: z.strictObject({
        Subnets: z.record(
          subnet,
          z.strictObject({
            IPsInUse: z.int().nonnegative(),
            DynamicIPsAvailable: z.int().nonnegative(),
          }),
        ),
      }),
    })
    .optional(),
});

function networkStatusMatchesIpam(network: z.infer<typeof rawNetworkSchema>) {
  if (!network.Status) return true;
  const subnets = Object.keys(network.Status.IPAM.Subnets);
  return subnets.length === 1 && subnets[0] === network.IPAM.Config[0].Subnet;
}

export function validateRawNetworkInspection(
  raw: unknown,
  recordInput: unknown,
): DockerResult<Inspection['network']> {
  return validate(() => {
    const expected = TargetCreationRecordSchema.parse(recordInput);
    const network = rawNetworkSchema.parse(raw);
    const attachments = Object.keys(network.Containers);
    requireMatch(
      network.Id === expected.networkId &&
        network.Labels['vector.agent.session'] === expected.sessionNonce &&
        networkStatusMatchesIpam(network) &&
        attachments.length === 1 &&
        attachments[0] === expected.containerId,
      'NETWORK_MISMATCH',
    );
    return {
      id: network.Id,
      labels: network.Labels,
      driver: network.Driver,
      internal: network.Internal,
      attachedContainerIds: attachments,
    };
  }, 'NETWORK_MISMATCH');
}

/** Descriptive only: private lifecycle provenance belongs to the future harness. */
export function validateRawLifecycleContainerInspection(
  raw: unknown,
  input: unknown,
) {
  return validate(() => {
    const expected = lifecycleExpectation.parse(input);
    const validated = inspectCommon(
      raw,
      expected.record,
      expected.createdAt,
      expected.phase,
      expected.phase === 'RUNNING',
    );
    const { container } = validated;
    if (expected.phase === 'STOPPED_BEFORE_START')
      return {
        phase: expected.phase,
        containerId: container.Id,
        actualBinding: null,
        boot: null,
      };
    requireMatch(
      Date.parse(container.State.StartedAt) >= Date.parse(expected.createdAt),
      'CONTAINER_MISMATCH',
    );
    if (expected.phase === 'STOPPED_AFTER_STOP') {
      requireMatch(
        container.State.StartedAt === expected.boot.startedAt &&
          Date.parse(container.State.FinishedAt!) >=
            Date.parse(container.State.StartedAt),
        'CONTAINER_MISMATCH',
      );
      return {
        phase: expected.phase,
        containerId: container.Id,
        actualBinding: null,
        boot: null,
        priorRunningBoot: expected.boot,
        stoppedAt: container.State.FinishedAt,
      };
    }
    const ports = bindings.parse(container.NetworkSettings.Ports)[
      '5432/tcp'
    ][0];
    const boot = bootSchema.parse({
      startedAt: container.State.StartedAt,
      pid: container.State.Pid,
      restartCount: container.RestartCount,
    });
    if (expected.boot)
      requireMatch(
        boot.startedAt === expected.boot.startedAt &&
          boot.pid === expected.boot.pid &&
          boot.restartCount === expected.boot.restartCount,
        'CONTAINER_MISMATCH',
      );
    return {
      phase: expected.phase,
      containerId: container.Id,
      actualBinding: { hostIp: ports.HostIp, hostPort: Number(ports.HostPort) },
      boot,
      snapshot: buildRunningSnapshot(validated),
    };
  }, 'POLICY_MISMATCH');
}
const emptyNetworkExpectation = z.strictObject({
  networkId: FullDockerIdSchema,
  sessionNonce: OwnershipLabelsSchema.shape['vector.agent.session'],
});
export function validateEmptyNetworkExpectation(input: unknown) {
  return validate(
    () => emptyNetworkExpectation.parse(input),
    'INVALID_REQUEST',
  );
}
export function validateRawEmptyOwnedNetworkInspection(
  raw: unknown,
  input: unknown,
) {
  return validate(() => {
    const expected = emptyNetworkExpectation.parse(input);
    // Empty-network deletion evidence accepts only the reviewed representation.
    // Reject alternate endpoint/service fields rather than ignoring contradictions.
    const network = rawNetworkSchema
      .extend({
        Name: z.string().min(1).max(128).optional(),
        Created: date.optional(),
      })
      .strict()
      .parse(raw);
    requireMatch(
      network.Id === expected.networkId &&
        network.Labels['vector.agent.session'] === expected.sessionNonce &&
        networkStatusMatchesIpam(network) &&
        Object.keys(network.Containers).length === 0,
      'NETWORK_MISMATCH',
    );
    return {
      phase: 'EMPTY_OWNED_NETWORK' as const,
      networkId: network.Id,
      attachedContainerIds: [],
    };
  }, 'NETWORK_MISMATCH');
}

// Descriptions only. No parser below can mint cleanup or connection authority.
const cleanupIdentitySchema = TargetCreationRecordSchema.omit({
  markerToken: true,
  port: true,
}).extend({
  imageId: z.literal(profile.image.platformManifestDigest),
  profileId: z.literal(profile.profileId),
  daemonId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9:._-]+$/),
  createdAt: date,
});
const cleanupExpectationSchema = z.discriminatedUnion('phase', [
  z.strictObject({
    phase: z.literal('CREATED_NEVER_STARTED'),
    identity: cleanupIdentitySchema,
    actualPort: z.null(),
    boot: z.null(),
  }),
  z.strictObject({
    phase: z.literal('RUNNING_PINNED'),
    identity: cleanupIdentitySchema,
    actualPort: TargetCreationRecordSchema.shape.port,
    boot: bootSchema,
  }),
  z.strictObject({
    phase: z.literal('STOPPED_PINNED'),
    identity: cleanupIdentitySchema,
    actualPort: TargetCreationRecordSchema.shape.port,
    boot: bootSchema,
    stopAcknowledged: z.boolean().optional(),
  }),
]);
export type CleanupInspectionExpectation = z.infer<
  typeof cleanupExpectationSchema
>;
type CleanupDescriptionResult<T> = DockerResult<T> &
  Readonly<{
    migrationAuthorized: false;
  }>;
function cleanupDescription<T>(work: () => T): CleanupDescriptionResult<T> {
  return Object.freeze({
    ...validate(() => {
      const result = work();
      requireMatch(
        Buffer.byteLength(JSON.stringify(result), 'utf8') <= 16384,
        'BODY_TOO_LARGE',
      );
      return result;
    }, 'POLICY_MISMATCH'),
    migrationAuthorized: false as const,
  });
}

export function validateCleanupContainerInspection(
  raw: unknown,
  input: unknown,
) {
  return cleanupDescription(() => {
    const expected = cleanupExpectationSchema.parse(input);
    const phase: ContainerPhase =
      expected.phase === 'CREATED_NEVER_STARTED'
        ? 'STOPPED_BEFORE_START'
        : expected.phase === 'RUNNING_PINNED'
          ? 'RUNNING'
          : 'STOPPED_AFTER_STOP';
    // Digest inventory is sufficient; never invent a token/password/port.
    const { container, env } = inspectCommon(
      raw,
      { ...expected.identity, port: expected.actualPort },
      expected.identity.createdAt,
      phase,
      phase === 'RUNNING',
      true,
    );
    if (expected.boot) {
      requireMatch(
        container.State.StartedAt === expected.boot.startedAt &&
          Date.parse(container.State.StartedAt) >=
            Date.parse(expected.identity.createdAt) &&
          (phase !== 'RUNNING' || container.State.Pid === expected.boot.pid),
        'CONTAINER_MISMATCH',
      );
      if (phase === 'STOPPED_AFTER_STOP')
        requireMatch(
          Date.parse(container.State.FinishedAt!) >=
            Date.parse(container.State.StartedAt),
          'CONTAINER_MISMATCH',
        );
    }
    if (phase === 'STOPPED_AFTER_STOP')
      requireMatch(
        container.State.ExitCode === 0 ||
          (expected.phase === 'STOPPED_PINNED' &&
            expected.stopAcknowledged === true &&
            container.State.ExitCode === 137),
        'CONTAINER_MISMATCH',
      );
    return {
      phase: expected.phase,
      containerId: container.Id,
      createdAt: container.Created,
      startedAt: expected.boot ? container.State.StartedAt : null,
      finishedAt:
        phase === 'STOPPED_AFTER_STOP' ? container.State.FinishedAt! : null,
      // Stopped ports are not currently bound. The expected prior port stays in
      // private evidence and must not be presented as an actual binding.
      actualPort:
        phase === 'RUNNING'
          ? Number(
              bindings.parse(container.NetworkSettings.Ports)['5432/tcp'][0]
                .HostPort,
            )
          : null,
      currentPid: container.State.Pid,
      restartCount: container.RestartCount,
      observedEnvironment: env,
    };
  });
}

export function validateCleanupAttachedNetworkInspection(
  raw: unknown,
  input: unknown,
) {
  return cleanupDescription(() => {
    const expected = emptyNetworkExpectation
      .extend({
        containerId: FullDockerIdSchema,
      })
      .parse(input);
    const network = rawNetworkSchema
      .extend({
        Name: z.string().min(1).max(128).optional(),
        Created: date.optional(),
      })
      .strict()
      .parse(raw);
    const attachments = Object.keys(network.Containers);
    requireMatch(
      network.Id === expected.networkId &&
        network.Labels['vector.agent.session'] === expected.sessionNonce &&
        networkStatusMatchesIpam(network) &&
        attachments.length === 1 &&
        attachments[0] === expected.containerId,
      'NETWORK_MISMATCH',
    );
    return {
      phase: 'ATTACHED_OWNED_NETWORK' as const,
      networkId: network.Id,
      attachedContainerIds: attachments,
    };
  });
}

export function validateCleanupEmptyNetworkInspection(
  raw: unknown,
  input: unknown,
) {
  return cleanupDescription(() => {
    const result = validateRawEmptyOwnedNetworkInspection(raw, input);
    if (!result.ok) throw new Invalid(result.code);
    return result.value;
  });
}

export const TOKEN_DIGEST_REPRESENTATION = 'TOKEN_HEX_UTF8_SHA256_V1' as const;
export function validateCleanupMarkerArchive(raw: unknown, input: unknown) {
  return cleanupDescription(() => {
    const expected = z
      .strictObject({
        sessionNonce: FullDockerIdSchema,
        containerId: FullDockerIdSchema,
        database: TargetCreationRecordSchema.shape.database,
        user: TargetCreationRecordSchema.shape.user,
        tokenDigest: FullDockerIdSchema,
        representation: z.literal(TOKEN_DIGEST_REPRESENTATION),
      })
      .parse(input);
    const decoded = decodeOwnershipMarkerArchive(raw);
    if (!decoded.ok) throw new Invalid(decoded.code);
    const marker = decoded.value;
    requireMatch(
      marker.sessionNonce === expected.sessionNonce &&
        marker.containerId === expected.containerId &&
        marker.database === expected.database &&
        marker.user === expected.user &&
        createHash('sha256').update(marker.token, 'utf8').digest('hex') ===
          expected.tokenDigest,
      'MARKER_INVALID',
    );
    // Neither token nor archive survives this pure projection.
    return {
      containerId: marker.containerId,
      tokenDigest: expected.tokenDigest,
      representation: TOKEN_DIGEST_REPRESENTATION,
    };
  });
}

export const OWNERSHIP_MARKER_PATH = '/tmp/vector-agent-ownership.json';
const member = 'vector-agent-ownership.json';
const markerSchema = TargetInspectionSchema.shape.marker;
export type OwnershipMarkerDescription = z.infer<typeof markerSchema>;
export const MARKER_ARCHIVE_MAX_BYTES = 16384;
function field(header: Buffer, start: number, width: number): string {
  const bytes = header.subarray(start, start + width);
  const end = bytes.indexOf(0);
  const length = end === -1 ? bytes.length : end;
  requireMatch(
    end === -1 || bytes.subarray(end).every((byte) => byte === 0),
    'MARKER_INVALID',
  );
  requireMatch(
    bytes.subarray(0, length).every((byte) => byte >= 32 && byte <= 126),
    'MARKER_INVALID',
  );
  return bytes.subarray(0, length).toString('ascii');
}
function octal(header: Buffer, start: number, width: number): number {
  const value = field(header, start, width).trim();
  requireMatch(/^[0-7]{1,11}$/.test(value), 'MARKER_INVALID');
  return Number.parseInt(value, 8);
}
function checksum(header: Buffer): number {
  return [...header].reduce(
    (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
    0,
  );
}
function writeOctal(
  header: Buffer,
  start: number,
  width: number,
  value: number,
): void {
  header.write(
    value.toString(8).padStart(width - 1, '0') + '\0',
    start,
    width,
    'ascii',
  );
}
export function encodeOwnershipMarkerArchive(
  input: unknown,
): DockerResult<Buffer> {
  return validate(() => {
    const marker = markerSchema.parse(input);
    const bytes = Buffer.from(JSON.stringify(marker), 'utf8');
    requireMatch(bytes.length <= 4096, 'MARKER_INVALID');
    const archive = Buffer.alloc(
      512 + Math.ceil(bytes.length / 512) * 512 + 1024,
    );
    const header = archive.subarray(0, 512);
    header.write(member, 0, 'ascii');
    writeOctal(header, 100, 8, 384);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, bytes.length);
    writeOctal(header, 136, 12, 0);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    header.write(
      checksum(header).toString(8).padStart(6, '0') + '\0 ',
      148,
      8,
      'ascii',
    );
    bytes.copy(archive, 512);
    return archive;
  }, 'MARKER_INVALID');
}
export function decodeOwnershipMarkerArchive(
  input: unknown,
): DockerResult<OwnershipMarkerDescription> {
  return validate(() => {
    requireMatch(Buffer.isBuffer(input), 'MARKER_INVALID');
    if (!Buffer.isBuffer(input)) throw new Invalid('MARKER_INVALID');
    requireMatch(
      input.length <= MARKER_ARCHIVE_MAX_BYTES &&
        input.length >= 2048 &&
        input.length % 512 === 0,
      'MARKER_INVALID',
    );
    const header = input.subarray(0, 512);
    requireMatch(
      field(header, 0, 100) === member &&
        header[156] === 48 &&
        field(header, 157, 100) === '',
      'MARKER_INVALID',
    );
    requireMatch(
      header.subarray(257, 263).equals(Buffer.from('ustar\0')) &&
        header.subarray(263, 265).equals(Buffer.from('00')),
      'MARKER_INVALID',
    );
    requireMatch(
      field(header, 345, 155) === '' &&
        header.subarray(500).every((byte) => byte === 0),
      'MARKER_INVALID',
    );
    requireMatch(
      octal(header, 100, 8) === 384 &&
        octal(header, 108, 8) === 0 &&
        octal(header, 116, 8) === 0,
      'MARKER_INVALID',
    );
    requireMatch(
      ['', 'root'].includes(field(header, 265, 32)) &&
        ['', 'root'].includes(field(header, 297, 32)),
      'MARKER_INVALID',
    );
    requireMatch(
      header.subarray(329, 345).every((byte) => byte === 0 || byte === 48),
      'MARKER_INVALID',
    );
    octal(header, 136, 12);
    const recordedChecksum = header.subarray(148, 156).toString('ascii');
    requireMatch(
      /^[0-7]{6}\0 $/.test(recordedChecksum) &&
        Number.parseInt(recordedChecksum.slice(0, 6), 8) === checksum(header),
      'MARKER_INVALID',
    );
    const size = octal(header, 124, 12);
    const end = 512 + Math.ceil(size / 512) * 512;
    requireMatch(
      size > 0 && size <= 4096 && end + 1024 <= input.length,
      'MARKER_INVALID',
    );
    requireMatch(
      input.subarray(512 + size).every((byte) => byte === 0),
      'MARKER_INVALID',
    );
    const json: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        input.subarray(512, 512 + size),
      ),
    );
    return markerSchema.parse(json);
  }, 'MARKER_INVALID');
}
