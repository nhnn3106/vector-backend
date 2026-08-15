import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';
import { LocationService } from './location.service';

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

  handleConnection(client: Socket) {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  // Mobile App (Driver) will emit this event to update location
  @SubscribeMessage('updateLocation')
  async handleUpdateLocation(
    @MessageBody() data: { driverId: number; longitude: number; latitude: number },
  ) {
    try {
      // 1. Update in Redis & DB
      await this.locationService.updateLocation(data.driverId, data.longitude, data.latitude);

      // 2. Broadcast to any client listening to this driver's tracking
      this.server.emit(`driverLocation:${data.driverId}`, {
        driverId: data.driverId,
        longitude: data.longitude,
        latitude: data.latitude,
        timestamp: new Date(),
      });
      
    } catch (error) {
      this.logger.error(`Error processing location update from driver ${data.driverId}`, error);
    }
  }
}
