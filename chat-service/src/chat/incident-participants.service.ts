import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { incidentCode, isSupportUser } from './chat-thread';
import { OrderParticipantsService } from './order-participants.service';

export type IncidentParticipants = {
  incidentId: string;
  /** "INC-xxxxxx" — tên hội thoại hiện cho tài xế và trên dòng nhật ký cuộc gọi. */
  incidentCode: string;
  driverId: string;
  /** userId IAM của tài xế của sự cố (người nhận push khi admin nhắn/gọi). */
  driverUserId?: string;
  driverName?: string;
  /** Sự cố đã xử lý xong: hội thoại chỉ còn để đọc lại. */
  closed: boolean;
};

/** Ai được vào hội thoại của một sự cố: đúng tài xế của sự cố và mọi SUPER_ADMIN. */
@Injectable()
export class IncidentParticipantsService {
  private readonly logger = new Logger(IncidentParticipantsService.name);

  constructor(private readonly orderParticipants: OrderParticipantsService) {}

  async resolve(incidentId: string): Promise<IncidentParticipants> {
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    let response: Response;
    try {
      response = await fetch(`${fleetUrl}/api/v1/incidents/${encodeURIComponent(incidentId)}`, {
        headers: this.orderParticipants.internalHeaders(),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error: any) {
      this.logger.warn(`Could not reach fleet-service for incident ${incidentId}: ${error.message}`);
      throw new ServiceUnavailableException('Cannot verify incident participants right now.');
    }
    if (response.status === 404 || response.status === 400) {
      throw new NotFoundException(`Incident ${incidentId} was not found.`);
    }
    if (!response.ok) {
      throw new ServiceUnavailableException('Cannot verify incident participants right now.');
    }

    type IncidentPayload = { id?: string; driverId?: string; driverName?: string; status?: string };
    const payload = (await response.json()) as IncidentPayload & { data?: IncidentPayload };
    const incident = payload.data ?? payload;
    if (!incident?.id || !incident.driverId) {
      throw new NotFoundException(`Incident ${incidentId} was not found.`);
    }

    return {
      incidentId: incident.id,
      incidentCode: incidentCode(incident.id),
      driverId: incident.driverId,
      driverUserId: await this.orderParticipants.resolveUserIdForDriver(incident.driverId),
      driverName: incident.driverName,
      closed: incident.status === 'RESOLVED',
    };
  }

  canAccess(user: { id: string; roles: string[] }, participants: IncidentParticipants): boolean {
    return isSupportUser(user.roles) || (!!participants.driverUserId && user.id === participants.driverUserId);
  }
}
