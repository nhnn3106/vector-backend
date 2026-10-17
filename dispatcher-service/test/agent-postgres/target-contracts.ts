import { z } from 'zod';

const hex = z
  .string()
  .length(64)
  .regex(/^[a-f0-9]{64}$/);
const identifier = z
  .string()
  .max(63)
  .regex(/^[a-z][a-z0-9_]{0,62}$(?![\s\S])/);
const port = z.int().min(1024).max(65535);
const empty = z.array(z.never()).length(0);

export const TARGET_DATA_SOURCE_FLAGS = Object.freeze({
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
} as const);

// Digests only: the future adapter must hash every inspected environment value,
// preserve all names, and compare against its private creation record. Never filter
// unknown names or obtain this record from caller configuration/process.env.
const environment = z
  .array(
    z.strictObject({
      name: z.enum([
        'PATH',
        'GOSU_VERSION',
        'LANG',
        'PG_MAJOR',
        'PG_VERSION',
        'PG_SHA256',
        'PGDATA',
        'POSTGRES_DB',
        'POSTGRES_USER',
        'POSTGRES_PASSWORD',
      ]),
      valueDigest: hex,
    }),
  )
  .min(4)
  .max(10)
  .superRefine((entries, context) => {
    const names = entries.map((entry) => entry.name);
    const uniqueNames = new Set<string>(names);
    if (
      uniqueNames.size !== names.length ||
      !['PGDATA', 'POSTGRES_DB', 'POSTGRES_USER', 'POSTGRES_PASSWORD'].every(
        (name) => uniqueNames.has(name),
      )
    )
      context.addIssue({
        code: 'custom',
        message: 'Invalid environment inventory',
      });
  });

export const OwnershipLabelsSchema = z.strictObject({
  'vector.agent.owner': z.literal('agent-postgres-test-session-v1'),
  'vector.agent.session': hex,
  'vector.agent.disposable': z.literal('true'),
});

/** A description, NOT trusted provenance or a capability. C3.1b must own its source. */
export const TargetCreationRecordSchema = z.strictObject({
  sessionNonce: hex,
  containerId: hex,
  imageId: z
    .string()
    .length(71)
    .regex(/^sha256:[a-f0-9]{64}$/),
  networkId: hex,
  database: identifier,
  user: identifier,
  markerToken: hex,
  host: z.literal('127.0.0.1'),
  port,
  // This profile is deliberately narrow; approving a different PGDATA/image layout
  // requires review before setup, not a fallback to a host or anonymous volume.
  dataDirectory: z.literal('/var/lib/postgresql/data'),
  environment,
});

/** Normalized complete inspection, not raw Docker output or a verified=true claim. */
export const TargetInspectionSchema = z.strictObject({
  containerId: hex,
  imageId: z
    .string()
    .length(71)
    .regex(/^sha256:[a-f0-9]{64}$/),
  labels: OwnershipLabelsSchema,
  running: z.literal(true),
  database: identifier,
  user: identifier,
  environment,
  portBindings: z
    .array(
      z.strictObject({
        containerPort: z.literal(5432),
        protocol: z.literal('tcp'),
        hostIp: z.literal('127.0.0.1'),
        hostPort: port,
      }),
    )
    .length(1),
  mounts: z
    .array(
      z.strictObject({
        type: z.literal('tmpfs'),
        destination: z.literal('/var/lib/postgresql/data'),
        sizeBytes: z.int().min(67108864).max(1073741824),
      }),
    )
    .length(1),
  binds: empty,
  volumesFrom: empty,
  secrets: empty,
  privileged: z.literal(false),
  capabilitiesAdded: empty,
  devices: empty,
  extraHosts: empty,
  pidMode: z.literal(''),
  ipcMode: z.literal('private'),
  networkMode: hex,
  network: z.strictObject({
    id: hex,
    labels: OwnershipLabelsSchema,
    driver: z.literal('bridge'),
    internal: z.literal(false),
    attachedContainerIds: z.array(hex).length(1),
  }),
  // Container-level nonce marker observed before any SQL probe. This is not the
  // later database ownership row, which C3.1b must bootstrap and verify separately.
  marker: z.strictObject({
    kind: z.literal('agent-disposable-target-v1'),
    sessionNonce: hex,
    containerId: hex,
    token: hex,
    database: identifier,
    user: identifier,
  }),
});

export const TargetRequestSchema = z.strictObject({
  host: z.literal('127.0.0.1'),
  port,
  database: identifier,
  user: identifier,
  options: z.strictObject({
    synchronize: z.literal(false),
    migrationsRun: z.literal(false),
    dropSchema: z.literal(false),
    installExtensions: z.literal(false),
  }),
  // No inherited DB_* / PG* / DATABASE_URL or credentials accepted by this API.
  environmentOverrides: z.strictObject({}),
});

