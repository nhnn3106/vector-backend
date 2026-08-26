import { Injectable, Logger, Inject } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LocationService } from './location.service';
import { ClientProxy } from '@nestjs/microservices';

@Injectable()
export class LocationCron {
  private readonly logger = new Logger(LocationCron.name);
  
  // Timeout threshold: 60 seconds (for testing, easily adjustable)
  private readonly TIMEOUT_MS = 60 * 1000;

  constructor(
    private readonly locationService: LocationService,
    @Inject('RABBITMQ_SERVICE') private readonly rabbitClient: ClientProxy,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async handleDriverTimeout() {
    try {
      const driversLastSeen = await this.locationService.getAllDriversLastSeen();
      const now = Date.now();

      for (const [driverId, timestampStr] of Object.entries(driversLastSeen)) {
        const lastSeen = parseInt(timestampStr, 10);
        if (now - lastSeen > this.TIMEOUT_MS) {
          this.logger.warn(`Driver ${driverId} timed out. Last seen: ${new Date(lastSeen).toISOString()}`);
          
          // Emit event to RabbitMQ
          this.rabbitClient.emit('driver.connection.lost', {
            driverId,
            timestamp: new Date().toISOString(),
          });

          // Remove both the heartbeat and GEO point. Keeping only the GEO
          // member would make an offline driver appear dispatchable forever.
          await this.locationService.removeDriverCurrentLocation(driverId);
        }
      }
    } catch (error) {
      this.logger.error('Error checking driver timeouts', error);
    }
  }
}
