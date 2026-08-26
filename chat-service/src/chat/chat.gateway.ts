import {
  WebSocketGateway,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { ChatService } from './chat.service';

@WebSocketGateway({
  cors: { origin: '*' },
  path: '/chat-socket.io'
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  constructor(private readonly chatService: ChatService) {}

  handleConnection(client: Socket) {
    console.log(`Client connected: ${client.id}`);
    // Extract JWT from headers/query, verify, and attach user info to client
    // client.data.userId = 'extracted_user_id';
  }

  handleDisconnect(client: Socket) {
    console.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('join_room')
  handleJoinRoom(@ConnectedSocket() client: Socket, @MessageBody() data: { orderId: string }) {
    const roomName = `order_${data.orderId}`;
    client.join(roomName);
    console.log(`Client ${client.id} joined room ${roomName}`);
    return { event: 'joinedRoom', data: roomName };
  }

  @SubscribeMessage('send_message')
  async handleMessage(@ConnectedSocket() client: Socket, @MessageBody() data: { orderId: string; senderId: string; message: string }) {
    const roomName = `order_${data.orderId}`;
    
    // Save to DB
    const savedMsg = await this.chatService.saveMessage(data.orderId, data.senderId, data.message);
    
    // Broadcast to room
    this.server.to(roomName).emit('receive_message', savedMsg);
    
    return savedMsg;
  }
}
