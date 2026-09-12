import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Inject, Logger, OnModuleInit } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Redis from 'ioredis';
import { LocationService } from './location.service';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
  /** Id cua Session (iam-service) gan voi token - xem revoked:sid:* ben duoi. */
  sid?: string;
};

type AuthenticatedSocket = Socket & {
  data: {
    userId?: string;
    roles?: string[];
    driverId?: string;
    sid?: string;
  };
};

/** Cung mot key/channel voi AuthServiceImpl.revokeAllSessions (iam-service). */
const REVOKED_SESSION_PREFIX = 'revoked:sid:';
const SESSION_REVOKED_CHANNEL = 'session:revoked';

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
export class LocationGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(LocationGateway.name);

  /** Vai tro duoc phep theo doi tai xe bat ky. */
  private static readonly WATCHER_ROLES = new Set(['SUPER_ADMIN', 'DISPATCHER', 'BUSINESS']);

  constructor(
    private readonly locationService: LocationService,
    @Inject('REDIS_CLIENT') private readonly redisClient: Redis,
  ) {}

  /**
   * Token da bi thu hoi (dang nhap o thiet bi khac, doi mat khau, ...) van co
   * the dang giu 1 socket dang mo - REST se tu choi o request tiep theo nhung
   * socket thi khong co request nao ca. Subscribe kenh nay de ngat ngay lap
   * tuc, thay vi cho socket tu rot khi client goi lai API va bi 401.
   */
  onModuleInit() {
    const subscriber = this.redisClient.duplicate();
    void subscriber.subscribe(SESSION_REVOKED_CHANNEL).catch((error) => {
      this.logger.error(`Khong subscribe duoc kenh ${SESSION_REVOKED_CHANNEL}`, error);
    });
    subscriber.on('message', (_channel, revokedSessionId) => {
      for (const client of this.server.sockets.sockets.values()) {
        const authenticatedClient = client as AuthenticatedSocket;
        if (authenticatedClient.data.sid === revokedSessionId) {
          this.logger.warn(`Ngat socket ${client.id}: session ${revokedSessionId} da bi thu hoi.`);
          client.disconnect(true);
        }
      }
    });
  }

  afterInit(server: Server) {
    server.use(async (client, next) => {
      try {
        const claims = this.verifyToken(this.getAccessToken(client));
        if (claims.sid && (await this.redisClient.get(REVOKED_SESSION_PREFIX + claims.sid))) {
          throw new Error('Session revoked.');
        }
        const authenticatedClient = client as AuthenticatedSocket;
        authenticatedClient.data.userId = claims.sub;
        authenticatedClient.data.roles = claims.roles;
        authenticatedClient.data.sid = claims.sid;
        next();
      } catch {
        next(new Error('Unauthorized location socket connection.'));
      }
    });
  }

  handleConnection(client: Socket) {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  // Mobile App (Driver) will emit this event to update location
  @SubscribeMessage('updateLocation')
  async handleUpdateLocation(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { driverId: string; longitude: number; latitude: number },
  ) {
    try {
      const driverId = await this.resolveDriverId(client);
      if (data.driverId !== driverId) {
        this.logger.warn(`Rejected location update from ${client.id}: driver identity mismatch.`);
        return;
      }

      // 1. Update in Redis & DB
      await this.locationService.updateLocation(driverId, data.longitude, data.latitude);

      // 2. Chi gui cho nhung client da dang ky theo doi tai xe nay.
      this.server.to(LocationGateway.driverRoom(driverId)).emit(`driverLocation:${driverId}`, {
        driverId,
        longitude: data.longitude,
        latitude: data.latitude,
        timestamp: new Date(),
      });
      
    } catch (error) {
      this.logger.error(`Error processing location update from driver ${data.driverId}`, error);
    }
  }

  /**
   * Client phai dang ky ro tai xe muon theo doi. Truoc day gateway broadcast
   * toan he thong nen ai ket noi cung nhan duoc toa do cua moi tai xe.
   *
   * Gioi han hien tai: tai khoan BUSINESS xem duoc bat ky tai xe nao neu biet
   * id. Rang buoc "chi tai xe dang giao don cua chinh minh" can hoi
   * dispatcher/order nen de lai cho vong sau.
   */
  @SubscribeMessage('watchDriver')
  async handleWatchDriver(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { driverId: string },
  ): Promise<{ watching: boolean }> {
    if (!data?.driverId || !(await this.canWatch(client, data.driverId))) {
      this.logger.warn(`Tu choi theo doi tai xe ${data?.driverId} tu socket ${client.id}.`);
      return { watching: false };
    }
    await client.join(LocationGateway.driverRoom(data.driverId));
    return { watching: true };
  }

  @SubscribeMessage('unwatchDriver')
  async handleUnwatchDriver(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { driverId: string },
  ): Promise<{ watching: boolean }> {
    if (data?.driverId) {
      await client.leave(LocationGateway.driverRoom(data.driverId));
    }
    return { watching: false };
  }

  private static driverRoom(driverId: string): string {
    return `driver:${driverId}`;
  }

  private async canWatch(client: AuthenticatedSocket, driverId: string): Promise<boolean> {
    const roles: string[] = client.data.roles ?? [];
    if (roles.some((role) => LocationGateway.WATCHER_ROLES.has(role.replace(/^ROLE_/, '')))) {
      return true;
    }
    if (this.hasDriverRole(roles)) {
      // Tai xe chi duoc xem chinh minh.
      try {
        return (await this.resolveDriverId(client)) === driverId;
      } catch {
        return false;
      }
    }
    return false;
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

  private verifyToken(token: string): Required<Pick<JwtClaims, 'sub'>> & JwtClaims {
    const [encodedHeader, encodedClaims, encodedSignature, ...extra] = token.split('.');
    if (!encodedHeader || !encodedClaims || !encodedSignature || extra.length) {
      throw new Error('Malformed access token.');
    }

    let header: { alg?: string };
    let claims: JwtClaims;
    try {
      header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8'));
    } catch {
      throw new Error('Malformed access token.');
    }

    const algorithms: Record<string, string> = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' };
    const digest = header.alg ? algorithms[header.alg] : undefined;
    const secret = process.env.JWT_SECRET;
    if (!digest || !secret || !claims.sub || typeof claims.exp !== 'number') {
      throw new Error('Invalid access token.');
    }

    const expected = createHmac(digest, secret).update(`${encodedHeader}.${encodedClaims}`).digest();
    const actual = Buffer.from(encodedSignature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new Error('Invalid access token signature.');
    }
    if (claims.exp * 1000 <= Date.now()) {
      throw new Error('Access token has expired.');
    }

    return claims as Required<Pick<JwtClaims, 'sub'>> & JwtClaims;
  }

  private async resolveDriverId(client: AuthenticatedSocket): Promise<string> {
    if (client.data.driverId) {
      return client.data.driverId;
    }
    if (!this.hasDriverRole(client.data.roles) || !client.data.userId) {
      throw new Error('Only driver accounts can update location.');
    }

    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    const internalApiKey = process.env.INTERNAL_API_KEY;
    const response = await fetch(
      `${fleetUrl}/api/v1/drivers/user/${encodeURIComponent(client.data.userId)}`,
      {
        // Fleet yeu cau xac thuc; day la loi goi service-to-service.
        headers: internalApiKey ? { 'X-Internal-Api-Key': internalApiKey } : {},
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) {
      throw new Error('Could not resolve authenticated driver.');
    }

    const payload = (await response.json()) as {
      id?: string;
      userId?: string;
      data?: { id?: string; userId?: string };
    };
    const driver = payload.data ?? payload;
    if (!driver.id || driver.userId !== client.data.userId) {
      throw new Error('Driver identity mismatch.');
    }

    client.data.driverId = driver.id;
    return driver.id;
  }

  private hasDriverRole(roles?: string[]): boolean {
    return Array.isArray(roles) && roles.some((role) => role === 'DRIVER' || role === 'ROLE_DRIVER');
  }
}
