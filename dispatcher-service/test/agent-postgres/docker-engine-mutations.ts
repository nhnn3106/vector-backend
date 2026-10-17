import { request, type ClientRequest, type IncomingMessage } from 'node:http';
import { TextDecoder } from 'node:util';
import { z } from 'zod';
import { PROVISIONAL_POSTGRES_PROFILE as profile } from './postgres-image-profile';
import { encodeOwnershipMarkerArchive } from './docker-inspection';

// Deliberately closed until a separately reviewed DISPOSABLE-SETUP issuer exists.
// Offline specs instrument this private constant only in an isolated mocked VM.
const disposableSetupAuthorized = false;
function admitted(
  token: unknown,
  operation: string,
  socket: string,
  payload: unknown,
): boolean {
  if (disposableSetupAuthorized) return true; // Isolated legacy mock tests only.
  if (!token || typeof token !== 'object') return false;
  try {
    // Lazy membership check avoids initialization cycles. No mint/register API.
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-unsafe-assignment -- Fixed local owner module.
    const owner: typeof import('./docker-engine-adapter') = require('./docker-engine-adapter');
    return owner.consumeOwnedSmokeMutation(token, operation, socket, payload);
  } catch {
    return false;
  }
}
const nonce = z.string().regex(/^[a-f0-9]{64}$(?![\s\S])/);
const identifier = z
  .string()
  .max(63)
  .regex(/^[a-z][a-z0-9_]*$(?![\s\S])/);
const networkIntent = z.strictObject({ name: identifier, sessionNonce: nonce });
const containerIntent = z.strictObject({
  networkId: nonce,
  sessionNonce: nonce,
  database: identifier,
  user: identifier,
  password: nonce,
});
export type MutationCode =
  'DISPOSABLE_SETUP_REQUIRED' | 'INVALID_REQUEST' | 'OUTCOME_UNKNOWN';
export type MutationResult =
  | Readonly<{
      ok: true;
      value: unknown;
      connectionAuthorized: false;
      migrationAuthorized: false;
    }>
  | Readonly<{
      ok: false;
      code: MutationCode;
      connectionAuthorized: false;
      migrationAuthorized: false;
    }>;
const failure = (code: MutationCode): MutationResult =>
  Object.freeze({
    ok: false,
    code,
    connectionAuthorized: false,
    migrationAuthorized: false,
  });
// Allow slow local Docker CREATE acknowledgments within the signed session's
// fixed 120-second operational lease; timeout still closes the request.
const CREATE_REQUEST_DEADLINE_MS = 30000;

function local(socket: unknown): boolean {
  const fixed =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\docker_engine'
      : process.platform === 'linux'
        ? '/var/run/docker.sock'
        : undefined;
  return (
    fixed !== undefined &&
    socket === fixed &&
    !Object.keys(process.env).some((name) =>
      /^(DOCKER_|DB_|PG|POSTGRES|DATABASE_URL$)/i.test(name),
    )
  );
}
function labels(sessionNonce: string) {
  return {
    'vector.agent.owner': 'agent-postgres-test-session-v1',
    'vector.agent.session': sessionNonce,
    'vector.agent.disposable': 'true',
  };
}

