import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
};

type AuthenticatedSocket = Socket & {
  data: {
    driverId?: string;
  };
};

@WebSocketGateway({ cors: true })
export class DispatchGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  private logger: Logger = new Logger('DispatchGateway');

  // Map driverId to socketId (simple in-memory for this POC)
  private driverSockets: Map<string, string> = new Map();

  afterInit(server: Server) {
    this.logger.log('Dispatch WebSockets initialized');
    server.use(async (client, next) => {
      try {
        const claims = this.verifyToken(this.getAccessToken(client));
        const requestedDriverId = client.handshake.query.driverId;
        if (typeof requestedDriverId === 'string' && requestedDriverId) {
          if (!this.hasDriverRole(claims.roles)) {
            throw new Error('Only driver accounts can register a driver socket.');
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
      this.driverSockets.set(driverId, client.id);
      this.logger.log(`Client connected: ${client.id} - DriverId: ${driverId}`);
    } else {
      this.logger.log(`Client connected without driverId: ${client.id}`);
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
    // Remove from map
    for (const [driverId, socketId] of this.driverSockets.entries()) {
      if (socketId === client.id) {
        this.driverSockets.delete(driverId);
        break;
      }
    }
  }

  emitManifestOffered(driverId: string, payload: any) {
    const socketId = this.driverSockets.get(driverId);
    if (socketId) {
      this.logger.log(`Emitting manifest.offered to driver ${driverId} (socket: ${socketId})`);
      this.server.to(socketId).emit('manifest.offered', payload);
    } else {
      this.logger.warn(`Driver ${driverId} is not connected to DispatchGateway`);
    }
    // Also broadcast to admin monitoring
    this.server.emit('manifest.created', payload);
  }

  emitManifestAccepted(driverId: string, payload: any) {
    const socketId = this.driverSockets.get(driverId);
    if (socketId) {
      this.server.to(socketId).emit('manifest.accepted', payload);
    }
    this.server.emit('manifest.status_changed', { ...payload, status: 'ASSIGNED' });
  }

  emitManifestRejected(driverId: string, payload: any) {
    const socketId = this.driverSockets.get(driverId);
    if (socketId) {
      this.server.to(socketId).emit('manifest.rejected', payload);
    }
    this.server.emit('manifest.status_changed', { ...payload, status: 'REJECTED' });
  }

  emitManifestAddonOffered(driverId: string, payload: any) {
    const socketId = this.driverSockets.get(driverId);
    if (socketId) {
      this.logger.log(`Emitting manifest.addon.offered to driver ${driverId} (socket: ${socketId})`);
      this.server.to(socketId).emit('manifest.addon.offered', payload);
    } else {
      this.logger.warn(`Driver ${driverId} is not connected to DispatchGateway for add-on offer`);
    }
  }

  emitManifestAddonResolved(driverId: string, event: 'manifest.addon.accepted' | 'manifest.addon.rejected' | 'manifest.addon.expired', payload: any) {
    const socketId = this.driverSockets.get(driverId);
    if (socketId) {
      this.server.to(socketId).emit(event, payload);
    }
  }

  broadcastManualInterventionRequired(payload: { orderIds: string[]; reason: string; zoneId?: string; timestamp?: string }) {
    this.logger.warn(`[DispatchGateway] Manual intervention required for orders: ${payload.orderIds.join(', ')}`);
    this.server.emit('dispatcher.manual_intervention_required', {
      ...payload,
      timestamp: payload.timestamp || new Date().toISOString(),
    });
  }

  broadcastManifestUpdated(payload: any) {
    this.server.emit('manifest.updated', payload);
  }

  emitManifestUpdated(driverId: string, payload: any) {
    const socketId = this.driverSockets.get(driverId);
    if (socketId) {
      this.server.to(socketId).emit('manifest.updated', payload);
    }
  }

  emitIncidentAlert(payload: any) {
    this.logger.log(`Broadcasting incident alert to all clients`);
    this.server.emit('incidentAlert', payload);
  }

  /** Pushes the "are you OK?" prompt to a single driver's socket — this one must never go to every client. */
  emitAccidentCheckRequired(driverId: string, payload: any) {
    const socketId = this.driverSockets.get(driverId);
    if (socketId) {
      this.logger.warn(`Emitting accident.check_required to driver ${driverId} (socket: ${socketId})`);
      this.server.to(socketId).emit('accident.check_required', payload);
    } else {
      this.logger.warn(`Driver ${driverId} is not connected to DispatchGateway for accident.check_required`);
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

  private async resolveDriver(userId: string): Promise<{ id: string; userId: string }> {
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
    return Array.isArray(roles) && roles.some((role) => role === 'DRIVER' || role === 'ROLE_DRIVER');
  }
}

