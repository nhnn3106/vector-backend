import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { contactableDriverIds, isOrderClosed } from './order-contact';

export type OrderParticipants = {
  orderId: string;
  orderCode?: string;
  customerId: string;
  /** Tên người gửi trên đơn — tên hiển thị khi doanh nghiệp gọi thoại cho tài xế (không dùng senderLabel: alias sổ địa chỉ là dữ liệu riêng của doanh nghiệp). */
  senderName?: string;
  /**
   * Fleet driverId của các tài xế còn giữ kiện chưa chốt của đơn (một đơn có
   * thể tách kiện cho nhiều tài xế). Rỗng khi đơn đã kết thúc — xem order-contact.ts.
   */
  driverIds: string[];
  /** Đơn đã giao xong / hoàn / huỷ: hội thoại chỉ còn để đọc lại. */
  closed: boolean;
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
      data?: {
        id?: string;
        orderCode?: string;
        customerId?: string;
        status?: string;
        contact?: { senderName?: string };
        shipmentUnits?: Array<{ driverId?: string; status?: string }>;
        histories?: Array<{ driverId?: string; createdAt?: string }>;
      };
    };
    const order = payload.data;
    if (!order?.customerId) {
      throw new NotFoundException(`Order ${orderId} was not found.`);
    }

    return {
      orderId,
      orderCode: order.orderCode,
      customerId: order.customerId,
      senderName: order.contact?.senderName,
      driverIds: contactableDriverIds(order),
      closed: isOrderClosed(order),
    };
  }

  /** Tai khoan DRIVER chi duoc xac nhan neu Fleet xac nhan ho dung la tai xe cua don (chinh minh). */
  async resolveDriverIdForUser(userId: string): Promise<string | undefined> {
    return (await this.resolveDriverForUser(userId))?.id;
  }

  /** Ho so fleet cua tai khoan DRIVER: driverId de doi chieu voi don, fullName de hien khi tai xe goi thoai. */
  async resolveDriverForUser(userId: string): Promise<{ id: string; fullName?: string } | undefined> {
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    try {
      const response = await fetch(`${fleetUrl}/api/v1/drivers/user/${encodeURIComponent(userId)}`, {
        headers: this.internalHeaders(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return undefined;
      }
      type DriverPayload = { id?: string; userId?: string; fullName?: string };
      const payload = (await response.json()) as DriverPayload & { data?: DriverPayload };
      const driver = payload.data ?? payload;
      return driver.userId === userId && driver.id ? { id: driver.id, fullName: driver.fullName } : undefined;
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
    if (roles.includes('DRIVER') && participants.driverIds.length) {
      const driverId = await this.resolveDriverIdForUser(user.id);
      return !!driverId && participants.driverIds.includes(driverId);
    }
    return false;
  }

  /**
   * Được gửi tin mới không (khác với đọc lại lịch sử): doanh nghiệp chỉ nhắn khi
   * còn tài xế trả lời được; tài xế phải còn giữ kiện; điều phối viên luôn được.
   */
  async canSendMessage(user: { id: string; roles: string[] }, participants: OrderParticipants): Promise<boolean> {
    const roles = user.roles.map((role) => role.replace(/^ROLE_/, ''));
    if (roles.some((role) => SUPPORT_ROLES.has(role))) {
      return true;
    }
    if (user.id === participants.customerId) {
      return participants.driverIds.length > 0;
    }
    return this.canAccessOrderRoom(user, participants);
  }

  /**
   * Nhung nguoi con lai trong hoi thoai de bao notification-service ai la nguoi nhan.
   * Tra ve userId cua IAM (khong phai fleet driverId) vi notification-service
   * tra device token theo userId. Doanh nghiep nhan thi bao cho moi tai xe cua don.
   */
  async otherParticipants(participants: OrderParticipants, senderId: string): Promise<string[]> {
    if (senderId === participants.customerId) {
      return this.driverUserIds(participants);
    }
    return [participants.customerId];
  }

  /** userId IAM cua moi tai xe dang giu kien cua don. */
  async driverUserIds(participants: OrderParticipants): Promise<string[]> {
    const userIds = await Promise.all(participants.driverIds.map((id) => this.resolveUserIdForDriver(id)));
    return [...new Set(userIds.filter((id): id is string => !!id))];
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
