import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

export type OrderParticipants = {
  orderId: string;
  customerId: string;
  driverId?: string;
};

const SUPPORT_ROLES = new Set(['SUPER_ADMIN', 'DISPATCHER']);

/** Giai quyet khach hang / tai xe dang duoc gan cho mot don, va vai tro duoc phep tham gia phong chat. */
@Injectable()
export class OrderParticipantsService {
  private readonly logger = new Logger(OrderParticipantsService.name);

  async resolveParticipants(orderId: string): Promise<OrderParticipants> {
    const orderServiceUrl = process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
    let response: Response;
    try {
      response = await fetch(`${orderServiceUrl}/api/v1/orders/${encodeURIComponent(orderId)}`, {
        headers: this.internalHeaders(),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error: any) {
      this.logger.warn(`Could not reach order-service for order ${orderId}: ${error.message}`);
      throw new ServiceUnavailableException('Cannot verify order participants right now.');
    }

    if (response.status === 404) {
      throw new NotFoundException(`Order ${orderId} was not found.`);
    }
    if (!response.ok) {
      throw new ServiceUnavailableException('Cannot verify order participants right now.');
    }

    const payload = (await response.json()) as {
      data?: { id?: string; customerId?: string; histories?: Array<{ driverId?: string; createdAt?: string }> };
    };
    const order = payload.data;
    if (!order?.customerId) {
      throw new NotFoundException(`Order ${orderId} was not found.`);
    }

    const driverId = this.latestAssignedDriverId(order.histories ?? []);
    return { orderId, customerId: order.customerId, driverId };
  }

  /** Tai xe hien tai la nguoi co driverId khong rong gan nhat theo thoi gian tao history. */
  private latestAssignedDriverId(histories: Array<{ driverId?: string; createdAt?: string }>): string | undefined {
    const withDriver = histories.filter((h) => !!h.driverId);
    if (!withDriver.length) {
      return undefined;
    }
    withDriver.sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime());
    return withDriver[0].driverId;
  }

  /** Tai khoan DRIVER chi duoc xac nhan neu Fleet xac nhan ho dung la tai xe cua don (chinh minh). */
  async resolveDriverIdForUser(userId: string): Promise<string | undefined> {
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    try {
      const response = await fetch(`${fleetUrl}/api/v1/drivers/user/${encodeURIComponent(userId)}`, {
        headers: this.internalHeaders(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return undefined;
      }
      const payload = (await response.json()) as { id?: string; userId?: string; data?: { id?: string; userId?: string } };
      const driver = payload.data ?? payload;
      return driver.userId === userId ? driver.id : undefined;
    } catch (error: any) {
      this.logger.warn(`Could not resolve driver for user ${userId}: ${error.message}`);
      return undefined;
    }
  }

  async canAccessOrderRoom(
    user: { id: string; roles: string[] },
    participants: OrderParticipants,
  ): Promise<boolean> {
    const roles = user.roles.map((role) => role.replace(/^ROLE_/, ''));
    if (roles.some((role) => SUPPORT_ROLES.has(role))) {
      return true;
    }
    if (user.id === participants.customerId) {
      return true;
    }
    if (roles.includes('DRIVER') && participants.driverId) {
      const driverId = await this.resolveDriverIdForUser(user.id);
      return !!driverId && driverId === participants.driverId;
    }
    return false;
  }

  /**
   * Doi ben con lai trong hoi thoai de bao notification-service ai la nguoi nhan.
   * Tra ve userId cua IAM (khong phai fleet driverId) vi notification-service
   * tra device token theo userId.
   */
  async otherParticipant(participants: OrderParticipants, senderId: string): Promise<string | undefined> {
    if (senderId === participants.customerId) {
      return participants.driverId ? this.resolveUserIdForDriver(participants.driverId) : undefined;
    }
    return participants.customerId;
  }

  private async resolveUserIdForDriver(driverId: string): Promise<string | undefined> {
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    try {
      const response = await fetch(`${fleetUrl}/api/v1/drivers/${encodeURIComponent(driverId)}`, {
        headers: this.internalHeaders(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return undefined;
      }
      const payload = (await response.json()) as { userId?: string; data?: { userId?: string } };
      return payload.data?.userId ?? payload.userId;
    } catch (error: any) {
      this.logger.warn(`Could not resolve userId for driver ${driverId}: ${error.message}`);
      return undefined;
    }
  }

  private internalHeaders(): Record<string, string> {
    const key = process.env.INTERNAL_API_KEY;
    return key ? { 'X-Internal-Api-Key': key } : {};
  }
}
