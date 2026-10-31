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
import { IncidentParticipantsService } from './incident-participants.service';
import { CallError, CallService, userRoom } from './call.service';
import { ChatThread, SUPPORT_ADMINS_ROOM, isSupportUser, threadFromPayload, threadRoom } from './chat-thread';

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
    private readonly incidentParticipants: IncidentParticipantsService,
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
    if (isSupportUser(client.data.roles)) {
      // Admin nhận tin/cuộc gọi sự cố ở mọi trang admin, kể cả khi chưa mở hội thoại nào.
      void client.join(SUPPORT_ADMINS_ROOM);
    }
  }

  handleDisconnect(client: AuthenticatedSocket) {
    this.logger.log(`Client disconnected: ${client.id}`);
    this.callService.handleDisconnect(client);
  }

  @SubscribeMessage('join_room')
  async handleJoinRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { orderId?: string; incidentId?: string },
  ): Promise<{ joined: boolean; roomName?: string; closed?: boolean }> {
    const thread = threadFromPayload(data);
    if (!thread) {
      return { joined: false };
    }
    const roomName = threadRoom(thread);
    try {
      const access = await this.checkAccess(client, thread);
      if (!access.allowed) {
        this.logger.warn(`Rejected join_room ${roomName} for user ${client.data.userId}.`);
        return { joined: false };
      }
      await client.join(roomName);
      return { joined: true, roomName, closed: access.closed };
    } catch (error: any) {
      this.logger.warn(`join_room failed for ${roomName}: ${error.message}`);
      return { joined: false };
    }
  }

  @SubscribeMessage('send_message')
  async handleMessage(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { orderId?: string; incidentId?: string; content: string },
  ) {
    const thread = threadFromPayload(data);
    const roomName = thread ? threadRoom(thread) : undefined;
    if (!thread || !roomName || !data?.content?.trim() || !client.rooms.has(roomName)) {
      return { error: 'Not joined to this conversation.' };
    }
    if (thread.kind === 'INCIDENT') {
      // Sự cố có thể vừa được admin xác nhận xử lý xong sau khi đã vào phòng.
      const access = await this.checkAccess(client, thread).catch(() => ({ allowed: false, closed: true }));
      if (!access.allowed || access.closed) {
        return { error: 'CLOSED', message: 'Sự cố đã xử lý xong, không gửi thêm tin được.' };
      }
    }

    const senderRole = client.data.roles[0] ?? 'CUSTOMER';
    const savedMessage = await this.chatService.saveMessage({
      thread,
      senderId: client.data.userId,
      senderRole,
      content: data.content.trim(),
    });

    this.server.to(roomName).emit('receive_message', savedMessage);
    this.notifyAdmins(thread, savedMessage, client.data.roles);
    return savedMessage;
  }

  @SubscribeMessage('call_invite')
  async handleCallInvite(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { orderId?: string; incidentId?: string },
  ) {
    const thread = threadFromPayload(data);
    if (!thread) {
      return { error: 'NOT_FOUND', message: 'Thiếu mã đơn hoặc mã sự cố.' };
    }
    try {
      return await this.callService.invite(client, thread);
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

  /**
   * Tài xế nhắn trong hội thoại sự cố: báo mọi admin đang mở web (kể cả admin
   * chưa mở hội thoại đó) để trang sự cố chấm "tin mới".
   */
  private notifyAdmins(thread: ChatThread, message: unknown, senderRoles: string[]) {
    if (thread.kind !== 'INCIDENT' || isSupportUser(senderRoles)) return;
    this.server.to(SUPPORT_ADMINS_ROOM).emit('incident_message', { incidentId: thread.id, message });
  }

  private async checkAccess(
    client: AuthenticatedSocket,
    thread: ChatThread,
  ): Promise<{ allowed: boolean; closed: boolean }> {
    const user = { id: client.data.userId, roles: client.data.roles };
    if (thread.kind === 'ORDER') {
      const participants = await this.orderParticipants.resolveParticipants(thread.id);
      return { allowed: await this.orderParticipants.canAccessOrderRoom(user, participants), closed: participants.closed };
    }
    const participants = await this.incidentParticipants.resolve(thread.id);
    return { allowed: this.incidentParticipants.canAccess(user, participants), closed: participants.closed };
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