// Never exported: callers cannot provide a route, method or arbitrary body.
function post(
  socketPath: string,
  path: '/v1.48/networks/create' | '/v1.48/containers/create',
  body: object,
): Promise<MutationResult> {
  return new Promise((resolve) => {
    let settled = false;
    let connection: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    const finish = (result: MutationResult, diagnostic?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!result.ok && path === '/v1.48/networks/create' && diagnostic) {
        try {
          process.stderr.write(`B5_NETWORK_CREATE_DIAGNOSTIC ${diagnostic}\n`);
        } catch {
          // Diagnostics must never change the fail-closed result.
        }
      }
      resolve(result);
      if (!result.ok) {
        response?.destroy();
        connection?.destroy();
      }
    };
    const timer = setTimeout(
      () => finish(failure('OUTCOME_UNKNOWN'), 'TIMEOUT'),
      CREATE_REQUEST_DEADLINE_MS,
    );
    try {
      const encoded = Buffer.from(JSON.stringify(body), 'utf8');
      connection = request(
        {
          socketPath,
          path,
          method: 'POST',
          agent: false,
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'Content-Length': encoded.length,
          },
        },
        (message) => {
          response = message;
          if (settled) {
            message.destroy();
            return;
          }
          for (const event of ['error', 'aborted'])
            message.on(event, () =>
              finish(failure('OUTCOME_UNKNOWN'), 'RESPONSE_TRANSPORT'),
            );
          message.on('close', () => {
            if (!settled) finish(failure('OUTCOME_UNKNOWN'), 'RESPONSE_CLOSED');
          });
          const length = message.headers['content-length'];
          if (
            message.statusCode !== 201 ||
            typeof message.headers['content-type'] !== 'string' ||
            !/^application\/json(?:;|$)/.test(
              message.headers['content-type'],
            ) ||
            (message.headers['content-encoding'] !== undefined &&
              message.headers['content-encoding'] !== 'identity') ||
            (length !== undefined &&
              (typeof length !== 'string' ||
                !/^(0|[1-9][0-9]{0,6})$/.test(length) ||
                Number(length) > 1048576))
          ) {
            finish(
              failure('OUTCOME_UNKNOWN'),
              message.statusCode !== 201 ? 'HTTP_STATUS' : 'RESPONSE_HEADERS',
            );
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          message.on('data', (chunk: unknown) => {
            if (settled) return;
            if (!Buffer.isBuffer(chunk) || size + chunk.length > 1048576) {
              finish(failure('OUTCOME_UNKNOWN'), 'RESPONSE_BODY_LIMIT');
              return;
            }
            size += chunk.length;
            chunks.push(chunk);
          });
          message.on('end', () => {
            if (settled) return;
            try {
              if (
                !message.complete ||
                (length !== undefined && Number(length) !== size)
              ) {
                finish(failure('OUTCOME_UNKNOWN'), 'RESPONSE_INCOMPLETE');
                return;
              }
              const value: unknown = JSON.parse(
                new TextDecoder('utf-8', { fatal: true }).decode(
                  Buffer.concat(chunks, size),
                ),
              );
              finish(
                Object.freeze({
                  ok: true,
                  value,
                  connectionAuthorized: false,
                  migrationAuthorized: false,
                }),
              );
            } catch {
              finish(failure('OUTCOME_UNKNOWN'), 'RESPONSE_JSON');
            }
          });
        },
      );
      connection.on('error', () =>
        finish(failure('OUTCOME_UNKNOWN'), 'REQUEST_TRANSPORT'),
      );
      connection.end(encoded);
    } catch {
      finish(failure('OUTCOME_UNKNOWN'), 'REQUEST_SETUP');
    }
  });
}

export function createOwnedDisposableNetwork(
  socketPath: string,
  intent: unknown,
  token?: unknown,
): Promise<MutationResult> {
  if (!admitted(token, 'NETWORK_CREATE', socketPath, intent))
    return Promise.resolve(failure('DISPOSABLE_SETUP_REQUIRED'));
  const parsed = networkIntent.safeParse(intent);
  if (!parsed.success || !local(socketPath))
    return Promise.resolve(failure('INVALID_REQUEST'));
  return post(socketPath, '/v1.48/networks/create', {
    Name: parsed.data.name,
    CheckDuplicate: true,
    Driver: 'bridge',
    Internal: false,
    Attachable: false,
    Ingress: false,
    EnableIPv6: false,
    Options: {},
    Labels: labels(parsed.data.sessionNonce),
    IPAM: { Driver: 'default', Options: {} },
  });
}

export function createOwnedStoppedContainer(
  socketPath: string,
  intent: unknown,
  token?: unknown,
): Promise<MutationResult> {
  if (!admitted(token, 'CONTAINER_CREATE', socketPath, intent))
    return Promise.resolve(failure('DISPOSABLE_SETUP_REQUIRED'));
  const parsed = containerIntent.safeParse(intent);
  if (!parsed.success || !local(socketPath))
    return Promise.resolve(failure('INVALID_REQUEST'));
  const value = parsed.data;
  return post(socketPath, '/v1.48/containers/create', {
    Image: profile.image.pullReference,
    Labels: labels(value.sessionNonce),
    Env: [
      `PGDATA=${profile.image.pgdata}`,
      `POSTGRES_DB=${value.database}`,
      `POSTGRES_USER=${value.user}`,
      `POSTGRES_PASSWORD=${value.password}`,
    ],
    AttachStdout: true,
    AttachStderr: true,
    HostConfig: {
      NetworkMode: value.networkId,
      Mounts: [
        {
          Type: 'tmpfs',
          Target: profile.image.pgdata,
          ReadOnly: false,
          TmpfsOptions: { SizeBytes: 536870912 },
        },
      ],
      PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
      Memory: 2147483648,
      NanoCpus: 1000000000,
      PidsLimit: 128,
      RestartPolicy: { Name: 'no', MaximumRetryCount: 0 },
      Privileged: false,
      PublishAllPorts: false,
      AutoRemove: false,
      ReadonlyRootfs: false,
      PidMode: '',
      IpcMode: 'private',
      CgroupnsMode: 'private',
      Binds: [],
      VolumesFrom: [],
      CapAdd: [],
      Devices: [],
      ExtraHosts: [],
    },
    NetworkingConfig: {
      EndpointsConfig: { [value.networkId]: {} },
    },
  });
}

