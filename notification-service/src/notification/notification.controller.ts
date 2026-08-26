import { Controller, Logger } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { FirebaseService } from '../firebase/firebase.service';

@Controller()
export class NotificationController {
  private readonly logger = new Logger(NotificationController.name);

  constructor(private readonly firebaseService: FirebaseService) {}

  @EventPattern('order_created')
  async handleOrderCreated(@Payload() data: any) {
    this.logger.log(`Received order_created event: ${JSON.stringify(data)}`);
    // Example: send a push to the customer or driver
    const token = data.deviceToken || 'mock_token';
    await this.firebaseService.sendPushNotification(
      token,
      'Order Created',
      `Your order ${data.orderId || ''} has been created successfully.`
    );
  }

  @EventPattern('driver_arrived')
  async handleDriverArrived(@Payload() data: any) {
    this.logger.log(`Received driver_arrived event: ${JSON.stringify(data)}`);
    const token = data.customerToken || 'mock_token';
    await this.firebaseService.sendPushNotification(
      token,
      'Driver Arrived',
      `Your driver is waiting outside!`
    );
  }
}
