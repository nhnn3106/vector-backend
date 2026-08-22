import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';

@WebSocketGateway({ cors: true })
export class DispatchGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  private logger: Logger = new Logger('DispatchGateway');

  // Map driverId to socketId (simple in-memory for this POC)
  private driverSockets: Map<string, string> = new Map();

  afterInit(server: Server) {
    this.logger.log('Dispatch WebSockets initialized');
  }

  handleConnection(client: Socket, ...args: any[]) {
    const driverId = client.handshake.query.driverId as string;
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
  }

  emitIncidentAlert(payload: any) {
    this.logger.log(`Broadcasting incident alert to all clients`);
    this.server.emit('incidentAlert', payload);
  }
}
