import { Injectable, Logger } from '@nestjs/common';

/** Tra userId (tài khoản IAM) của một tài xế theo driverId của fleet-service, có cache. */
@Injectable()
export class DriverDirectory {
  private readonly logger = new Logger(DriverDirectory.name);
  private readonly driverUserIdCache = new Map<string, string>();

  async resolveDriverUserId(driverId: string): Promise<string | undefined> {
    const cached = this.driverUserIdCache.get(driverId);
    if (cached) {
      return cached;
    }
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    try {
      const response = await fetch(`${fleetUrl}/api/v1/drivers/${encodeURIComponent(driverId)}`, {
        headers: process.env.INTERNAL_API_KEY ? { 'X-Internal-Api-Key': process.env.INTERNAL_API_KEY } : {},
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return undefined;
      }
      const payload = (await response.json()) as { userId?: string; data?: { userId?: string } };
      const userId = payload.data?.userId ?? payload.userId;
      if (userId) {
        this.driverUserIdCache.set(driverId, userId);
      }
      return userId;
    } catch (error: any) {
      this.logger.warn(`Could not resolve driver ${driverId}: ${error.message}`);
      return undefined;
    }
  }
}
