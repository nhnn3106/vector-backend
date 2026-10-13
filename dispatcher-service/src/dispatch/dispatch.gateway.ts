import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Inject, Logger, OnModuleInit } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Redis from 'ioredis';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
  /** Id cua Session (iam-service) gan voi token - xem revoked:sid:* ben duoi. */
  sid?: string;
};

type AuthenticatedSocket = Socket & {
  data: {
    driverId?: string;
    sid?: string;
  };
};

/** Cung mot key/channel voi AuthServiceImpl.revokeAllSessions (iam-service). */
const REVOKED_SESSION_PREFIX = 'revoked:sid:';
const SESSION_REVOKED_CHANNEL = 'session:revoked';

@WebSocketGateway({ cors: true })
export class DispatchGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit
{
  @WebSocketServer() server: Server;
  private logger: Logger = new Logger('DispatchGateway');

  constructor(@Inject('REDIS_CLIENT') private readonly redisClient: Redis) {}

  /**
   * Token bi thu hoi (dang nhap o thiet bi khac, doi mat khau, ...) van co the
   * dang giu 1 socket dispatch dang mo. Subscribe kenh nay de ngat ngay lap
   * tuc thay vi cho tai xe mat offer/cap nhat ma khong biet vi sao.
   */
  onModuleInit() {
    const subscriber = this.redisClient.duplicate();
    void subscriber.subscribe(SESSION_REVOKED_CHANNEL).catch((error) => {
      this.logger.error(
        `Khong subscribe duoc kenh ${SESSION_REVOKED_CHANNEL}`,
        error,
      );
    });
    subscriber.on('message', (_channel, revokedSessionId) => {
      for (const client of this.server.sockets.sockets.values()) {
        const authenticatedClient = client as AuthenticatedSocket;
        if (authenticatedClient.data.sid === revokedSessionId) {
          this.logger.warn(
            `Ngat socket ${client.id}: session ${revokedSessionId} da bi thu hoi.`,
          );
          client.disconnect(true);
        }
      }
    });
  }

  afterInit(server: Server) {
    this.logger.log('Dispatch WebSockets initialized');
    server.use(async (client, next) => {
      try {
        const claims = this.verifyToken(this.getAccessToken(client));
        if (
          claims.sid &&
          (await this.redisClient.get(REVOKED_SESSION_PREFIX + claims.sid))
        ) {
          throw new Error('Session revoked.');
        }
        (client as AuthenticatedSocket).data.sid = claims.sid;
        const requestedDriverId = client.handshake.query.driverId;
        if (typeof requestedDriverId === 'string' && requestedDriverId) {
          if (!this.hasDriverRole(claims.roles)) {
            throw new Error(
              'Only driver accounts can register a driver socket.',
            );
          }

          const driver = await this.resolveDriver(claims.sub);
          if (driver.id !== requestedDriverId) {
            throw new Error('Driver identity does not match the access token.');
          }
          (client as AuthenticatedSocket).data.driverId = driver.id;
        }
        next();
      } catch {
        next(new Error('Unauthorized dispatch socket connection.'));
      }
    });
  }

  handleConnection(client: AuthenticatedSocket, ...args: any[]) {
    const driverId = client.data.driverId;
    if (driverId) {
      void client.join(this.driverRoom(driverId));
      this.logger.log(`Client connected: ${client.id} - DriverId: ${driverId}`);
    } else {
      this.logger.log(`Client connected without driverId: ${client.id}`);
    }
  }