export type TargetCreationRecord = z.infer<typeof TargetCreationRecordSchema>;
export type TargetInspection = z.infer<typeof TargetInspectionSchema>;
export type TargetRequest = z.infer<typeof TargetRequestSchema>;

export type TargetGuardCode =
  | 'INVALID_CONTRACT'
  | 'CONTAINER_MISMATCH'
  | 'OWNERSHIP_MISMATCH'
  | 'DATABASE_IDENTITY_MISMATCH'
  | 'PORT_MAPPING_MISMATCH'
  | 'MARKER_MISMATCH'
  | 'ENVIRONMENT_MISMATCH';

export type TargetGuardResult =
  | Readonly<{ status: 'CONSISTENT_NOT_VERIFIED'; connectionAuthorized: false }>
  | Readonly<{
      status: 'REJECTED';
      code: TargetGuardCode;
      connectionAuthorized: false;
    }>;

// Pure descriptions for later private harness state. Parsing any of these public
// schemas does NOT establish acquisition provenance, connection or migration rights.
export const TargetBootDescriptionSchema = z.strictObject({
  daemonId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_.:-]+$(?![\s\S])/),
  daemonBootInstance: z.literal('UNVERIFIED'),
  containerId: hex,
  startedAt: z.iso.datetime(),
  pid: z.int().min(1).max(2147483647),
  restartCount: z.int().min(0).max(2147483647),
});

export const TargetProvenanceDescriptionSchema = z.strictObject({
  kind: z.literal('OBSERVATION_DESCRIPTION'),
  claimedSource: z.enum(['REAL_DOCKER_API', 'MOCK']),
  sessionNonce: hex,
  capturedAtMonotonicMs: z
    .number()
    .finite()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER),
  boot: TargetBootDescriptionSchema,
});

export const TargetDatabaseRoleDescriptionSchema = z.discriminatedUnion(
  'purpose',
  [
    z.strictObject({
      purpose: z.literal('BOOTSTRAP'),
      database: identifier,
      user: identifier,
      superuser: z.literal(true),
      migrationAuthorized: z.literal(false),
    }),
    z.strictObject({
      purpose: z.literal('PROBE'),
      database: identifier,
      user: identifier,
      superuser: z.literal(false),
      createDatabase: z.literal(false),
      createRole: z.literal(false),
      migrationAuthorized: z.literal(false),
    }),
    z.strictObject({
      purpose: z.literal('FUTURE_MIGRATION'),
      database: identifier,
      user: identifier,
      superuser: z.literal(false),
      createDatabase: z.literal(false),
      createRole: z.literal(false),
      migrationAuthorized: z.literal(false),
    }),
  ],
);

const descriptionBase = z.strictObject({
  connectionAuthorized: z.literal(false),
  migrationAuthorized: z.literal(false),
});
const external = { externalObservation: TargetProvenanceDescriptionSchema };
export const TargetPhaseDescriptionSchema = z.discriminatedUnion('phase', [
  descriptionBase.extend({
    phase: z.literal('NEW'),
    externalObservation: z.null(),
    databaseRole: z.null(),
  }),
  descriptionBase.extend({
    phase: z.literal('RESOURCE_CREATED'),
    externalObservation: z.null(),
    databaseRole: z.null(),
  }),
  descriptionBase.extend({
    phase: z.literal('EXTERNAL_VERIFIED'),
    ...external,
    databaseRole: z.null(),
  }),
  descriptionBase.extend({
    phase: z.literal('CONNECTABLE'),
    ...external,
    databaseRole: z.null(),
  }),
  descriptionBase.extend({
    phase: z.literal('DB_VERIFIED'),
    ...external,
    databaseRole: TargetDatabaseRoleDescriptionSchema,
  }),
  descriptionBase.extend({
    phase: z.literal('CLOSING'),
    externalObservation: z.null(),
    databaseRole: z.null(),
  }),
  descriptionBase.extend({
    phase: z.literal('CLOSED'),
    externalObservation: z.null(),
    databaseRole: z.null(),
  }),
  descriptionBase.extend({
    phase: z.literal('REVOKED'),
    externalObservation: z.null(),
    databaseRole: z.null(),
  }),
]);

// These describe intended permission kinds, not issued handles. Actual capability
// membership/issuance/revocation belongs to the private B3 runtime, never these types.
export const TargetPermissionDescriptionSchema = z.strictObject({
  kind: z.enum(['CONNECT', 'FUTURE_MIGRATE']),
  issued: z.literal(false),
  connectionAuthorized: z.literal(false),
  migrationAuthorized: z.literal(false),
});
