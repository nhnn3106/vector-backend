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
import { CallError, CallService, userRoom } from './call.service';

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
    private readonly callService: CallService,
  ) {}

  afterInit(server: Server) {
    this.callService.bindServer(server);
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

  handleConnection(client: AuthenticatedSocket) {
    this.logger.log(`Client connected: ${client.id}`);
    // Phòng riêng theo người dùng để đổ chuông cuộc gọi tới dù họ chưa mở khung chat của đơn.
    void client.join(userRoom(client.data.userId));
  }

  handleDisconnect(client: AuthenticatedSocket) {
    this.logger.log(`Client disconnected: ${client.id}`);
    this.callService.handleDisconnect(client);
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

  @SubscribeMessage('call_invite')
  async handleCallInvite(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { orderId: string },
  ) {
    if (!data?.orderId) {
      return { error: 'NOT_FOUND', message: 'Thiếu mã đơn.' };
    }
    try {
      return await this.callService.invite(client, data.orderId);
    } catch (error) {
      return this.callError(error);
    }
  }

  @SubscribeMessage('call_accept')
  handleCallAccept(@ConnectedSocket() client: AuthenticatedSocket, @MessageBody() data: { callId: string }) {
    try {
      return this.callService.accept(client, data?.callId);
    } catch (error) {
      return this.callError(error);
    }
  }

  @SubscribeMessage('call_reject')
  handleCallReject(@ConnectedSocket() client: AuthenticatedSocket, @MessageBody() data: { callId: string }) {
    this.callService.reject(client, data?.callId);
    return { ok: true };
  }

  @SubscribeMessage('call_hangup')
  handleCallHangup(@ConnectedSocket() client: AuthenticatedSocket, @MessageBody() data: { callId: string }) {
    this.callService.hangup(client, data?.callId);
    return { ok: true };
  }

  @SubscribeMessage('call_signal')
  handleCallSignal(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { callId: string; signal: unknown },
  ) {
    return { ok: this.callService.relaySignal(client, data?.callId, data?.signal) };
  }

  private callError(error: unknown) {
    if (error instanceof CallError) {
      return { error: error.code, message: error.message };
    }
    this.logger.warn(`Call handler failed: ${(error as Error)?.message}`);
    return { error: 'UNAVAILABLE', message: 'Không thực hiện được cuộc gọi lúc này.' };
  }

  private getAccessToken(client: Socket): string {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken) {
      return authToken;
    }
    return extractBearerToken(client.handshake.headers.authorization as string | undefined);
  }
}