  handleDisconnect(client: Socket) {
    // socket.io tự rời mọi room khi ngắt; các socket khác của cùng tài xế vẫn ở lại.
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  /**
   * Một tài xế có thể có nhiều socket cùng lúc (điện thoại + driver-simulator
   * dùng simulator-token, hoặc socket cũ chưa kịp ngắt khi app kết nối lại).
   * Trước đây map driverId -> MỘT socketId nên thiết bị kết nối sau giành hết
   * offer của thiết bị kia, và khi nó ngắt thì xoá luôn tài xế khỏi map dù
   * thiết bị kia còn kết nối. Room gửi tới tất cả socket của tài xế.
   */
  private driverRoom(driverId: string): string {
    return `driver:${driverId}`;
  }

  /** Số socket đang kết nối của tài xế; 0 = không gửi được gì. */
  private connectedSocketCount(driverId: string): number {
    return (
      this.server.sockets.adapter.rooms.get(this.driverRoom(driverId))?.size ??
      0
    );
  }

  private emitToDriver(driverId: string, event: string, payload: any): number {
    const count = this.connectedSocketCount(driverId);
    if (count > 0) {
      this.server.to(this.driverRoom(driverId)).emit(event, payload);
    }
    return count;
  }

  emitManifestOffered(driverId: string, payload: any) {
    const count = this.emitToDriver(driverId, 'manifest.offered', payload);
    if (count > 0) {
      this.logger.log(
        `Emitted manifest.offered to driver ${driverId} (${count} socket)`,
      );
    } else {
      this.logger.warn(
        `Driver ${driverId} is not connected to DispatchGateway`,
      );
    }
    // Also broadcast to admin monitoring
    this.server.emit('manifest.created', payload);
  }

  emitManifestAccepted(driverId: string, payload: any) {
    this.emitToDriver(driverId, 'manifest.accepted', payload);
    this.server.emit('manifest.status_changed', {
      ...payload,
      status: 'ASSIGNED',
    });
  }

  emitManifestRejected(driverId: string, payload: any) {
    this.emitToDriver(driverId, 'manifest.rejected', payload);
    this.server.emit('manifest.status_changed', {
      ...payload,
      status: 'REJECTED',
    });
  }

  emitManifestAddonOffered(driverId: string, payload: any) {
    const count = this.emitToDriver(
      driverId,
      'manifest.addon.offered',
      payload,
    );
    if (count > 0) {
      this.logger.log(
        `Emitted manifest.addon.offered to driver ${driverId} (${count} socket)`,
      );
    } else {
      this.logger.warn(
        `Driver ${driverId} is not connected to DispatchGateway for add-on offer`,
      );
    }
  }

  emitManifestAddonResolved(
    driverId: string,
    event:
      | 'manifest.addon.accepted'
      | 'manifest.addon.rejected'
      | 'manifest.addon.expired'
      | 'manifest.addon.superseded',
    payload: any,
  ) {
    this.emitToDriver(driverId, event, payload);
  }

  broadcastManualInterventionRequired(payload: {
    orderIds: string[];
    reason: string;
    zoneId?: string;
    timestamp?: string;
  }) {
    this.logger.warn(
      `[DispatchGateway] Manual intervention required for orders: ${payload.orderIds.join(', ')}`,
    );
    this.server.emit('dispatcher.manual_intervention_required', {
      ...payload,
      timestamp: payload.timestamp || new Date().toISOString(),
    });
  }

  broadcastManifestUpdated(payload: any) {
    this.server.emit('manifest.updated', payload);
  }

  emitManifestUpdated(driverId: string, payload: any) {
    this.emitToDriver(driverId, 'manifest.updated', payload);
  }

  emitIncidentAlert(payload: any) {
    this.logger.log(`Broadcasting incident alert to all clients`);
    this.server.emit('incidentAlert', payload);
  }

  /** Pushes the "are you OK?" prompt to a single driver's socket — this one must never go to every client. */
  emitAccidentCheckRequired(driverId: string, payload: any) {
    const count = this.emitToDriver(
      driverId,
      'accident.check_required',
      payload,
    );
    if (count > 0) {
      this.logger.warn(
        `Emitted accident.check_required to driver ${driverId} (${count} socket)`,
      );
    } else {
      this.logger.warn(
        `Driver ${driverId} is not connected to DispatchGateway for accident.check_required`,
      );
    }
  }

  private getAccessToken(client: Socket): string {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken) {
      return authToken;
    }

    const authorization = client.handshake.headers.authorization;
    if (authorization?.startsWith('Bearer ')) {
      return authorization.slice(7);
    }

    throw new Error('Missing access token.');
  }

  private verifyToken(
    token: string,
  ): Required<Pick<JwtClaims, 'sub'>> & JwtClaims {
    const [encodedHeader, encodedClaims, encodedSignature, ...extra] =
      token.split('.');
    if (!encodedHeader || !encodedClaims || !encodedSignature || extra.length) {
      throw new Error('Malformed access token.');
    }

    let header: { alg?: string };
    let claims: JwtClaims;
    try {
      header = JSON.parse(
        Buffer.from(encodedHeader, 'base64url').toString('utf8'),
      );
      claims = JSON.parse(
        Buffer.from(encodedClaims, 'base64url').toString('utf8'),
      );
    } catch {
      throw new Error('Malformed access token.');
    }

    const algorithms: Record<string, string> = {
      HS256: 'sha256',
      HS384: 'sha384',
      HS512: 'sha512',
    };
    const digest = header.alg ? algorithms[header.alg] : undefined;
    const secret = process.env.JWT_SECRET;
    if (!digest || !secret || !claims.sub || typeof claims.exp !== 'number') {
      throw new Error('Invalid access token.');
    }

    const expected = createHmac(digest, secret)
      .update(`${encodedHeader}.${encodedClaims}`)
      .digest();
    const actual = Buffer.from(encodedSignature, 'base64url');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new Error('Invalid access token signature.');
    }
    if (claims.exp * 1000 <= Date.now()) {
      throw new Error('Access token has expired.');
    }

    return claims as Required<Pick<JwtClaims, 'sub'>> & JwtClaims;
  }

  private async resolveDriver(
    userId: string,
  ): Promise<{ id: string; userId: string }> {
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    const internalApiKey = process.env.INTERNAL_API_KEY;
    const response = await fetch(
      `${fleetUrl}/api/v1/drivers/user/${encodeURIComponent(userId)}`,
      {
        // Fleet requires authentication; this is a service-to-service call.
        headers: internalApiKey ? { 'X-Internal-Api-Key': internalApiKey } : {},
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) {
      throw new Error('Could not verify the authenticated driver.');
    }

    const payload = (await response.json()) as {
      id?: string;
      userId?: string;
      data?: { id?: string; userId?: string };
    };
    const driver = payload.data ?? payload;
    if (!driver.id || driver.userId !== userId) {
      throw new Error('Driver identity mismatch.');
    }

    return { id: driver.id, userId: driver.userId };
  }

  private hasDriverRole(roles?: string[]): boolean {
    return (
      Array.isArray(roles) &&
      roles.some((role) => role === 'DRIVER' || role === 'ROLE_DRIVER')
    );
  }
}
