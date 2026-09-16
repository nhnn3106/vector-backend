import {
  WebSocketGateway,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { ChatService } from './chat.service';
import { OrderParticipantsService } from './order-participants.service';
import { extractBearerToken, verifyAccessToken } from './jwt-auth.guard';

type AuthenticatedSocket = Socket & {
  data: { userId: string; roles: string[] };
};

@WebSocketGateway({
  cors: { origin: '*' },
  path: '/chat-socket.io',
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(ChatGateway.name);

  constructor(
    private readonly chatService: ChatService,
    private readonly orderParticipants: OrderParticipantsService,
  ) {}

  afterInit(server: Server) {
    server.use((client, next) => {
      try {
        const token = this.getAccessToken(client);
        const claims = verifyAccessToken(token);
        const authenticated = client as AuthenticatedSocket;
        authenticated.data.userId = claims.sub as string;
        authenticated.data.roles = claims.roles ?? [];
        next();
      } catch {
        next(new Error('Unauthorized chat socket connection.'));
      }
    });
  }

  handleConnection(client: Socket) {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('join_room')
  async handleJoinRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { orderId: string },
  ): Promise<{ joined: boolean; roomName?: string }> {
    if (!data?.orderId) {
      return { joined: false };
    }
    const roomName = `order_${data.orderId}`;
    try {
      const participants = await this.orderParticipants.resolveParticipants(data.orderId);
      const allowed = await this.orderParticipants.canAccessOrderRoom(
        { id: client.data.userId, roles: client.data.roles },
        participants,
      );
      if (!allowed) {
        this.logger.warn(`Rejected join_room ${roomName} for user ${client.data.userId}.`);
        return { joined: false };
      }
      await client.join(roomName);
      return { joined: true, roomName };
    } catch (error: any) {
      this.logger.warn(`join_room failed for order ${data.orderId}: ${error.message}`);
      return { joined: false };
    }
  }

  @SubscribeMessage('send_message')
  async handleMessage(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { orderId: string; content: string },
  ) {
    const roomName = `order_${data.orderId}`;
    if (!data?.orderId || !data?.content?.trim() || !client.rooms.has(roomName)) {
      return { error: 'Not joined to this order room.' };
    }

    const senderRole = client.data.roles[0] ?? 'CUSTOMER';
    const savedMessage = await this.chatService.saveMessage({
      orderId: data.orderId,
      senderId: client.data.userId,
      senderRole,
      content: data.content.trim(),
    });

    this.server.to(roomName).emit('receive_message', savedMessage);
    return savedMessage;
  }

  private getAccessToken(client: Socket): string {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken) {
      return authToken;
    }
    return extractBearerToken(client.handshake.headers.authorization as string | undefined);
  }
}
