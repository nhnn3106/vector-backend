import { Injectable, Logger } from '@nestjs/common';
import { NotificationService } from '../notification.service';
import { NotificationGateway } from '../notification.gateway';
import { DriverDirectory } from '../driver-directory.service';
import type { PushOptions } from '../../push/expo-push.service';

export type DriverNotificationContent = {
  title: string;
  body: string;
  type: string;
  data?: Record<string, unknown>;
  push?: PushOptions;
};

/** Gửi thông báo cho tài xế theo driverId (tra userId qua DriverDirectory). Dùng chung cho các handler về tài xế. */
@Injectable()
export class DriverNotifier {
  private readonly logger = new Logger(DriverNotifier.name);

  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
    private readonly driverDirectory: DriverDirectory,
  ) {}

  async notifyDriver(driverId: string | undefined, content: DriverNotificationContent): Promise<void> {
    if (!driverId) {
      return;
    }
    const userId = await this.driverDirectory.resolveDriverUserId(driverId);
    if (!userId) {
      this.logger.warn(`Could not resolve userId for driver ${driverId}.`);
      return;
    }
    const notification = await this.notificationService.createAndNotify({ userId, ...content });
    this.notificationGateway.notifyUser(userId, notification);
  }
}
