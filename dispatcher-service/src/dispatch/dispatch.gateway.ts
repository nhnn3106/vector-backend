import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Inject, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Redis from 'ioredis';
import { DriverManifestListCache } from './driver-manifest-list.cache';
import { ManifestStatus } from '../entities/statuses';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
  /** Id cua Session (iam-service) gan voi token - xem revoked:sid:* ben duoi. */
  sid?: string;
};

type AuthenticatedSocket = Socket & {
  data: {
    driverId?: string;
    sid?: string;
    /** Id người dùng IAM (claim sub) — cũng là ManifestStop.businessUserId của doanh nghiệp. */
    userId?: string;
    roles?: string[];
  };
};

/** orderId (đơn cha hoặc kiện) -> id người dùng IAM của doanh nghiệp đặt đơn. */
export type OrderOwnerMap = ReadonlyMap<string, string | null | undefined>;

export type IncidentAlertPayload = {
  title: string;
  message: string;
  incidentId?: string;
  type?: string;
};

/** Cung mot key/channel voi AuthServiceImpl.revokeAllSessions (iam-service). */
const REVOKED_SESSION_PREFIX = 'revoked:sid:';
const SESSION_REVOKED_CHANNEL = 'session:revoked';

/** Room của back-office (SUPER_ADMIN) — được xem cảnh báo của mọi đơn. */
const STAFF_ROOM = 'staff';
const STAFF_ROLES = ['SUPER_ADMIN', 'ROLE_SUPER_ADMIN'];
const BUSINESS_ROLES = ['BUSINESS', 'ROLE_BUSINESS'];

@WebSocketGateway({ cors: true })
export class DispatchGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit
{
  @WebSocketServer() server: Server;
  private logger: Logger = new Logger('DispatchGateway');

  constructor(
    @Inject('REDIS_CLIENT') private readonly redisClient: Redis,
    @Optional() private readonly manifestListCache?: DriverManifestListCache,
  ) {}

  /**
   * Token bi thu hoi (dang nhap o thiet bi khac, doi mat khau, ...) van co the
   * dang giu 1 socket dispatch dang mo. Subscribe kenh nay de ngat ngay lap
   * tuc thay vi cho tai xe mat offer/cap nhat ma khong biet vi sao.
   */
  onModuleInit() {
    const subscriber = this.redisClient.duplicate();
    void subscriber.subscribe(SESSION_REVOKED_CHANNEL).catch((error) => {
      this.logger.error(
        `Khong subscribe duoc kenh ${SESSION_REVOKED_CHANNEL}`,
        error,
      );
    });
    subscriber.on('message', (_channel, revokedSessionId) => {
      for (const client of this.server.sockets.sockets.values()) {
        const authenticatedClient = client as AuthenticatedSocket;
        if (authenticatedClient.data.sid === revokedSessionId) {
          this.logger.warn(
            `Ngat socket ${client.id}: session ${revokedSessionId} da bi thu hoi.`,
          );
          client.disconnect(true);
        }
      }
    });
  }

  afterInit(server: Server) {
    this.logger.log('Dispatch WebSockets initialized');
    server.use(async (client, next) => {
      try {
        const claims = this.verifyToken(this.getAccessToken(client));
        if (
          claims.sid &&
          (await this.redisClient.get(REVOKED_SESSION_PREFIX + claims.sid))
        ) {
          throw new Error('Session revoked.');
        }
        (client as AuthenticatedSocket).data.sid = claims.sid;
        (client as AuthenticatedSocket).data.userId = claims.sub;
        (client as AuthenticatedSocket).data.roles = Array.isArray(claims.roles)
          ? claims.roles
          : [];
        const requestedDriverId = client.handshake.query.driverId;
        if (typeof requestedDriverId === 'string' && requestedDriverId) {
          if (!this.hasDriverRole(claims.roles)) {
            throw new Error(
              'Only driver accounts can register a driver socket.',
            );
          }

          const driver = await this.resolveDriver(claims.sub);
          if (driver.id !== requestedDriverId) {
            throw new Error('Driver identity does not match the access token.');
          }
          (client as AuthenticatedSocket).data.driverId = driver.id;
        }
        next();
      } catch {
        next(new Error('Unauthorized dispatch socket connection.'));
      }
    });
  }

