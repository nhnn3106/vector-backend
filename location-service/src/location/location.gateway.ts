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
import { Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { LocationService } from './location.service';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
};

type AuthenticatedSocket = Socket & {
  data: {
    userId?: string;
    roles?: string[];
    driverId?: string;
  };
};

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
export class LocationGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(LocationGateway.name);

  constructor(private readonly locationService: LocationService) {}

  afterInit(server: Server) {
    server.use(async (client, next) => {
      try {
        const claims = this.verifyToken(this.getAccessToken(client));
        const authenticatedClient = client as AuthenticatedSocket;
        authenticatedClient.data.userId = claims.sub;
        authenticatedClient.data.roles = claims.roles;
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

      // 2. Broadcast to any client listening to this driver's tracking
      this.server.emit(`driverLocation:${driverId}`, {
        driverId,
        longitude: data.longitude,
        latitude: data.latitude,
        timestamp: new Date(),
      });
      
    } catch (error) {
      this.logger.error(`Error processing location update from driver ${data.driverId}`, error);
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
    const response = await fetch(
      `${fleetUrl}/api/v1/drivers/user/${encodeURIComponent(client.data.userId)}`,
      { signal: AbortSignal.timeout(5_000) },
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
