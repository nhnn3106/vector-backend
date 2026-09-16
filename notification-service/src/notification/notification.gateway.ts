import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { extractBearerToken, verifyAccessToken } from './jwt-auth.guard';
import { Notification } from './schemas/notification.schema';

type AuthenticatedSocket = Socket & { data: { userId: string } };

@WebSocketGateway({
  cors: { origin: '*' },
  path: '/notification-socket.io',
})
export class NotificationGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(NotificationGateway.name);

  afterInit(server: Server) {
    server.use((client, next) => {
      try {
        const token = this.getAccessToken(client);
        const claims = verifyAccessToken(token);
        const authenticated = client as AuthenticatedSocket;
        authenticated.data.userId = claims.sub as string;
        next();
      } catch {
        next(new Error('Unauthorized notification socket connection.'));
      }
    });
  }

  handleConnection(client: AuthenticatedSocket) {
    client.join(NotificationGateway.userRoom(client.data.userId));
    this.logger.log(`Client connected: ${client.id} (user ${client.data.userId})`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  notifyUser(userId: string, notification: Notification): void {
    this.server.to(NotificationGateway.userRoom(userId)).emit('notification.created', notification);
  }

  private static userRoom(userId: string): string {
    return `user:${userId}`;
  }

  private getAccessToken(client: Socket): string {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken) {
      return authToken;
    }
    return extractBearerToken(client.handshake.headers.authorization as string | undefined);
  }
}