  /**
   * Socket chỉ nhận sự kiện của room mình vào: tài xế -> driver:<id>, back-office
   * -> staff, doanh nghiệp -> business:<userId>. Socket không thuộc room nào
   * (vd tài khoản tài xế mở web không kèm driverId) không nhận cảnh báo nào.
   */
  handleConnection(client: AuthenticatedSocket, ...args: any[]) {
    const { driverId, userId } = client.data;
    const roles: string[] = client.data.roles ?? [];
    const rooms: string[] = [];
    if (driverId) {
      rooms.push(this.driverRoom(driverId));
    }
    if (roles.some((role) => STAFF_ROLES.includes(role))) {
      rooms.push(STAFF_ROOM);
    }
    if (userId && roles.some((role) => BUSINESS_ROLES.includes(role))) {
      rooms.push(this.businessRoom(userId));
    }
    if (rooms.length) {
      void client.join(rooms);
    }
    this.logger.log(
      `Client connected: ${client.id} - rooms: ${rooms.join(', ') || '(none)'}`,
    );
  }

  handleDisconnect(client: Socket) {
    // socket.io tự rời mọi room khi ngắt; các socket khác của cùng tài xế vẫn ở lại.
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  /**
   * Một tài xế có thể có nhiều socket cùng lúc (điện thoại + driver-simulator
   * dùng simulator-token, hoặc socket cũ chưa kịp ngắt khi app kết nối lại).
   * Trước đây map driverId -> MỘT socketId nên thiết bị kết nối sau giành hết
   * offer của thiết bị kia, và khi nó ngắt thì xoá luôn tài xế khỏi map dù
   * thiết bị kia còn kết nối. Room gửi tới tất cả socket của tài xế.
   */
  private driverRoom(driverId: string): string {
    return `driver:${driverId}`;
  }

  private businessRoom(userId: string): string {
    return `business:${userId}`;
  }

  /**
   * Gom orderIds theo doanh nghiệp chủ đơn để mỗi doanh nghiệp chỉ thấy id đơn
   * của chính mình. Đơn không rõ chủ thì chỉ back-office thấy.
   */
  private groupOrderIdsByBusiness(
    orderIds: string[],
    owners: OrderOwnerMap,
  ): Map<string, string[]> {
    const byBusiness = new Map<string, string[]>();
    for (const orderId of orderIds) {
      const businessUserId = owners.get(orderId);
      if (!businessUserId) continue;
      const ownOrderIds = byBusiness.get(businessUserId) ?? [];
      if (!ownOrderIds.includes(orderId)) ownOrderIds.push(orderId);
      byBusiness.set(businessUserId, ownOrderIds);
    }
    return byBusiness;
  }

  /** Số socket đang kết nối của tài xế; 0 = không gửi được gì. */
  private connectedSocketCount(driverId: string): number {
    return (
      this.server.sockets.adapter.rooms.get(this.driverRoom(driverId))?.size ??
      0
    );
  }

  private emitToDriver(driverId: string, event: string, payload: any): number {
    // Mọi sự kiện gửi tài xế đều đi sau một thay đổi chuyến của họ: bỏ đệm
    // GET /manifests để lần tải lại (app tải ngay khi nhận sự kiện) thấy dữ liệu mới.
    void this.manifestListCache?.invalidate(driverId);
    const count = this.connectedSocketCount(driverId);
    if (count > 0) {
      this.server.to(this.driverRoom(driverId)).emit(event, payload);
    }
    return count;
  }

  emitManifestOffered(driverId: string, payload: any) {
    const count = this.emitToDriver(driverId, 'manifest.offered', payload);
    if (count > 0) {
      this.logger.log(
        `Emitted manifest.offered to driver ${driverId} (${count} socket)`,
      );
    } else {
      this.logger.warn(
        `Driver ${driverId} is not connected to DispatchGateway`,
      );
    }
    // Also broadcast to admin monitoring
    this.server.emit('manifest.created', payload);
  }

  emitManifestAccepted(driverId: string, payload: any) {
    this.emitToDriver(driverId, 'manifest.accepted', payload);
    this.server.emit('manifest.status_changed', {
      ...payload,
      status: ManifestStatus.ASSIGNED,
    });
  }

  emitManifestRejected(driverId: string, payload: any) {
    this.emitToDriver(driverId, 'manifest.rejected', payload);
    this.server.emit('manifest.status_changed', {
      ...payload,
      status: ManifestStatus.REJECTED,
    });
  }

  emitManifestAddonOffered(driverId: string, payload: any) {
    const count = this.emitToDriver(
      driverId,
      'manifest.addon.offered',
      payload,
    );
    if (count > 0) {
      this.logger.log(
        `Emitted manifest.addon.offered to driver ${driverId} (${count} socket)`,
      );
    } else {
      this.logger.warn(
        `Driver ${driverId} is not connected to DispatchGateway for add-on offer`,
      );
    }
  }

  emitManifestAddonResolved(
    driverId: string,
    event:
      | 'manifest.addon.accepted'
      | 'manifest.addon.rejected'
      | 'manifest.addon.expired'
      | 'manifest.addon.superseded',
    payload: any,
  ) {
    this.emitToDriver(driverId, event, payload);
  }

  /**
   * Back-office nhận đủ danh sách đơn; mỗi doanh nghiệp chỉ nhận bản đã lọc còn
   * đơn của mình (dashboard so với đơn đang xem). Trước đây server.emit phát
   * tới mọi socket nên doanh nghiệp thấy cả id đơn/tài xế của doanh nghiệp khác.
   */
  emitManualInterventionRequired(
    payload: {
      orderIds: string[];
      reason: string;
      zoneId?: string;
      timestamp?: string;
    },
    owners: OrderOwnerMap = new Map(),
  ) {
    this.logger.warn(
      `[DispatchGateway] Manual intervention required for orders: ${payload.orderIds.join(', ')}`,
    );
    const event = {
      ...payload,
      timestamp: payload.timestamp || new Date().toISOString(),
    };
    this.server
      .to(STAFF_ROOM)
      .emit('dispatcher.manual_intervention_required', event);
    for (const [businessUserId, orderIds] of this.groupOrderIdsByBusiness(
      event.orderIds,
      owners,
    )) {
      this.server
        .to(this.businessRoom(businessUserId))
        .emit('dispatcher.manual_intervention_required', {
          ...event,
          orderIds,
        });
    }
  }

  /**
   * Chuyến chưa có tài xế đổi tuyến: chỉ back-office theo dõi. Manifest đầy đủ
   * có tên/SĐT/địa chỉ người nhận của nhiều doanh nghiệp, và app tài xế lẫn
   * driver-simulator đều thay chuyến hiện tại bằng mọi manifest.updated nhận được.
   */
  emitManifestUpdatedToStaff(payload: any) {
    this.server.to(STAFF_ROOM).emit('manifest.updated', payload);
  }

  emitBatchAccumulating(payload: {
    batchId: string;
    windowClosesAt: string;
    accumulatedOrders: number;
  }) {
    this.server.to(STAFF_ROOM).emit('dispatch:batch_accumulating', payload);
  }

  emitBatchDispatching(payload: {
    batchId: string;
    totalOrders: number;
    totalVehicles: number | null;
  }) {
    this.server.to(STAFF_ROOM).emit('dispatch:batch_dispatching', payload);
  }

  emitBatchCompleted(payload: {
    batchId: string;
    manifestsCreated: number;
    ordersDispatched: number;
    unassignedCount: number;
    durationMs: number;
  }) {
    this.server.to(STAFF_ROOM).emit('dispatch:batch_completed', payload);
  }

  emitManifestUpdated(driverId: string, payload: any) {
    this.emitToDriver(driverId, 'manifest.updated', payload);
  }

  /**
   * Back-office nhận bản đầy đủ (id tài xế + mô tả tài xế tự gõ). Doanh nghiệp
   * có đơn trên chuyến của tài xế đó chỉ nhận thông báo chung kèm id đơn của
   * mình — không kèm mô tả tự do của tài xế hay số đơn của doanh nghiệp khác.
   */
  emitIncidentAlert(
    payload: IncidentAlertPayload,
    owners: OrderOwnerMap = new Map(),
  ) {
    this.server.to(STAFF_ROOM).emit('incidentAlert', payload);
    const byBusiness = this.groupOrderIdsByBusiness([...owners.keys()], owners);
    for (const [businessUserId, orderIds] of byBusiness) {
      this.server.to(this.businessRoom(businessUserId)).emit('incidentAlert', {
        title: payload.title,
        message:
          payload.type === 'ACCIDENT'
            ? 'Tài xế đang chở đơn của bạn gặp tai nạn — hệ thống đang điều phối lại cho tài xế khác.'
            : 'Tài xế đang chở đơn của bạn báo sự cố — điều phối viên đang xử lý.',
        incidentId: payload.incidentId,
        type: payload.type,
        orderIds,
      });
    }
    this.logger.log(
      `Emitted incident alert to staff + ${byBusiness.size} business(es)`,
    );
  }

  /** Pushes the "are you OK?" prompt to a single driver's socket — this one must never go to every client. */
  /** fleet-service tự đổi trạng thái tài xế (vd. tắt nhận chuyến vì mất GPS). */
  emitDriverStatusChanged(
    driverId: string,
    payload: { previousStatus?: string; newStatus: string; reason?: string },
  ) {
    const count = this.emitToDriver(driverId, 'driver.status.changed', payload);
    this.logger.log(
      `Emitted driver.status.changed ${payload.newStatus} (${payload.reason ?? '-'}) to driver ${driverId} (${count} socket)`,
    );
    return count;
  }

  emitAccidentCheckRequired(driverId: string, payload: any) {
    const count = this.emitToDriver(
      driverId,
      'accident.check_required',
      payload,
    );
    if (count > 0) {
      this.logger.warn(
        `Emitted accident.check_required to driver ${driverId} (${count} socket)`,
      );
    } else {
      this.logger.warn(
        `Driver ${driverId} is not connected to DispatchGateway for accident.check_required`,
      );
    }
  }

  private getAccessToken(client: Socket): string {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken) {
      return authToken;
    }

    const authorization = client.handshake.headers.authorization;
    if (authorization?.startsWith('Bearer ')) {
      return authorization.slice(7);
    }

    throw new Error('Missing access token.');
  }