// Fixed lifecycle operations only; the private owner prepares these arguments.
// No route/options/archive callback is exposed and production setup stays closed.
function emptyMutation(
  socketPath: string,
  containerId: string,
  action: 'START' | 'MARKER',
  payload?: Buffer,
): Promise<MutationResult> {
  return new Promise((resolve) => {
    let settled = false;
    let connection: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    const finish = (value: MutationResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
      if (!value.ok) {
        response?.destroy();
        connection?.destroy();
      }
    };
    const timer = setTimeout(() => finish(failure('OUTCOME_UNKNOWN')), 5000);
    try {
      connection = request(
        {
          socketPath,
          path:
            action === 'START'
              ? `/v1.48/containers/${containerId}/start`
              : `/v1.48/containers/${containerId}/archive?path=%2Ftmp&noOverwriteDirNonDir=1`,
          method: action === 'START' ? 'POST' : 'PUT',
          agent: false,
          headers: {
            'Content-Length': payload?.length ?? 0,
            ...(action === 'MARKER'
              ? { 'Content-Type': 'application/x-tar' }
              : {}),
          },
        },
        (message) => {
          response = message;
          if (settled) {
            message.destroy();
            return;
          }
          message.on('error', () => finish(failure('OUTCOME_UNKNOWN')));
          message.on('aborted', () => finish(failure('OUTCOME_UNKNOWN')));
          if (
            message.statusCode !== (action === 'START' ? 204 : 200) ||
            (message.headers['content-encoding'] !== undefined &&
              message.headers['content-encoding'] !== 'identity') ||
            (message.headers['content-length'] !== undefined &&
              message.headers['content-length'] !== '0')
          ) {
            finish(failure('OUTCOME_UNKNOWN'));
            return;
          }
          let size = 0;
          message.on('data', (chunk: unknown) => {
            if (!Buffer.isBuffer(chunk) || chunk.length !== 0)
              finish(failure('OUTCOME_UNKNOWN'));
            if (Buffer.isBuffer(chunk)) size += chunk.length;
          });
          message.on('end', () =>
            finish(
              message.complete && size === 0
                ? Object.freeze({
                    ok: true,
                    value: null,
                    connectionAuthorized: false,
                    migrationAuthorized: false,
                  })
                : failure('OUTCOME_UNKNOWN'),
            ),
          );
        },
      );
      connection.on('error', () => finish(failure('OUTCOME_UNKNOWN')));
      connection.end(payload);
    } catch {
      finish(failure('OUTCOME_UNKNOWN'));
    }
  });
}

export function startOwnedContainer(
  socketPath: string,
  containerId: unknown,
  token?: unknown,
): Promise<MutationResult> {
  if (!admitted(token, 'START', socketPath, containerId))
    return Promise.resolve(failure('DISPOSABLE_SETUP_REQUIRED'));
  const id = nonce.safeParse(containerId);
  if (!id.success || !local(socketPath))
    return Promise.resolve(failure('INVALID_REQUEST'));
  return emptyMutation(socketPath, id.data, 'START');
}

export function writeOwnedMarker(
  socketPath: string,
  marker: unknown,
  token?: unknown,
): Promise<MutationResult> {
  if (!admitted(token, 'MARKER', socketPath, marker))
    return Promise.resolve(failure('DISPOSABLE_SETUP_REQUIRED'));
  if (!local(socketPath)) return Promise.resolve(failure('INVALID_REQUEST'));
  const encoded = encodeOwnershipMarkerArchive(marker);
  const id = z
    .strictObject({
      kind: z.literal('agent-disposable-target-v1'),
      sessionNonce: nonce,
      token: nonce,
      containerId: nonce,
      database: identifier,
      user: identifier,
    })
    .safeParse(marker);
  if (!encoded.ok || !id.success)
    return Promise.resolve(failure('INVALID_REQUEST'));
  return emptyMutation(
    socketPath,
    id.data.containerId,
    'MARKER',
    encoded.value,
  );
}
