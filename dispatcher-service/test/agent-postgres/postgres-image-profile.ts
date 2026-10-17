import { z } from 'zod';

// Reviewed publication metadata, not a locally pulled/verified image or deployment claim.
const indexDigest =
  'sha256:3645570cccdfa447589da9f57dd740faa29b30938e861289a5574b6ca6b03826';
const manifestDigest =
  'sha256:66aafa11cf15800a3c94763f7e11d1e7b2e37e5e84bc4ce027cb6e1e4bfaf4df';
const configImageId =
  'sha256:589f742565e4f6d22149176b032974f55f8201a8a37b71ed587ec5c6902e689f';
const empty = z.tuple([]);

/** Closed descriptive policy, NOT raw Docker HostConfig or a container-create payload. */
export const ProvisionalPostgresProfileSchema = z.strictObject({
  profileId: z.literal('agent-postgres-17.11-bookworm-linux-amd64-v1'),
  status: z.literal('PROVISIONAL_CANDIDATE'),
  deploymentCompatibility: z.literal('UNVERIFIED'),
  dockerDesktopCompatibility: z.literal('UNVERIFIED'),
  connectionAuthorized: z.literal(false),
  migrationAuthorized: z.literal(false),
  image: z.strictObject({
    repository: z.literal('docker.io/library/postgres'),
    tag: z.literal('17.11-bookworm'),
    ociIndexDigest: z.literal(indexDigest),
    platformManifestDigest: z.literal(manifestDigest),
    configImageId: z.literal(configImageId),
    pullReference: z.literal(`docker.io/library/postgres@${manifestDigest}`),
    os: z.literal('linux'),
    architecture: z.literal('amd64'),
    postgresVersion: z.literal('17.11'),
    serverVersionNum: z.literal(170011),
    pgdata: z.literal('/var/lib/postgresql/data'),
  }),
  engineMinimum: z.strictObject({
    major: z.literal(28),
    minor: z.literal(0),
    patch: z.literal(0),
  }),
  hostConfigPolicy: z.strictObject({
    memoryBytes: z.literal(2147483648),
    nanoCpus: z.literal(1000000000),
    pidsLimit: z.literal(128),
    restartPolicy: z.literal('no'),
    privileged: z.literal(false),
    pidMode: z.literal(''),
    ipcMode: z.literal('private'),
    binds: empty,
    volumesFrom: empty,
    capAdd: empty,
    devices: empty,
    extraHosts: empty,
    secrets: empty,
    initScripts: empty,
    walMounts: empty,
    mounts: z.tuple([
      z.strictObject({
        type: z.literal('tmpfs'),
        destination: z.literal('/var/lib/postgresql/data'),
        sizeBytes: z.literal(536870912),
      }),
    ]),
    ports: z.tuple([
      z.strictObject({
        containerPort: z.literal(5432),
        protocol: z.literal('tcp'),
        hostIp: z.literal('127.0.0.1'),
        hostPort: z.null(),
        allocation: z.literal('DAEMON_ASSIGNED'),
      }),
    ]),
    network: z.strictObject({
      driver: z.literal('bridge'),
      internal: z.literal(false),
      external: z.literal(false),
      ownership: z.literal('EXACT_SESSION_REQUIRED'),
      mode: z.literal('CREATED_NETWORK_ID'),
    }),
  }),
});

type Immutable<T> = T extends object
  ? { readonly [K in keyof T]: Immutable<T[K]> }
  : T;
function freezeDescription(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  for (const nested of Object.values(value)) freezeDescription(nested);
  Object.freeze(value);
}

export const PROVISIONAL_POSTGRES_PROFILE: Immutable<
  z.infer<typeof ProvisionalPostgresProfileSchema>
> = ProvisionalPostgresProfileSchema.parse({
  profileId: 'agent-postgres-17.11-bookworm-linux-amd64-v1',
  status: 'PROVISIONAL_CANDIDATE',
  deploymentCompatibility: 'UNVERIFIED',
  dockerDesktopCompatibility: 'UNVERIFIED',
  connectionAuthorized: false,
  migrationAuthorized: false,
  image: {
    repository: 'docker.io/library/postgres',
    tag: '17.11-bookworm',
    ociIndexDigest: indexDigest,
    platformManifestDigest: manifestDigest,
    configImageId,
    pullReference: `docker.io/library/postgres@${manifestDigest}`,
    os: 'linux',
    architecture: 'amd64',
    postgresVersion: '17.11',
    serverVersionNum: 170011,
    pgdata: '/var/lib/postgresql/data',
  },
  engineMinimum: { major: 28, minor: 0, patch: 0 },
  hostConfigPolicy: {
    memoryBytes: 2147483648,
    nanoCpus: 1000000000,
    pidsLimit: 128,
    restartPolicy: 'no',
    privileged: false,
    pidMode: '',
    ipcMode: 'private',
    binds: [],
    volumesFrom: [],
    capAdd: [],
    devices: [],
    extraHosts: [],
    secrets: [],
    initScripts: [],
    walMounts: [],
    mounts: [
      {
        type: 'tmpfs',
        destination: '/var/lib/postgresql/data',
        sizeBytes: 536870912,
      },
    ],
    ports: [
      {
        containerPort: 5432,
        protocol: 'tcp',
        hostIp: '127.0.0.1',
        hostPort: null,
        allocation: 'DAEMON_ASSIGNED',
      },
    ],
    network: {
      driver: 'bridge',
      internal: false,
      external: false,
      ownership: 'EXACT_SESSION_REQUIRED',
      mode: 'CREATED_NETWORK_ID',
    },
  },
});
freezeDescription(PROVISIONAL_POSTGRES_PROFILE);

/** Caller may name this candidate only. No image, credentials or option overrides. */
export const PostgresProfileRequestSchema = z.strictObject({
  profileId: z.literal(PROVISIONAL_POSTGRES_PROFILE.profileId),
});