  private verifyToken(
    token: string,
  ): Required<Pick<JwtClaims, 'sub'>> & JwtClaims {
    const [encodedHeader, encodedClaims, encodedSignature, ...extra] =
      token.split('.');
    if (!encodedHeader || !encodedClaims || !encodedSignature || extra.length) {
      throw new Error('Malformed access token.');
    }

    let header: { alg?: string };
    let claims: JwtClaims;
    try {
      header = JSON.parse(
        Buffer.from(encodedHeader, 'base64url').toString('utf8'),
      );
      claims = JSON.parse(
        Buffer.from(encodedClaims, 'base64url').toString('utf8'),
      );
    } catch {
      throw new Error('Malformed access token.');
    }

    const algorithms: Record<string, string> = {
      HS256: 'sha256',
      HS384: 'sha384',
      HS512: 'sha512',
    };
    const digest = header.alg ? algorithms[header.alg] : undefined;
    const secret = process.env.JWT_SECRET;
    if (!digest || !secret || !claims.sub || typeof claims.exp !== 'number') {
      throw new Error('Invalid access token.');
    }

    const expected = createHmac(digest, secret)
      .update(`${encodedHeader}.${encodedClaims}`)
      .digest();
    const actual = Buffer.from(encodedSignature, 'base64url');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new Error('Invalid access token signature.');
    }
    if (claims.exp * 1000 <= Date.now()) {
      throw new Error('Access token has expired.');
    }

    return claims as Required<Pick<JwtClaims, 'sub'>> & JwtClaims;
  }

  private async resolveDriver(
    userId: string,
  ): Promise<{ id: string; userId: string }> {
    const fleetUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
    const internalApiKey = process.env.INTERNAL_API_KEY;
    const response = await fetch(
      `${fleetUrl}/api/v1/drivers/user/${encodeURIComponent(userId)}`,
      {
        // Fleet requires authentication; this is a service-to-service call.
        headers: internalApiKey ? { 'X-Internal-Api-Key': internalApiKey } : {},
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) {
      throw new Error('Could not verify the authenticated driver.');
    }

    const payload = (await response.json()) as {
      id?: string;
      userId?: string;
      data?: { id?: string; userId?: string };
    };
    const driver = payload.data ?? payload;
    if (!driver.id || driver.userId !== userId) {
      throw new Error('Driver identity mismatch.');
    }

    return { id: driver.id, userId: driver.userId };
  }

  private hasDriverRole(roles?: string[]): boolean {
    return (
      Array.isArray(roles) &&
      roles.some((role) => role === 'DRIVER' || role === 'ROLE_DRIVER')
    );
  }
}
