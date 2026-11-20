import { Injectable } from '@nestjs/common';
import { NotificationHandler } from './notification-handler';
import { DriverNotifier } from './driver-notifier.service';

@Injectable()
export class ManifestCompletedHandler implements NotificationHandler {
  readonly routingKeys = ['manifest.completed'] as const;

  constructor(private readonly driverNotifier: DriverNotifier) {}

  async handle(payload: any): Promise<void> {
    await this.driverNotifier.notifyDriver(payload.driverId, {
      title: 'Chuyến hàng hoàn thành',
      body: 'Chuyến hàng của bạn đã hoàn thành.',
      type: 'MANIFEST_COMPLETED',
      data: { manifestId: payload.manifestId },
    });
  }
}
