import { enqueueAssignmentEvents } from './assignment-event-outbox';
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThanOrEqual, MoreThan, Raw, Repository, EntityManager } from 'typeorm';
import {
  DEFAULT_RECOVERY_BATCH_OPTIONS,
  parentIdOf,
  RecoveryAttemptMeta,
  selectRecoveryBatch,
} from './recovery-batch';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import {
  ManifestStatus,
  StopStatus,
  OrderDispatchStatus,
  AddonOfferStatus,
  LIVE_MANIFEST_STATUSES,
  RUNNING_MANIFEST_STATUSES,
  CLOSED_MANIFEST_STATUSES,
  TERMINAL_STOP_STATUSES,
  isTerminalStop,
  toSqlInList,
} from '../entities/statuses';
import {
  AddonOfferMetrics,
  AddonOfferStopSnapshot,
  ManifestAddonOffer,
} from '../entities/manifest-addon-offer.entity';
import { ArrivalExceptionRequest } from '../entities/arrival-exception-request.entity';
import {
  AutoDispatchPlanRequest,
  HttpAutoDispatchPlanRequest,
  OrderInputDto,
  VehicleInputDto,
  ManifestStopInputDto,
} from './dto/dispatch.dto';
import { connect, ChannelModel, Channel } from 'amqplib';
import { v4 as uuidv4 } from 'uuid';
import { DispatchGateway, OrderOwnerMap } from './dispatch.gateway';
import { ArrivalGeofenceService } from './arrival-geofence.service';
import { ManifestEtaService } from './manifest-eta.service';
import { haversineKm, isValidCoordinate } from './geo.util';
import { readServiceDurationSeconds } from './service-time';
import { StopStatusEventOutboxService } from './stop-status-event-outbox.service';
import { EscrowAcceptance } from './escrow-acceptance';
import { EscrowAcceptanceOperation, EscrowReceipt } from '../entities/escrow-acceptance-operation.entity';
import { shippingFeeShare } from './shipping-fee-share';
import {
  NoSingleVehicleCapacityEventSchema,
  RedispatchExhaustedEventSchema,
} from '../agent/contracts/agent-events';
import { lockShipmentUnitReservations } from './shipment-unit-reservation';
import type { z } from 'zod';
import type { VrpProposalSchema } from '../agent/contracts/vrp-proposal.schemas';
import { PeakHourBatchService } from './peak-hour-batch.service';
import {
  CascadingRejectionRecorder,
  cascadingRejectionEnabled,
} from './cascading-rejection/cascading-rejection.recorder';
import { closeOfferInTransaction } from './cascading-rejection/offer-close';
import {
  type RejectionReport,
  UNSPECIFIED_REJECTION,
} from './dto/reject-manifest.dto';

interface PendingNewOrders {
  orders: OrderInputDto[];
  resolve: (result: any) => void;
  reject: (err: unknown) => void;
}

/**
 * Trạng thái đơn khi một phần kiện đã có xe mà vẫn còn kiện CREATED (xem
 * order-service FleetEventListener#deriveOrderStatus: một kiện PICKING_UP là
 * cả đơn PICKING_UP, không có biến thể PARTIALLY_).
 */
const PARTIALLY_DISPATCHED_ORDER_STATUSES = [
  'PARTIALLY_ASSIGNED',
  'PICKING_UP',
  'PARTIALLY_PICKED_UP',
  'PARTIALLY_IN_TRANSIT',
  'PARTIALLY_DELIVERED',
] as const;

type DispatchRetryContext = {
  attempt: number;
  excludedVehicleIds: string[];
  excludedDriverIds: string[];
  /** Set once planAutoDispatch has merged each order's declined-offer history in. */
  declinedOffersApplied?: boolean;
};

/** Đủ để biết đơn thuộc doanh nghiệp nào — OrderInputDto và ManifestStop đều khớp. */
type OrderOwnerSource = {
  orderId?: string | null;
  parentOrderId?: string | null;
  businessUserId?: string | null;
};

/** Lời chào bị từ chối/hết hạn gần đây cho một đơn cha. */
type DeclinedOfferHistory = {
  offerCount: number;
  driverIds: Set<string>;
  vehicleIds: Set<string>;
};

type PickupCluster = {
  centerLat: number;
  centerLng: number;
  orders: OrderInputDto[];
};

const SPLIT_EVENT_COOLDOWN_MS = 5 * 60 * 1000;
/** Fleet-wide for a city; location-service still caps the candidate list. */
const GLOBAL_BATCH_SEARCH_RADIUS_KM = 1000;

type ManifestOfferResolution = Exclude<Manifest['offerResolution'], null>;

/** The approved route fields persist() applies; a VRP proposal or one split part. */
export type ApprovedRoute = Pick<
  z.infer<typeof VrpProposalSchema>,
  | 'driverId'
  | 'vehicleId'
  | 'parentOrderId'
  | 'shipmentUnitIds'
  | 'expiresAt'
  | 'distanceKm'
  | 'estimatedMinutes'
  | 'stops'
>;

type OrderCancellationInstruction = {
  orderId: string;
  cancelShipmentUnitIds: string[];
  returnShipmentUnitIds: string[];
  cancelWholeOrder: boolean;
  returnWholeOrder: boolean;
  reason?: string;
};

@Injectable()
export class DispatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DispatchService.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private publisherConnectionInFlight: Promise<Channel | null> | null = null;
  private publisherReconnectTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;
  private fleetStatusReconciliationRunning = false;
  private isRecoveringUnassignedOrders = false;
  /**
   * Đơn mới chờ điều phối (kiểm thử tải 11/11/2026): trước đây mỗi
   * OrderCreatedEvent gọi VRP riêng nên ai-routing (giải một bài mỗi lúc) trả
   * 503 cho ≈ 94% lời gọi. Giờ mỗi lúc chỉ một lượt điều phối đơn mới; đơn tới
   * trong lúc lượt đó chạy được gom vào lượt kế tiếp. Tải thấp: đơn đi ngay,
   * không phải chờ cửa sổ gom. Mất hàng đợi khi khởi động lại không sao: đơn vẫn
   * CREATED và vòng điều phối lại 20 s sẽ nhặt.
   */
  private readonly pendingNewOrders: PendingNewOrders[] = [];
  private drainingNewOrders = false;
  private readonly newOrderBatchMaxUnits = this.readPositiveIntegerEnv(
    'DISPATCH_NEW_ORDER_BATCH_MAX_UNITS',
    40,
  );
  private escrowRecoveryRunning = false;
  private readonly dispatchAttentionNotifiedAt = new Map<string, number>();
  private readonly splitEventEmittedAt = new Map<string, number>();
  /** Populated by the last gatherAvailableVehicles() call; used to classify why a batch has no vehicle. */
  private lastVehicleSearchDiagnostics: {
    availableDrivers: number;
    /** BUSY drivers already running an active manifest — still eligible for an add-on offer. */
    busyDriversWithActiveManifest: number;
    freshLocationDrivers: number;
  } | null = null;

  private readonly orderServiceUrl =
    process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
  private readonly fleetServiceUrl =
    process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
  private readonly paymentServiceUrl =
    process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';
  private readonly aiRoutingUrl =
    process.env.AI_ROUTING_SERVICE_URL || 'http://localhost:8087';
  private readonly manifestOfferTimeoutSeconds = this.readPositiveIntegerEnv(
    'MANIFEST_OFFER_TIMEOUT_SECONDS',
    60,
  );
  private readonly maxManifestRedispatchAttempts = this.readPositiveIntegerEnv(
    'MANIFEST_MAX_REDISPATCH_ATTEMPTS',
    3,
  );
  private readonly cascadingRejection = new CascadingRejectionRecorder(
    this.maxManifestRedispatchAttempts,
  );
  /** Drivers who recently rejected or expired an offer are excluded during this cooldown. */
  private readonly declinedOfferCooldownMinutes = this.readPositiveIntegerEnv(
    'DISPATCH_REJECT_COOLDOWN_MINUTES',
    15,
  );
  private readonly pickupClusterRadiusKm = this.readPositiveNumberEnv(
    'DISPATCH_PICKUP_CLUSTER_RADIUS_KM',
    3,
  );
  private readonly fleetRequestTimeoutMs = this.readPositiveIntegerEnv(
    'FLEET_REQUEST_TIMEOUT_MS',
    10_000,
  );
  /** Busy drivers within this radius of the new pickup are tried for an add-on insertion. */
  private readonly addonSearchRadiusKm = this.readPositiveNumberEnv(
    'ADDON_SEARCH_RADIUS_KM',
    15,
  );
  private readonly addonMaxCandidates = this.readPositiveIntegerEnv(
    'ADDON_MAX_CANDIDATES',
    5,
  );
  /**
   * Đơn EXPRESS chỉ tìm tài xế rảnh trong bán kính này. Xa hơn thì riêng quãng
   * chạy tới điểm lấy đã mất hết lợi thế hỏa tốc — báo điều phối viên thay vì
   * nới tiếp đến 50km như đơn thường.
   */
  private readonly expressMaxSearchRadiusKm = this.readPositiveNumberEnv(
    'EXPRESS_MAX_SEARCH_RADIUS_KM',
    10,
  );
  /**
   * Detour tolerance: an existing delivery stop may arrive at most this many
   * minutes later than before, on top of one pickup service time (see
   * callAiRoutingInsert).
   */
  private readonly addonMaxDelayMinutes = this.readPositiveNumberEnv(
    'ADDON_MAX_DELAY_MINUTES',
    2,
  );
  /** Reject an insertion that adds more than this many minutes to the running route. */
  private readonly addonMaxExtraMinutes = this.readPositiveNumberEnv(
    'ADDON_MAX_EXTRA_MINUTES',
    30,
  );

  private readonly standardMaxSearchRadiusKm: number = (() => {
    const raw = process.env.STANDARD_MAX_SEARCH_RADIUS_KM;
    if (raw === undefined || raw === '') return 50;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 3) {
      throw new Error(`Invalid STANDARD_MAX_SEARCH_RADIUS_KM: ${raw}`);
    }
    return parsed;
  })();
  private readonly aiRoutingInsertTimeoutMs = this.readPositiveIntegerEnv(
    'AI_ROUTING_INSERT_TIMEOUT_MS',
    8_000,
  );
  /** Một lời gọi chèn đơn cho cả nhóm xe đang chạy (ai-routing xử lý lần lượt từng xe). */
  private readonly aiRoutingInsertBatchTimeoutMs = this.readPositiveIntegerEnv(
    'AI_ROUTING_INSERT_BATCH_TIMEOUT_MS',
    15_000,
  );

  private readonly aiRoutingVrpTimeoutMs = this.readPositiveIntegerEnv(
    'AI_ROUTING_VRP_TIMEOUT_MS',
    30_000,
  );

  private readonly agentConfig: { multiVehicleSplitEnabled: boolean } | null =
    (() => {
      const enabled = process.env.AGENT_ENABLED;
      const split = process.env.AGENT_MULTI_VEHICLE_SPLIT_ENABLED;
      if (enabled !== 'true' || split !== 'true') return null;
      return { multiVehicleSplitEnabled: true };
    })();

  constructor(
    @InjectRepository(Manifest)
    private readonly manifestRepo: Repository<Manifest>,
    @InjectRepository(ManifestStop)
    private readonly stopRepo: Repository<ManifestStop>,
    @InjectRepository(DispatcherOrder)
    private readonly orderRepo: Repository<DispatcherOrder>,
    @InjectRepository(ManifestAddonOffer)
    private readonly addonOfferRepo: Repository<ManifestAddonOffer>,
    @InjectRepository(ArrivalExceptionRequest)
    private readonly arrivalExceptionRepo: Repository<ArrivalExceptionRequest>,
    private readonly dispatchGateway: DispatchGateway,
    private readonly arrivalGeofenceService: ArrivalGeofenceService,
    private readonly stopStatusEventOutbox: StopStatusEventOutboxService,
    @Optional()
    private readonly manifestEtaService?: ManifestEtaService,
    @Optional()
    @Inject(forwardRef(() => PeakHourBatchService))
    private readonly peakHourBatch?: PeakHourBatchService,
  ) {}

  async onModuleInit() {
    await this.ensureRabbitPublisherChannel();
  }

  async onModuleDestroy() {
    this.isShuttingDown = true;
    if (this.publisherReconnectTimer) {
      clearTimeout(this.publisherReconnectTimer);
      this.publisherReconnectTimer = null;
    }

    const channel = this.channel;
    const connection = this.connection;
    this.channel = null;
    this.connection = null;

    try {
      if (channel) await channel.close();
      if (connection) await (connection as any).close();
    } catch {
      // ignore shutdown errors
    }
  }

  private async ensureRabbitPublisherChannel(): Promise<Channel | null> {
    if (this.channel) {
      return this.channel;
    }
    if (this.isShuttingDown) {
      return null;
    }

    const connectionAttempt =
      this.publisherConnectionInFlight ??
      (this.publisherConnectionInFlight = this.connectRabbitPublisher());

    try {
      return await connectionAttempt;
    } finally {
      if (this.publisherConnectionInFlight === connectionAttempt) {
        this.publisherConnectionInFlight = null;
      }
    }
  }

  private async connectRabbitPublisher(): Promise<Channel | null> {
    try {
      const host = process.env.RABBITMQ_HOST || 'localhost';
      const port = process.env.RABBITMQ_PORT || '5672';
      const user = process.env.RABBITMQ_USERNAME || 'admin';
      const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
      const rmqUrl = `amqp://${user}:${pass}@${host}:${port}`;
      const connection = await connect(rmqUrl);
      const channel = await connection.createChannel();

      if (this.isShuttingDown) {
        await channel.close();
        await (connection as any).close();
        return null;
      }

      connection.on('error', (error) => {
        this.logger.warn(
          `[DispatchService] RabbitMQ publisher connection error: ${error.message}`,
        );
      });
      connection.on('close', () => this.invalidateRabbitPublisher(connection));
      channel.on('error', (error) => {
        this.logger.warn(
          `[DispatchService] RabbitMQ publisher channel error: ${error.message}`,
        );
      });
      channel.on('close', () =>
        this.invalidateRabbitPublisher(connection, channel),
      );

      this.connection = connection;
      this.channel = channel;
      this.logger.log(
        '[DispatchService] RabbitMQ publisher channel connected successfully.',
      );
      return channel;
    } catch (error: any) {
      this.logger.warn(
        `[DispatchService] Could not connect to RabbitMQ broker: ${error.message}`,
      );
      this.scheduleRabbitPublisherReconnect();
      return null;
    }
  }

  private invalidateRabbitPublisher(
    connection: ChannelModel,
    channel?: Channel,
  ): void {
    if (
      this.connection !== connection ||
      (channel && this.channel !== channel)
    ) {
      return;
    }

    this.connection = null;
    this.channel = null;
    this.scheduleRabbitPublisherReconnect();
  }

  private scheduleRabbitPublisherReconnect(): void {
    if (this.isShuttingDown || this.channel || this.publisherReconnectTimer) {
      return;
    }

    this.publisherReconnectTimer = setTimeout(() => {
      this.publisherReconnectTimer = null;
      void this.ensureRabbitPublisherChannel();
    }, 5_000);
    // Không giữ tiến trình sống chỉ vì timer thử lại (vd. Jest không thoát được khi không có RabbitMQ).
    this.publisherReconnectTimer.unref?.();
  }

  /**
   * Khoa cho cac loi goi service-to-service. Cac service Spring coi header nay
   * la bang chung goi noi bo; api-gateway xoa no khoi moi request tu ben ngoai
   * nen client khong tu gan vao duoc.
   */
  private internalHeaders(
    extra: Record<string, string> = {},
  ): Record<string, string> {
    const key = process.env.INTERNAL_API_KEY;
    return key ? { ...extra, 'X-Internal-Api-Key': key } : extra;
  }

  private readPositiveIntegerEnv(name: string, fallback: number): number {
    const parsed = Number.parseInt(process.env[name] || '', 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private readPositiveNumberEnv(name: string, fallback: number): number {
    const parsed = Number.parseFloat(process.env[name] || '');
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private uniqueIds(ids: Array<string | null | undefined>): string[] {
    return [...new Set(ids.filter((id): id is string => Boolean(id)))];
  }

  /** Nhãn sự cố cho thông báo: hỏng xe dùng chung luồng tai nạn (fleet IncidentType). */
  private incidentLabel(incidentType: string | null | undefined): string {
    return incidentType === 'BREAKDOWN' ? 'hỏng xe' : 'tai nạn';
  }

  /**
   * orderId (kiện hoặc đơn cha) -> doanh nghiệp đặt đơn. OrderInputDto mang id
   * kiện kèm parentOrderId, ManifestStop mang id đơn cha — map cả hai để tra
   * được dù cảnh báo dùng loại id nào.
   */
  private orderOwnerMap(sources: OrderOwnerSource[]): OrderOwnerMap {
    const owners = new Map<string, string>();
    for (const source of sources) {
      if (!source.businessUserId) continue;
      for (const id of [source.orderId, source.parentOrderId]) {
        if (id) owners.set(id, source.businessUserId);
      }
    }
    return owners;
  }

  /**
   * Doanh nghiệp có đơn chưa xong trên chuyến đang chạy của tài xế — người cần
   * biết khi tài xế đó báo sự cố/tai nạn. Lỗi DB thì trả rỗng: cảnh báo vẫn tới
   * back-office, chỉ không tới doanh nghiệp.
   */
  async findActiveOrderOwnersForDriver(
    driverId: string,
  ): Promise<OrderOwnerMap> {
    try {
      const manifest = await this.manifestRepo.findOne({
        where: { driverId, status: In([...RUNNING_MANIFEST_STATUSES]) },
        relations: { stops: true },
      });
      return this.orderOwnerMap(
        (manifest?.stops ?? []).filter(
          (stop) => !this.isStopTerminal(stop.status),
        ),
      );
    } catch (error: any) {
      this.logger.warn(
        `Could not resolve order owners for driver ${driverId}: ${error.message}`,
      );
      return new Map();
    }
  }

  /** VRP/plan order ids are shipment-unit level; DispatcherOrder tracks the parent order. */
  private toParentOrderIds(
    unitOrderIds: string[],
    orders: OrderInputDto[],
  ): string[] {
    const parentByUnitId = new Map(
      orders.map((order) => [
        order.orderId,
        order.parentOrderId || order.orderId,
      ]),
    );
    return this.uniqueIds(
      unitOrderIds.map((id) => parentByUnitId.get(id) ?? null),
    );
  }

  /**
   * Best-effort classification of why the last vehicle search came up empty,
   * using the counts captured by the last gatherAvailableVehicles() call.
   * Both counts are fleet-wide (not radius-dependent), so both being 0 means
   * "no online driver at all" regardless of how far the radius search
   * expanded. A BUSY driver already running a manifest still counts as a
   * candidate pool — they're eligible for an add-on offer — so their
   * presence must not be reported as "no driver available". An EXPRESS
   * batch (`idleOnly`) never goes to a busy driver, so for it they don't count.
   */
  private classifyWaitingReason(
    idleOnly = false,
    dependencyError = false,
  ):
    | 'DEPENDENCY_UNAVAILABLE'
    | 'NO_AVAILABLE_DRIVER'
    | 'NO_FRESH_LOCATION'
    | 'NO_CAPACITY' {
    if (dependencyError) {
      return 'DEPENDENCY_UNAVAILABLE';
    }
    const diagnostics = this.lastVehicleSearchDiagnostics;
    if (
      !diagnostics ||
      (diagnostics.availableDrivers === 0 &&
        (idleOnly || diagnostics.busyDriversWithActiveManifest === 0))
    ) {
      return 'NO_AVAILABLE_DRIVER';
    }
    if (diagnostics.freshLocationDrivers === 0) {
      return 'NO_FRESH_LOCATION';
    }
    return 'NO_CAPACITY';
  }

  private describeWaitingReason(
    reason:
      | 'DEPENDENCY_UNAVAILABLE'
      | 'NO_AVAILABLE_DRIVER'
      | 'NO_FRESH_LOCATION'
      | 'NO_CAPACITY',
  ): string {
    switch (reason) {
      case 'DEPENDENCY_UNAVAILABLE':
        return 'Lỗi kết nối đến dịch vụ phụ thuộc (Fleet/Location/AI)';
      case 'NO_AVAILABLE_DRIVER':
        return 'Chưa có tài xế nào trực tuyến/rảnh trong toàn hệ thống';
      case 'NO_FRESH_LOCATION':
        return 'Có tài xế trực tuyến nhưng chưa gửi vị trí GPS đủ mới';
      case 'NO_CAPACITY':
        return 'Có tài xế khả dụng nhưng không xe nào phù hợp tải trọng/lộ trình';
    }
  }

  /**
   * Records that a batch of parent orders still has no manifest. This keeps
   * the fast recovery cron's outcome visible (attempt count, reason, last
   * attempt time) instead of silently retrying every 20s with no trace.
   */
  private async markOrdersWaitingForDriver(
    parentOrderIds: string[],
    reason:
      | 'DEPENDENCY_UNAVAILABLE'
      | 'NO_AVAILABLE_DRIVER'
      | 'NO_FRESH_LOCATION'
      | 'NO_CAPACITY',
  ): Promise<void> {
    if (!parentOrderIds.length) return;
    await this.orderRepo
      .createQueryBuilder()
      .update(DispatcherOrder)
      .set({
        dispatchStatus: OrderDispatchStatus.WAITING_FOR_DRIVER,
        waitingReason: reason,
        lastDispatchAttemptAt: new Date(),
        dispatchAttemptCount: () => '"dispatch_attempt_count" + 1',
      })
      .where('order_id IN (:...ids)', { ids: parentOrderIds })
      // A cancellation event can race an in-flight order.created dispatch.
      // Never resurrect a terminal retry row after cancellation won.
      // AWAITING_HANDOFF chỉ được gỡ bởi setHandoffLocation (điều phối viên nhập
      // điểm bàn giao); kiện CREATED khác của cùng đơn vẫn điều bình thường.
      // SQL thô giữ nguyên chuỗi (test ghim đúng câu này): các literal là
      // OrderDispatchStatus.CANCELED / AWAITING_HANDOFF trong statuses.ts.
      .andWhere("dispatch_status NOT IN ('CANCELED', 'AWAITING_HANDOFF')") // status-literal-ok: SQL pinned bởi test
      .execute();
  }

  private async markOrdersDispatched(parentOrderIds: string[]): Promise<void> {
    if (!parentOrderIds.length) return;
    await this.orderRepo
      .createQueryBuilder()
      .update(DispatcherOrder)
      .set({
        dispatchStatus: OrderDispatchStatus.DISPATCHED,
        waitingReason: null,
      })
      .where('order_id IN (:...ids)', { ids: parentOrderIds })
      // The same guard is required when a slow planning pass found a driver
      // after the enterprise already canceled the order.
      // SQL thô giữ nguyên chuỗi (test ghim đúng câu này): các literal là
      // OrderDispatchStatus.CANCELED / AWAITING_HANDOFF trong statuses.ts.
      .andWhere("dispatch_status NOT IN ('CANCELED', 'AWAITING_HANDOFF')") // status-literal-ok: SQL pinned bởi test
      .execute();
  }

  /**
   * Báo tài xế có offer mới qua notification-service (push tới cả app ở nền /
   * đã tắt). Socket chỉ tới được tài xế đang mở app, nên đây là kênh bổ sung,
   * không thay thế. Không chặn luồng điều phối nếu RabbitMQ lỗi.
   */
  private async publishOfferCreated(
    payload: Record<string, unknown>,
  ): Promise<void> {
    const channel = await this.ensureRabbitPublisherChannel();
    if (!channel) {
      this.logger.warn(
        'Could not publish dispatch.offer.created: no RabbitMQ channel.',
      );
      return;
    }
    try {
      channel.publish(
        'vector.events',
        'dispatch.offer.created',
        Buffer.from(JSON.stringify(payload)),
      );
    } catch (error: any) {
      this.logger.error(
        `Failed to publish dispatch.offer.created: ${error.message}`,
      );
    }
  }

  /** DB is already committed here; notification errors cannot undo persistence (C8). */
  private notifyCommittedManifestOffer(manifest: Manifest): void {
    const driverId = manifest.driverId;
    if (!driverId) return;
    for (const [name, notify] of [
      ['socket', () => this.dispatchGateway.emitManifestOffered(driverId, manifest)],
      ['offer event', () => this.announceManifestOffer(manifest)],
    ] as const) {
      try { notify(); } catch (error: any) {
        this.logger.error(`Manifest ${manifest.id} committed; post-commit ${name} failed: ${error.message}. Event reliability remains C8.`);
      }
    }
  }

  private announceManifestOffer(manifest: Manifest): void {
    if (!manifest.driverId) return;
    void this.publishOfferCreated({
      kind: 'MANIFEST',
      driverId: manifest.driverId,
      manifestId: manifest.id,
      manifestCode: manifest.manifestCode,
      totalOrders: manifest.totalOrders,
      totalDistanceKm: manifest.totalDistanceKm,
      expiresAt: manifest.offerExpiresAt?.toISOString?.() ?? null,
    });
  }

  private announceAddonOffer(offer: ManifestAddonOffer): void {
    void this.publishOfferCreated({
      kind: 'ADDON',
      driverId: offer.driverId,
      manifestId: offer.manifestId,
      offerId: offer.id,
      newOrderCount: offer.newOrderIds?.length ?? 0,
      additionalMinutes: offer.proposedMetrics?.additionalMinutes,
      firstStopChanged: Boolean(offer.proposedMetrics?.firstStopChanged),
      expiresAt: offer.expiresAt?.toISOString?.() ?? null,
    });
  }

  /**
   * Hands oversized split orders to the Agent. At most one event per parent
   * order per cooldown window; the Agent dedups episodes, this bounds outbox churn.
   */
  async emitNoSingleVehicleCapacityEvents(
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
  ): Promise<void> {
    if (!this.agentConfig?.multiVehicleSplitEnabled) return;
    const maxFleetWeightKg = Math.max(
      0,
      ...vehicles.map((v) => v.maxWeightKg || 0),
    );
    const maxFleetVolumeCbm = Math.max(
      0,
      ...vehicles.map((v) => v.maxVolumeCbm || 0),
    );
    const groups = new Map<string, OrderInputDto[]>();
    for (const order of orders) {
      if (!order.parentOrderId || !order.shipmentUnitId) continue;
      const group = groups.get(order.parentOrderId) ?? [];
      group.push(order);
      groups.set(order.parentOrderId, group);
    }
    const now = Date.now();
    for (const [parentOrderId, group] of groups) {
      const previous = this.splitEventEmittedAt.get(parentOrderId);
      if (previous !== undefined && now - previous < SPLIT_EVENT_COOLDOWN_MS)
        continue;
      const totalWeightKg = group.reduce(
        (sum, o) => sum + (o.weightKg ?? 0),
        0,
      );
      const totalVolumeCbm = group.reduce(
        (sum, o) => sum + (o.volumeCbm ?? 0),
        0,
      );
      if (
        totalWeightKg <= maxFleetWeightKg &&
        totalVolumeCbm <= maxFleetVolumeCbm
      )
        continue;
      const eventId = randomUUID();
      const event = NoSingleVehicleCapacityEventSchema.safeParse({
        eventId,
        eventVersion: 1,
        eventType: 'dispatch.no_single_vehicle_capacity.v1',
        aggregateType: 'Order',
        orderId: parentOrderId,
        shipmentUnitIds: [
          ...new Set(group.map((o) => o.shipmentUnitId!.toLowerCase())),
        ].sort(),
        totalWeightKg,
        totalVolumeCbm,
        maxFleetWeightKg,
        maxFleetVolumeCbm,
        occurredAt: new Date(now).toISOString(),
        correlationId: eventId,
        causationId: null,
      });
      // An event the Agent would reject only dead-letters; keep it out of the outbox.
      if (!event.success) {
        this.logger.warn(
          `Split event for order ${parentOrderId} skipped: incomplete capacity data.`,
        );
        continue;
      }
      try {
        await this.manifestRepo.manager.query(
          `INSERT INTO stop_status_event_outbox
           (id, aggregate_type, aggregate_id, event_type, payload)
           VALUES ($1, 'Order', $2, 'dispatch.no_single_vehicle_capacity.v1', $3::jsonb)`,
          [eventId, parentOrderId, JSON.stringify(event.data)],
        );
        this.splitEventEmittedAt.set(parentOrderId, now);
      } catch (error) {
        this.logger.error(
          `Could not record split event for order ${parentOrderId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * A missing driver is actionable information for Operations. Keep the
   * dashboard event and the durable order-history event in sync, but avoid
   * adding the same warning every time the recovery cron runs.
   */
  private async notifyManualInterventionRequired(
    payload: {
      orderIds: string[];
      reason: string;
      zoneId?: string;
    },
    /** Nguồn tra chủ đơn (OrderInputDto / ManifestStop) để socket chỉ tới doanh nghiệp của đơn. */
    ownerSources: OrderOwnerSource[] = [],
  ): Promise<void> {
    const now = Date.now();
    const cooldownMs = 5 * 60 * 1000;
    const orderIds = this.uniqueIds(payload.orderIds).filter((orderId) => {
      const previousNotification =
        this.dispatchAttentionNotifiedAt.get(orderId) || 0;
      return now - previousNotification >= cooldownMs;
    });

    if (!orderIds.length) {
      return;
    }

    orderIds.forEach((orderId) =>
      this.dispatchAttentionNotifiedAt.set(orderId, now),
    );
    const event = {
      ...payload,
      orderIds,
      timestamp: new Date(now).toISOString(),
    };

    this.dispatchGateway.emitManualInterventionRequired(
      event,
      this.orderOwnerMap(ownerSources),
    );

    const channel = await this.ensureRabbitPublisherChannel();
    if (!channel) {
      this.logger.warn(
        `Could not persist dispatch-attention event for orders: ${orderIds.join(', ')}`,
      );
      return;
    }

    try {
      channel.publish(
        'vector.events',
        'dispatch.manual_intervention_required',
        Buffer.from(JSON.stringify(event)),
      );
      this.logger.log(
        `Published dispatch.manual_intervention_required for ${orderIds.length} order(s).`,
      );
    } catch (error: any) {
      this.logger.error(
        `Failed to publish dispatch-attention event: ${error.message}`,
      );
    }
  }

  /**
   * Updates the live route after an enterprise cancellation. Units that have
   * not been collected are removed from their stops. Units already on a
   * vehicle receive a RETURN stop back to their original pickup location.
   */
  async applyOrderCancellation(
    instruction: OrderCancellationInstruction,
  ): Promise<void> {
    const cancelUnitIds = new Set(instruction.cancelShipmentUnitIds || []);
    const returnUnitIds = new Set(instruction.returnShipmentUnitIds || []);

    // Recovery scans dispatcher_orders, not manifests. A whole-order cancellation
    // can arrive while the order is still WAITING_FOR_DRIVER and therefore has no
    // stops to clean up; terminalize that retry record before the early return.
    // Chạy trong khoá ghi chuyến: một chuyến đang được ghi hoặc đã ghi xong
    // trước (bước dưới sẽ huỷ nó), hoặc thấy đơn đã CANCELED và bỏ qua.
    if (instruction.cancelWholeOrder) {
      await this.withManifestPersistLock(() =>
        this.orderRepo.update(
          { orderId: instruction.orderId },
          { dispatchStatus: OrderDispatchStatus.CANCELED, waitingReason: null },
        ),
      );
    }

    // Một lệnh huỷ chỉ chạm tới các manifest đang chở đúng đơn đó. Nạp cả bảng
    // manifest kèm toàn bộ stop rồi lọc trong bộ nhớ là quét toàn bảng cho mỗi
    // sự kiện huỷ.
    //
    // Hai bước: tìm manifest có stop của đơn này, rồi nạp lại kèm *đầy đủ* stop
    // — đánh lại sequenceOrder và tính trạng thái manifest cần thấy hết, không
    // chỉ các stop khớp.
    const affectedStops = await this.stopRepo.find({
      where: { orderId: instruction.orderId },
      select: { manifestId: true },
    });
    const affectedManifestIds = this.uniqueIds(
      affectedStops.map((stop) => stop.manifestId),
    );
    if (affectedManifestIds.length === 0) {
      return;
    }

    const manifests = await this.manifestRepo.find({
      where: {
        id: In(affectedManifestIds),
        status: In([...LIVE_MANIFEST_STATUSES]),
      },
      relations: { stops: true },
    });
    // Hàng cần hoàn mà không còn chuyến nào đang chở (vd. chuyến cũ đã
    // ABORTED_INCIDENT, hàng nằm ở chỗ tai nạn): không có chỗ chèn RETURN.
    // Vòng recovery sẽ điều chặng hoàn hàng từ chỗ tai nạn — gọi ngay thay vì
    // chờ tới 20s.
    if (
      manifests.length === 0 &&
      (instruction.returnWholeOrder || returnUnitIds.size > 0)
    ) {
      this.triggerFastRecoveryCheck(
        `return requested for ${instruction.orderId} with no live manifest`,
      );
    }

    for (const manifest of manifests) {
      const manifestStatusBeforeUpdate = manifest.status;

      const matchingStops = manifest.stops.filter((stop) =>
        this.stopMatchesCancellation(
          stop,
          instruction,
          cancelUnitIds,
          returnUnitIds,
        ),
      );
      if (matchingStops.length === 0) {
        continue;
      }

      let changed = false;
      for (const stop of matchingStops) {
        if (
          !this.stopMatchesInstruction(
            stop,
            instruction.orderId,
            cancelUnitIds,
            instruction.cancelWholeOrder,
          )
        ) {
          continue;
        }
        if (!this.isStopTerminal(stop.status)) {
          stop.status = StopStatus.CANCELED;
          stop.completionNotes = instruction.reason
            ? `Order cancelled before pickup: ${instruction.reason}`
            : 'Order cancelled before pickup.';
          changed = true;
        }
      }

      const returnStops = matchingStops.filter((stop) =>
        this.stopMatchesInstruction(
          stop,
          instruction.orderId,
          returnUnitIds,
          instruction.returnWholeOrder,
        ),
      );
      const returnUnitIdsInManifest = this.collectUnitIds(
        returnStops,
        returnUnitIds,
        instruction.orderId,
      );

      if (
        returnStops.length > 0 &&
        (instruction.returnWholeOrder || returnUnitIdsInManifest.length > 0)
      ) {
        const existingReturn = manifest.stops.find(
          (stop) =>
            stop.stopType === 'RETURN' &&
            !this.isStopTerminal(stop.status) &&
            (instruction.returnWholeOrder
              ? stop.orderId === instruction.orderId
              : returnUnitIdsInManifest.every((unitId) =>
                  (stop.shipmentUnitIds || []).includes(unitId),
                )),
        );

        if (!existingReturn) {
          const pickupStop = manifest.stops.find(
            (stop) =>
              stop.stopType === 'PICKUP' &&
              this.stopMatchesInstruction(
                stop,
                instruction.orderId,
                returnUnitIds,
                instruction.returnWholeOrder,
              ),
          );
          const deliveryStops = returnStops.filter(
            (stop) => stop.stopType === 'DELIVERY',
          );
          // Goods already handed to the customer (SUCCESS/COMPLETED) cannot be
          // "returned" — this instruction raced a delivery that finished first
          // (order-service's own copy of the shipment unit's status was still
          // lagging behind when it decided to request a return). Creating a
          // RETURN stop here would send the driver back to collect goods the
          // customer already has. A FAILED delivery attempt is NOT excluded —
          // the driver still physically holds those goods.
          const returnableDeliveryStops = deliveryStops.filter(
            (stop) => stop.status !== StopStatus.SUCCESS && stop.status !== StopStatus.COMPLETED,
          );

          if (!pickupStop || deliveryStops.length === 0) {
            this.logger.error(
              `Cannot create a return stop for order ${instruction.orderId} on manifest ${manifest.manifestCode}: pickup or delivery stop is missing.`,
            );
          } else if (returnableDeliveryStops.length === 0) {
            this.logger.warn(
              `Return requested for order ${instruction.orderId} on manifest ${manifest.manifestCode}, but delivery already succeeded before the request arrived — ignoring stale return instruction.`,
            );
          } else {
            for (const deliveryStop of returnableDeliveryStops) {
              if (!this.isStopTerminal(deliveryStop.status)) {
                deliveryStop.status = StopStatus.CANCELED;
                deliveryStop.completionNotes =
                  'Delivery cancelled; goods are returning to pickup.';
              }
            }

            const returnSequence = Math.min(
              ...returnableDeliveryStops.map((stop) => stop.sequenceOrder),
            );
            for (const stop of manifest.stops) {
              if (
                stop.status === StopStatus.PENDING &&
                stop.sequenceOrder >= returnSequence
              ) {
                stop.sequenceOrder += 1;
              }
            }

            // returnWholeOrder only applies to legacy orders with no
            // shipmentUnits (a single conceptual unit, see OrderServiceImpl —
            // the non-legacy path always goes through returnUnitIds instead),
            // so there is no partial-delivery case to reconcile there: reaching
            // this branch already means that one delivery stop wasn't SUCCESS.
            const returnableUnitIds = this.uniqueIds(
              returnableDeliveryStops.flatMap(
                (stop) => stop.shipmentUnitIds || [],
              ),
            );
            const returnStop = this.stopRepo.create({
              manifestId: manifest.id,
              orderId: instruction.orderId,
              shipmentUnitIds: instruction.returnWholeOrder
                ? null
                : returnableUnitIds,
              orderCode: pickupStop.orderCode,
              sequenceOrder: returnSequence,
              stopType: 'RETURN',
              address: pickupStop.address,
              lat: pickupStop.lat,
              lng: pickupStop.lng,
              customerName: pickupStop.customerName,
              customerPhone: pickupStop.customerPhone,
              weightKg: returnableDeliveryStops.reduce(
                (total, stop) => total + (stop.weightKg || 0),
                0,
              ),
              volumeCbm: returnableDeliveryStops.reduce(
                (total, stop) => total + (stop.volumeCbm || 0),
                0,
              ),
              status: StopStatus.PENDING,
              completionNotes: instruction.reason
                ? `Return requested: ${instruction.reason}`
                : 'Return requested by enterprise.',
            });
            manifest.stops.push(returnStop);
            changed = true;
          }
        }
      }

      if (!changed) {
        continue;
      }

      await this.stopRepo.save(manifest.stops);
      // Đếm lại số đơn còn hiệu lực — không cập nhật thì app tài xế vẫn hiện
      // "Quy mô" theo tổng lúc tạo manifest dù đơn vừa huỷ đã biến mất khỏi
      // tuyến, gây hiểu nhầm là chưa huỷ thành công.
      manifest.totalOrders = new Set(
        manifest.stops
          .filter((stop) => stop.status !== StopStatus.CANCELED)
          .map((stop) => stop.orderId),
      ).size;
      const allStopsCanceled = manifest.stops.every(
        (stop) => stop.status === StopStatus.CANCELED,
      );
      const allStopsTerminal = manifest.stops.every((stop) =>
        this.isStopTerminal(stop.status),
      );
      if (allStopsCanceled) {
        manifest.status = ManifestStatus.CANCELED;
        await this.synchronizeFleetDriverStatus(
          manifest.driverId,
          'AVAILABLE',
          `cancelled ${manifest.manifestCode}`,
        ).catch((error: Error) =>
          this.logger.error(
            `Manifest ${manifest.manifestCode} cancelled but Fleet AVAILABLE sync failed: ${error.message}`,
          ),
        );
      } else if (allStopsTerminal) {
        manifest.status = ManifestStatus.COMPLETED;
      } else {
        // An unaccepted offer must stay an offer. Starting its remaining stops
        // here would assign work to a driver who has not accepted the route.
        manifest.status =
          manifestStatusBeforeUpdate === ManifestStatus.OFFERED ? ManifestStatus.OFFERED : ManifestStatus.IN_PROGRESS;
      }
      await this.manifestRepo.save(manifest);

      const nextStop = this.findNextReadyStop(manifest.stops);
      if (nextStop && manifest.status !== ManifestStatus.OFFERED) {
        await this.updateStopStatus(
          nextStop.id,
          StopStatus.IN_PROGRESS,
          'Route updated after enterprise cancellation.',
        );
      }

      const updatedManifest = await this.getManifestById(manifest.id);
      if (updatedManifest) {
        if (updatedManifest.driverId) {
          this.dispatchGateway.emitManifestUpdated(
            updatedManifest.driverId,
            updatedManifest,
          );
        } else {
          this.dispatchGateway.emitManifestUpdatedToStaff(updatedManifest);
        }
      }
    }
  }

  private stopMatchesCancellation(
    stop: ManifestStop,
    instruction: OrderCancellationInstruction,
    cancelUnitIds: Set<string>,
    returnUnitIds: Set<string>,
  ): boolean {
    return (
      this.stopMatchesInstruction(
        stop,
        instruction.orderId,
        cancelUnitIds,
        instruction.cancelWholeOrder,
      ) ||
      this.stopMatchesInstruction(
        stop,
        instruction.orderId,
        returnUnitIds,
        instruction.returnWholeOrder,
      )
    );
  }

  private stopMatchesInstruction(
    stop: ManifestStop,
    orderId: string,
    unitIds: Set<string>,
    wholeOrder: boolean,
  ): boolean {
    if (wholeOrder) return stop.orderId === orderId;
    if (unitIds.size === 0) return false;
    return (stop.shipmentUnitIds || []).some((unitId) => unitIds.has(unitId));
  }

  private collectUnitIds(
    stops: ManifestStop[],
    unitIds: Set<string>,
    orderId: string,
  ): string[] {
    if (unitIds.size === 0) {
      return [];
    }
    return this.uniqueIds(
      stops
        .filter((stop) => stop.orderId === orderId)
        .flatMap((stop) =>
          (stop.shipmentUnitIds || []).filter((unitId) => unitIds.has(unitId)),
        ),
    );
  }

  private isStopTerminal(status: string): boolean {
    return isTerminalStop(status);
  }

  private fleetEligibilityError(driver: any, vehicle: any, isAddon: boolean): string | null {
    if (!driver || driver.verifyStatus !== 'APPROVED' || driver.accountLocked) return 'DRIVER_NOT_ELIGIBLE';
    if (driver.status !== (isAddon ? 'BUSY' : 'AVAILABLE')) return 'DRIVER_NOT_AVAILABLE';
    if (!vehicle || vehicle.status !== 'ACTIVE') return 'VEHICLE_NOT_ACTIVE';
    if (driver.currentVehicleId !== vehicle.id || vehicle.currentDriverId !== driver.id) return 'DRIVER_VEHICLE_PAIRING_CHANGED';
    return null;
  }

  /** Location dispatch contract: server heartbeat freshness is 60 seconds, not tracking retention. */
  private freshDispatchLocation(location: any, driverId: string): { lat: number; lng: number } | null {
    if (!location || location.driverId !== driverId || location.isStale === true || typeof location.lastSeenAt !== 'string') return null;
    const age = Date.now() - Date.parse(location.lastSeenAt);
    if (!Number.isFinite(age) || age < 0 || age > 60_000) return null;
    if (location.ageSeconds != null && (typeof location.ageSeconds !== 'number'
      || !Number.isFinite(location.ageSeconds) || location.ageSeconds < 0 || location.ageSeconds > 60)) return null;
    if (location.latitude == null || location.longitude == null || location.latitude === '' || location.longitude === '') return null;
    const lat = Number(location.latitude); const lng = Number(location.longitude);
    return isValidCoordinate(lat, lng) ? { lat, lng } : null;
  }

  private async assertAcceptancePrerequisites(manifest: Manifest, isAddon = false): Promise<void> {
    if (!manifest.driverId || !manifest.vehicleId) throw new ConflictException('Manifest is missing its Fleet driver or vehicle.');
    if (isAddon && (!(RUNNING_MANIFEST_STATUSES as readonly string[]).includes(manifest.status) || manifest.serviceType === 'EXPRESS'))
      throw new ConflictException('Manifest is not eligible for an addon');
    let driver: any; let vehicle: any;
    try {
      const [driverResponse, vehicleResponse] = await Promise.all([
        fetch(`${this.fleetServiceUrl}/api/v1/drivers/${manifest.driverId}`, { headers: this.internalHeaders(), signal: AbortSignal.timeout(this.fleetRequestTimeoutMs) }),
        fetch(`${this.fleetServiceUrl}/api/v1/vehicles/${manifest.vehicleId}`, { headers: this.internalHeaders(), signal: AbortSignal.timeout(this.fleetRequestTimeoutMs) }),
      ]);
      if (!driverResponse.ok || !vehicleResponse.ok) throw new Error('Fleet unavailable');
      [driver, vehicle] = await Promise.all([driverResponse.json(), vehicleResponse.json()]);
    } catch {
      throw new ConflictException({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Fleet eligibility validation failed.' });
    }
    if (driver?.id !== manifest.driverId || vehicle?.id !== manifest.vehicleId)
      throw new ConflictException({ code: 'DRIVER_VEHICLE_PAIRING_CHANGED', message: 'Fleet identity does not match the assignment.' });
    const error = this.fleetEligibilityError(driver, vehicle, isAddon);
    if (error) throw new ConflictException({ code: error, message: 'Driver/vehicle is no longer eligible for this assignment.' });
    const live = (await this.manifestRepo.find({ where: [
      { driverId: manifest.driverId, status: In([...LIVE_MANIFEST_STATUSES]) },
      { vehicleId: manifest.vehicleId, status: In([...LIVE_MANIFEST_STATUSES]) },
    ] })) || [];
    if (live.some(m => m.id !== manifest.id && (m.driverId === manifest.driverId || m.vehicleId === manifest.vehicleId)))
      throw new ConflictException({ code: 'ACTIVE_MANIFEST_CONFLICT', message: 'Driver/vehicle belongs to another live manifest.' });
    if (!(await this.fetchDriverCurrentLocation(manifest.driverId)))
      throw new ConflictException({ code: 'NO_FRESH_LOCATION', message: 'Driver has no verifiable fresh heartbeat/GPS.' });
  }

  private isDispatchOrderEligible(order: any, handoff = false): boolean {
    if (['CREATED', 'DELAYED'].includes(order?.status)) return true;
    if ((PARTIALLY_DISPATCHED_ORDER_STATUSES as readonly string[]).includes(order?.status))
      return Array.isArray(order.shipmentUnits) && order.shipmentUnits.length > 0;
    return handoff && ['ASSIGNED', 'PICKING_UP', 'PICKED_UP', 'IN_TRANSIT', 'RETURNING'].includes(order?.status); // status-literal-ok: trạng thái đơn/kiện của order-service
  }

  private assertManualOrderEligible(order: any): void {
    if (order?.status === 'PAYMENT_PENDING') throw new ConflictException('ORDER_PAYMENT_PENDING');
    if (!this.isDispatchOrderEligible(order)) throw new ConflictException({ code: 'ORDER_NOT_ELIGIBLE', message: 'Order is not eligible for a new pickup.' });
  }

  private async assertOrderStopsEligible(stops: { orderId: string; shipmentUnitIds?: string[] | null; lat?: number | null; lng?: number | null }[]): Promise<void> {
    const parents = this.uniqueIds(stops.map(stop => stop.orderId.split('_PART_')[0]));
    for (const id of parents) {
      let order: any;
      try {
        const response = await fetch(`${this.orderServiceUrl}/api/v1/orders/${id}`, {
          headers: this.internalHeaders(), signal: AbortSignal.timeout(this.fleetRequestTimeoutMs),
        });
        if (!response.ok) throw new Error('Order unavailable');
        const payload = await response.json(); order = payload?.data ?? payload;
      } catch {
        throw new ConflictException({ code: 'DEPENDENCY_UNAVAILABLE', message: `Order validation failed for ${id}.` });
      }
      if (order?.id !== id) throw new ConflictException('ORDER_IDENTITY_MISMATCH');
      const handoff = await this.orderRepo.findOne({ where: { orderId: id } });
      const parentStops = stops.filter(stop => stop.orderId.split('_PART_')[0] === id);
      const hasHandoff = handoff?.handoffLat != null && handoff?.handoffLng != null
        && parentStops.every(stop => stop.lat != null && stop.lng != null
          && Math.abs(Number(stop.lat) - Number(handoff.handoffLat)) < 0.000001
          && Math.abs(Number(stop.lng) - Number(handoff.handoffLng)) < 0.000001);
      const allUnits: any[] = order.shipmentUnits || [];
      const requested = this.uniqueIds(parentStops.flatMap(stop => stop.shipmentUnitIds || []));
      if (requested.length && requested.some(unitId => !allUnits.some(unit => unit.id === unitId))) throw new ConflictException('ORDER_UNIT_NOT_FOUND');
      const selected = requested.length ? allUnits.filter(unit => requested.includes(unit.id)) : allUnits;
      // Accident events may precede Order's DELAYED update. Preserve an uncollected
      // pickup only when the persisted incident-aborted route proves its provenance.
      let abortedPickup = false;
      if (!hasHandoff && ['ASSIGNED', 'PICKING_UP', ...PARTIALLY_DISPATCHED_ORDER_STATUSES].includes(order.status) // status-literal-ok: trạng thái đơn/kiện của order-service
        && selected.every(unit => ['CREATED', 'ASSIGNED', 'PICKING_UP'].includes(unit.status))) { // status-literal-ok: trạng thái đơn/kiện của order-service
        const aborted = (await this.manifestRepo.find({ where: { status: ManifestStatus.ABORTED_INCIDENT }, relations: { stops: true } })) || [];
        abortedPickup = parentStops.every(stop => aborted.some(manifest => manifest.status === ManifestStatus.ABORTED_INCIDENT && (manifest.stops || []).some(old =>
          old.orderId === id && old.stopType === 'PICKUP' && old.status === StopStatus.CANCELED
          && stop.lat != null && stop.lng != null && old.lat != null && old.lng != null
          && Math.abs(Number(stop.lat) - Number(old.lat)) < 0.000001
          && Math.abs(Number(stop.lng) - Number(old.lng)) < 0.000001
          && (!old.shipmentUnitIds?.length || (stop.shipmentUnitIds?.length
            && stop.shipmentUnitIds.every(unitId => old.shipmentUnitIds!.includes(unitId)))))));
      }
      if (!this.isDispatchOrderEligible(order, hasHandoff || abortedPickup))
        throw new ConflictException({ code: 'ORDER_NOT_ELIGIBLE', message: `Order ${id} is no longer eligible.` });
      if (selected.some(unit => !(abortedPickup && ['ASSIGNED', 'PICKING_UP'].includes(unit.status)) && unit.status !== 'CREATED' && !((order.status === 'DELAYED' || hasHandoff) // status-literal-ok: trạng thái đơn/kiện của order-service
        && ['ASSIGNED', 'PICKING_UP', 'PICKED_UP', 'IN_TRANSIT', 'DELAYED'].includes(unit.status)) // status-literal-ok: trạng thái đơn/kiện của order-service
        && !(hasHandoff && unit.status === 'RETURNING'))) throw new ConflictException('ORDER_UNIT_NOT_ELIGIBLE');
      if (order.status === 'RETURNING' && selected.some(unit => unit.status !== 'RETURNING')) throw new ConflictException('ORDER_UNIT_NOT_ELIGIBLE');
    }
  }

  private addonPickupStops(offer: ManifestAddonOffer) {
    const parents = new Set((offer.newOrderSnapshots || []).map(order => order.parentOrderId || order.orderId));
    const ids = new Set(offer.newOrderIds);
    const pickups = offer.proposedStops.filter(stop => stop.type === 'PICKUP' && !stop.stopId
      && (parents.has(stop.orderId) || ids.has(stop.orderId) || stop.shipmentUnitIds?.some(id => ids.has(id))));
    if (!pickups.length && ids.size) throw new ConflictException('ADDON_ORDER_SNAPSHOT_MISSING');
    return pickups;
  }

  private async assertAddonOrdersEligible(orderIds: string[], pickups?: { orderId: string; shipmentUnitIds?: string[] | null }[]): Promise<void> {
    await this.assertOrderStopsEligible(pickups || orderIds.map(orderId => ({ orderId })));
  }

  /**
   * Khoá giữ ký quỹ dùng chung với order-service (DriverEscrowService#holdForAssignment
   * dựng đúng chuỗi này sau driver.assigned) — giữ ở đây trước thì lời gọi
   * bên đó thành no-op, không bao giờ giữ hai lần.
   */
  private escrowHoldKey(manifestId: string, orderId: string): string {
    return `ESCROW-HOLD:${manifestId}:${orderId}`;
  }

  /** Tiền hàng cần ký quỹ theo từng đơn = tổng declaredValue các stop PICKUP của đơn đó. */
  private escrowHoldsFor(
    manifestId: string,
    pickups: { orderId: string; orderCode?: string | null; declaredValue?: number | string | null }[],
  ): { orderId: string; orderCode: string | null; amount: number; holdKey: string }[] {
    const byOrder = new Map<string, { orderCode: string | null; amount: number }>();
    for (const stop of pickups) {
      const current = byOrder.get(stop.orderId) ?? { orderCode: stop.orderCode ?? null, amount: 0 };
      current.amount += Number(stop.declaredValue) || 0;
      byOrder.set(stop.orderId, current);
    }
    return [...byOrder.entries()]
      .filter(([, hold]) => hold.amount > 0)
      .map(([orderId, hold]) => ({
        orderId,
        orderCode: hold.orderCode,
        amount: hold.amount,
        holdKey: this.escrowHoldKey(manifestId, orderId),
      }));
  }

  /**
   * GIỮ ký quỹ tiền hàng ngay lúc tài xế nhận chuyến / đơn ghép — một giao
   * dịch bên payment-service: đủ tiền thì giữ hết các đơn, thiếu thì không giữ
   * gì. Trước đây chỉ KIỂM số dư ở đây còn việc giữ chạy sau qua
   * driver.assigned, nên giữ thất bại (nhận chuyến rồi nhận ngay đơn ghép —
   * số dư bị tính hai lần, rút tiền chen giữa, payment-service lỗi) mà chuyến
   * vẫn chạy không có ký quỹ.
   *
   * Fail-closed: thiếu tiền → 409 kèm lý do; không gọi được payment-service →
   * 409 "thử lại", không cho nhận nhầm.
   */
  private async holdDriverEscrow(
    driverId: string | null,
    holds: { orderId: string; orderCode: string | null; amount: number; holdKey: string }[],
    context: string,
  ): Promise<void> {
    if (!holds.length) return;
    if (!driverId) {
      throw new ConflictException('Chuyến chưa có tài xế để giữ ký quỹ.');
    }
    let response: Response;
    try {
      response = await fetch(`${this.paymentServiceUrl}/api/v1/payments/driver-escrow/hold-batch`, {
        method: 'POST',
        headers: this.internalHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ driverId, holds }),
      });
    } catch (error: any) {
      this.logger.warn(`Cannot hold driver escrow for ${context}: ${error.message}`);
      throw new ConflictException('Không giữ được ký quỹ tiền hàng lúc này, vui lòng thử lại.');
    }
    if (response.status === 409) {
      const total = holds.reduce((sum, hold) => sum + hold.amount, 0);
      throw new ConflictException(
        `Số dư không đủ để ký quỹ tiền hàng (cần ${total.toLocaleString('vi-VN')}đ). Vui lòng nạp thêm tiền rồi thử nhận đơn lại.`,
      );
    }
    if (!response.ok) {
      this.logger.warn(`Driver escrow hold for ${context} returned HTTP ${response.status}`);
      throw new ConflictException('Không giữ được ký quỹ tiền hàng lúc này, vui lòng thử lại.');
    }
  }

  private get escrowAcceptance(): EscrowAcceptance {
    return new EscrowAcceptance(this.manifestRepo.manager,
      op => this.requestAcceptanceEscrow(op, false),
      async op => { await this.requestAcceptanceEscrow(op, true); });
  }

  private async requestAcceptanceEscrow(op: EscrowAcceptanceOperation, release: boolean): Promise<EscrowReceipt> {
    if (!op.holds.length) return { operationId: op.id, reservations: [] };
    let response: Response;
    try {
      response = await fetch(`${this.paymentServiceUrl}/api/v1/payments/driver-escrow/${release ? 'release-holds' : 'hold-batch'}`, {
        method: 'POST', headers: this.internalHeaders({ 'Content-Type': 'application/json' }),
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ driverId: op.driverId, operationId: op.id,
          holds: op.holds.map(hold => ({ ...hold,
            reservationId: op.receipt?.reservations.find(r => r.holdKey === hold.holdKey)?.reservationId,
          })),
        }),
      });
    } catch (error: any) {
      this.logger.warn(`Escrow operation ${op.id} RPC failed: ${error.message}`);
      throw new ConflictException('Không xử lý được ký quỹ tiền hàng lúc này, vui lòng thử lại.');
    }
    if (!response.ok) throw new ConflictException(`Escrow ${release ? 'compensation' : 'hold'} failed (HTTP ${response.status}); retry later`);
    return release ? { operationId: op.id, reservations: [] } : response.json();
  }

  @Cron('*/15 * * * * *')
  async recoverEscrowAcceptances(): Promise<void> {
    if (this.escrowRecoveryRunning) return;
    this.escrowRecoveryRunning = true;
    try {
      await this.escrowAcceptance.recover();
    } catch (error: any) {
      this.logger.error(`Escrow acceptance recovery failed: ${error.message}`);
    } finally {
      this.escrowRecoveryRunning = false;
    }
  }

  /**
   * Gắn số dư khả dụng của từng tài xế ứng viên vào xe (escrowCapacity) để
   * VRP / bộ chèn đơn ghép không chào cho ai tổng tiền hàng vượt số họ ký quỹ
   * được — trước đây chào xong mới biết thiếu tiền lúc bấm nhận (409), và mỗi
   * lần như vậy đốt một trong số ít lượt chào lại của đơn.
   *
   * Hỏi theo id người dùng IAM (khoá ví chuẩn). payment-service lỗi thì để
   * trống (không giới hạn) — điều phối vẫn chạy, bước giữ ký quỹ lúc nhận
   * chuyến vẫn chặn như cũ.
   */
  private async attachEscrowCapacities(
    vehicles: VehicleInputDto[],
    driverById: Map<string, any>,
  ): Promise<void> {
    const userIdByDriverId = new Map<string, string>();
    for (const vehicle of vehicles) {
      const userId = driverById.get(vehicle.driverId)?.userId;
      if (userId) userIdByDriverId.set(vehicle.driverId, String(userId));
    }
    if (userIdByDriverId.size === 0) return;
    let balances: Record<string, number | string>;
    try {
      const response = await fetch(
        `${this.paymentServiceUrl}/api/v1/payments/internal/driver-balances`,
        {
          method: 'POST',
          headers: this.internalHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ driverIds: [...new Set(userIdByDriverId.values())] }),
          signal: AbortSignal.timeout(3_000),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      balances = await response.json();
    } catch (error: any) {
      this.logger.warn(
        `Could not read driver balances for escrow-aware dispatch (${error.message}); offering without a balance filter.`,
      );
      return;
    }
    let shortOfEscrow = 0;
    for (const vehicle of vehicles) {
      const userId = userIdByDriverId.get(vehicle.driverId);
      const balance = userId != null ? Number(balances[userId]) : NaN;
      if (!Number.isFinite(balance)) continue;
      vehicle.escrowCapacity = balance;
      if (balance <= 0) shortOfEscrow++;
    }
    if (shortOfEscrow > 0) {
      this.logger.log(
        `${shortOfEscrow}/${vehicles.length} candidate driver(s) have no available balance; they only get orders with no declared value.`,
      );
    }
  }

  /**
   * Chặn gán tay khi số dư khả dụng của tài xế nhỏ hơn tiền hàng phải ký quỹ.
   * Đọc số dư cùng nguồn với điều phối tự động; fleet/payment lỗi thì cho qua
   * (bước giữ ký quỹ lúc tài xế nhận chuyến vẫn chặn như cũ).
   */
  private async assertManualAssignEscrow(
    driverId: string,
    declaredValue: number,
    plateNumber: string,
  ): Promise<void> {
    const required = Number(declaredValue) || 0;
    if (required <= 0) return;
    let balance: number;
    try {
      const driverResponse = await fetch(
        `${this.fleetServiceUrl}/api/v1/drivers/${driverId}`,
        { headers: this.internalHeaders(), signal: AbortSignal.timeout(this.fleetRequestTimeoutMs) },
      );
      if (!driverResponse.ok) throw new Error(`fleet HTTP ${driverResponse.status}`);
      const driver = await driverResponse.json();
      const userId = driver?.userId ? String(driver.userId) : null;
      if (!userId) throw new Error('driver has no userId');
      const balanceResponse = await fetch(
        `${this.paymentServiceUrl}/api/v1/payments/internal/driver-balances`,
        {
          method: 'POST',
          headers: this.internalHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ driverIds: [userId] }),
          signal: AbortSignal.timeout(3_000),
        },
      );
      if (!balanceResponse.ok) throw new Error(`payment HTTP ${balanceResponse.status}`);
      const balances: Record<string, number | string> = await balanceResponse.json();
      balance = Number(balances[userId]);
    } catch (error: any) {
      this.logger.warn(
        `Could not read balance of driver ${driverId} for manual assignment (${error.message}); skipping the escrow check.`,
      );
      return;
    }
    if (!Number.isFinite(balance)) return;
    if (balance < required) {
      const vnd = (value: number) => `${Math.round(value).toLocaleString('vi-VN')} đ`;
      throw new ConflictException({
        code: 'INSUFFICIENT_DRIVER_ESCROW',
        message: `Tài xế của xe ${plateNumber} chỉ còn ${vnd(balance)} khả dụng, không đủ ký quỹ tiền hàng ${vnd(required)} của đơn. Hãy chọn tài xế khác.`,
      });
    }
  }

  /**
   * Phòng hờ trước khi tài xế xác nhận LẤY HÀNG: gọi lại đúng lần giữ của
   * chuyến (idempotent theo holdKey). Đã giữ lúc nhận chuyến thì qua ngay;
   * chưa giữ (chuyến tạo trước khi có bước giữ đồng bộ, lỗi lạ) thì giữ bây
   * giờ; không đủ tiền thì không cho lấy hàng — kiện nào lên xe cũng có ký
   * quỹ đứng sau. payment-service lỗi → 503 để outbox của app tự thử lại.
   */
  private async ensurePickupEscrow(stop: ManifestStop): Promise<void> {
    const manifest = await this.manifestRepo.findOne({
      where: { id: stop.manifestId },
      relations: { stops: true },
    });
    if (!manifest) return;
    const holds = this.escrowHoldsFor(
      manifest.id,
      manifest.stops.filter((item) => item.stopType === 'PICKUP' && item.orderId === stop.orderId),
    );
    if (!holds.length) return;
    try {
      await this.holdDriverEscrow(manifest.driverId, holds, `pickup ${stop.id}`);
    } catch (error) {
      if (error instanceof ConflictException && /Số dư không đủ/.test(error.message)) {
        throw new ConflictException(
          `${error.message.replace(' rồi thử nhận đơn lại', ' rồi xác nhận lấy hàng lại')}`,
        );
      }
      throw new ServiceUnavailableException('Chưa xác nhận được ký quỹ tiền hàng, vui lòng thử lại.');
    }
  }

  private async synchronizeFleetDriverStatus(
    driverId: string | null,
    status: 'AVAILABLE' | 'BUSY',
    reason: string,
  ): Promise<void> {
    if (!driverId) return;

    const response = await fetch(
      `${this.fleetServiceUrl}/api/v1/drivers/${driverId}/status`,
      {
        method: 'PATCH',
        headers: this.internalHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ status }),
        signal: AbortSignal.timeout(this.fleetRequestTimeoutMs),
      },
    );
    if (!response.ok) {
      throw new Error(`Fleet status update returned HTTP ${response.status}`);
    }
    this.logger.log(`Fleet driver ${driverId} set to ${status} (${reason}).`);
  }

  /**
   * Repairs a failed terminal-state Fleet update without releasing a driver
   * who has since accepted another manifest. The immediate completion/cancel
   * path remains the fast path; this is its bounded recovery net.
   */
  @Cron('30 */5 * * * *')
  async reconcileTerminalManifestFleetStatus(): Promise<void> {
    if (this.fleetStatusReconciliationRunning) {
      this.logger.warn(
        'Skipping Fleet-status reconciliation because the previous run is still active.',
      );
      return;
    }
    this.fleetStatusReconciliationRunning = true;
    try {
      const terminalManifests = await this.manifestRepo.find({
        where: { status: In([...CLOSED_MANIFEST_STATUSES]) },
        select: {
          id: true,
          manifestCode: true,
          driverId: true,
          vehicleId: true,
          status: true,
        },
      });
      const candidates = new Map<string, Manifest>();
      for (const manifest of terminalManifests) {
        if (manifest.driverId && manifest.vehicleId) {
          candidates.set(manifest.driverId, manifest);
        }
      }

      for (const [driverId, terminalManifest] of candidates) {
        const activeManifestCount = await this.manifestRepo.count({
          where: [
            { driverId, status: ManifestStatus.OFFERED },
            { driverId, status: ManifestStatus.ASSIGNED },
            { driverId, status: ManifestStatus.IN_PROGRESS },
          ],
        });
        if (activeManifestCount > 0) {
          continue;
        }
        await this.restoreFleetAvailabilityIfSafe(terminalManifest);
      }
    } catch (error: any) {
      this.logger.error(`Fleet-status reconciliation failed: ${error.message}`);
    } finally {
      this.fleetStatusReconciliationRunning = false;
    }
  }

  private async restoreFleetAvailabilityIfSafe(
    terminalManifest: Manifest,
  ): Promise<void> {
    const { driverId, vehicleId } = terminalManifest;
    if (!driverId || !vehicleId) return;
    try {
      const response = await fetch(
        `${this.fleetServiceUrl}/api/v1/drivers/${driverId}`,
        {
          headers: this.internalHeaders(),
          signal: AbortSignal.timeout(this.fleetRequestTimeoutMs),
        },
      );
      if (!response.ok) {
        throw new Error(`Fleet returned HTTP ${response.status}`);
      }
      const driver = await response.json();
      if (driver.status !== 'BUSY') {
        return;
      }
      // Do not overwrite a valid BUSY state associated with a changed vehicle.
      if (driver.currentVehicleId !== vehicleId) {
        this.logger.warn(
          `Fleet driver ${driverId} remains BUSY on a different vehicle; skipping reconciliation.`,
        );
        return;
      }
      await this.synchronizeFleetDriverStatus(
        driverId,
        'AVAILABLE',
        `reconciled terminal ${terminalManifest.manifestCode}`,
      );
    } catch (error: any) {
      this.logger.error(
        `Fleet availability reconciliation failed for manifest ${terminalManifest.manifestCode}: ${error.message}`,
      );
    }
  }

  private resolveRetryContext(
    blacklistedVehicleIds: string[] = [],
    retryContext?: Partial<DispatchRetryContext>,
  ): DispatchRetryContext {
    return {
      attempt: Math.max(1, retryContext?.attempt || 1),
      excludedVehicleIds: this.uniqueIds([
        ...blacklistedVehicleIds,
        ...(retryContext?.excludedVehicleIds || []),
      ]),
      excludedDriverIds: this.uniqueIds(retryContext?.excludedDriverIds || []),
    };
  }

  /**
   * Fast safety-net recovery: catches any CREATED order that fell through
   * (no driver online at creation time, a missed order.created event, a
   * dispatcher restart mid-flight). Runs every 20s instead of every 5min so
   * an order isn't stuck for minutes once a driver becomes available -
   * planAutoDispatch's own duplicate/lock checks make re-running this often
   * safe. Guarded against overlap since a full radius-expansion search can
   * take longer than the tick interval under load.
   */
  @Cron('*/20 * * * * *')
  async recoverUnassignedOrders(ignoreBackoff = false) {
    if (this.isRecoveringUnassignedOrders) {
      this.logger.debug(
        'Previous recovery tick is still running; skipping this tick.',
      );
      return;
    }
    this.isRecoveringUnassignedOrders = true;
    try {
      const waiting = await this.gatherCandidateOrders({ orders: [] });
      const orders = await this.limitRecoveryBatch(waiting, ignoreBackoff);
      if (orders && orders.length > 0) {
        let dispatchNow = orders;
        let batchDue = false;
        if (this.peakHourBatch) {
          try {
            ({ dispatchNow, batchDue } =
              await this.peakHourBatch.intercept(orders));
          } catch (err) {
            this.logger.warn(
              `Peak-hour batch unavailable, dispatching greedily: ${(err as Error).message}`,
            );
          }
        }
        if (dispatchNow.length > 0) {
          this.logger.log(
            `Found ${dispatchNow.length} unassigned CREATED order unit(s). Triggering auto-dispatch.`,
          );
          await this.planAutoDispatch({ orders: dispatchNow });
        }
        // EXPRESS above always goes first; the batch runs after it in the same tick.
        if (batchDue) await this.peakHourBatch!.dispatchDueBatch();
      }
    } catch (err: any) {
      this.logger.error(`Periodic recovery failed: ${err.message}`);
    } finally {
      this.isRecoveringUnassignedOrders = false;
    }
  }

  /**
   * Giới hạn lượt điều phối lại: lùi dần theo số lần thử và tối đa N đơn cha
   * mỗi lượt (xem recovery-batch.ts). Lỗi đọc dispatcher_orders thì giữ nguyên
   * danh sách — không được làm đơn bị bỏ quên.
   */
  private async limitRecoveryBatch(
    orders: OrderInputDto[] | undefined,
    ignoreBackoff: boolean,
  ): Promise<OrderInputDto[]> {
    if (!orders || orders.length === 0) return orders ?? [];
    let meta = new Map<string, RecoveryAttemptMeta>();
    try {
      const parents = this.uniqueIds(orders.map(parentIdOf));
      const rows = await this.orderRepo.find({
        where: { orderId: In(parents) },
        select: { orderId: true, dispatchAttemptCount: true, lastDispatchAttemptAt: true, createdAt: true },
      });
      meta = new Map(rows.map((row) => [row.orderId, {
        attempts: row.dispatchAttemptCount ?? 0,
        lastAttemptAt: row.lastDispatchAttemptAt ?? null,
        createdAt: row.createdAt ?? null,
      }]));
    } catch (err) {
      this.logger.warn(`Could not read dispatch attempts, recovering without backoff: ${(err as Error).message}`);
    }
    const { selected, deferred, capped } = selectRecoveryBatch(
      orders, meta, new Date(), DEFAULT_RECOVERY_BATCH_OPTIONS, ignoreBackoff);
    if (deferred > 0 || capped > 0) {
      this.logger.log(
        `Recovery batch: ${selected.length} unit(s) this tick; ${deferred} order(s) backing off, ${capped} left for later ticks.`,
      );
    }
    return selected;
  }

  /**
   * Fire-and-forget accelerant for recoverUnassignedOrders(): called from
   * places where the fleet just became more capable of taking an order
   * (a driver came online, GPS came back, a BUSY driver freed capacity by
   * finishing a stop) so a WAITING order doesn't sit until the next 20s
   * tick. Safe to call liberally - recoverUnassignedOrders() already
   * no-ops when a run is in flight and is cheap when nothing is waiting.
   */
  triggerFastRecoveryCheck(reason: string): void {
    this.logger.debug(`Fast recovery check triggered: ${reason}`);
    // Đội xe vừa có thêm khả năng nhận: thử lại ngay, bỏ qua khoảng chờ lùi dần.
    this.recoverUnassignedOrders(true).catch((err: any) =>
      this.logger.error(
        `Fast recovery check (${reason}) failed: ${err.message}`,
      ),
    );
  }

  /**
   * Durable timeout recovery for initial manifest offers. Unlike setTimeout,
   * this also processes offers that were created before a Dispatcher restart.
   */
  @Cron('*/5 * * * * *')
  async expireOfferedManifests() {
    const expiredOffers = await this.manifestRepo.find({
      where: {
        status: ManifestStatus.OFFERED,
        offerExpiresAt: LessThanOrEqual(new Date()),
      },
      select: { id: true },
    });

    for (const manifest of expiredOffers) {
      await this.expireManifestOffer(manifest.id);
    }
  }

  /**
   * Groups nearby pickup points before searching for drivers. This is a
   * deterministic geographic cluster, not a persistent zone: the current
   * batch is clustered by pickup proximity and each cluster gets its own
   * Redis GEO radius search around the cluster centroid.
   */
  private clusterOrdersByPickup(orders: OrderInputDto[]): PickupCluster[] {
    const clusters: PickupCluster[] = [];
    const orderedInputs = [...orders].sort((left, right) => {
      const latDiff = left.pickup.lat - right.pickup.lat;
      if (latDiff !== 0) return latDiff;
      const lngDiff = left.pickup.lng - right.pickup.lng;
      if (lngDiff !== 0) return lngDiff;
      return left.orderId.localeCompare(right.orderId);
    });

    for (const order of orderedInputs) {
      let nearestCluster: PickupCluster | null = null;
      let nearestDistanceKm = Number.POSITIVE_INFINITY;

      for (const cluster of clusters) {
        const distanceKm = haversineKm(
          order.pickup.lat,
          order.pickup.lng,
          cluster.centerLat,
          cluster.centerLng,
        );
        if (
          distanceKm <= this.pickupClusterRadiusKm &&
          distanceKm < nearestDistanceKm
        ) {
          nearestCluster = cluster;
          nearestDistanceKm = distanceKm;
        }
      }

      if (!nearestCluster) {
        clusters.push({
          centerLat: order.pickup.lat,
          centerLng: order.pickup.lng,
          orders: [order],
        });
        continue;
      }

      nearestCluster.orders.push(order);
      nearestCluster.centerLat =
        nearestCluster.orders.reduce((sum, item) => sum + item.pickup.lat, 0) /
        nearestCluster.orders.length;
      nearestCluster.centerLng =
        nearestCluster.orders.reduce((sum, item) => sum + item.pickup.lng, 0) /
        nearestCluster.orders.length;
    }

    return clusters;
  }

  /**
   * Entry point for a freshly created order. While peak batching is active,
   * STANDARD units stay CREATED for the next recovery tick to batch; EXPRESS
   * (and everything off-peak, or when the batch state is unreadable) goes now.
   */
  async dispatchNewOrders(orders: OrderInputDto[]) {
    let dispatchNow = orders;
    if (this.peakHourBatch) {
      try {
        if (await this.peakHourBatch.isActive()) {
          dispatchNow = orders.filter((o) => this.isExpressOrder(o));
          if (dispatchNow.length < orders.length) {
            this.logger.log(
              `Peak batch active: ${orders.length - dispatchNow.length} new order unit(s) left for the next batch.`,
            );
          }
        }
      } catch (err) {
        this.logger.warn(
          `Peak-hour batch unavailable, dispatching new order now: ${(err as Error).message}`,
        );
      }
    }
    if (dispatchNow.length === 0) return null;
    return this.coalesceNewOrders(dispatchNow);
  }

  /** Xếp đơn vào lượt điều phối đơn mới; xong khi lượt chứa đơn này chạy xong. */
  private coalesceNewOrders(orders: OrderInputDto[]): Promise<any> {
    return new Promise((resolve, reject) => {
      this.pendingNewOrders.push({ orders, resolve, reject });
      if (!this.drainingNewOrders) {
        this.drainingNewOrders = true;
        void this.drainNewOrders();
      }
    });
  }

  private async drainNewOrders(): Promise<void> {
    try {
      while (this.pendingNewOrders.length > 0) {
        const batch = this.takeNewOrderBatch();
        try {
          const result = await this.planAutoDispatch({
            orders: batch.flatMap((entry) => entry.orders),
          });
          batch.forEach((entry) => entry.resolve(result));
        } catch (err) {
          batch.forEach((entry) => entry.reject(err));
        }
      }
    } finally {
      // Đặt lại cùng tick với lần kiểm hàng rỗng: đơn xếp vào sau đó sẽ mở lượt mới.
      this.drainingNewOrders = false;
    }
  }

  /**
   * Lấy các đơn đầu hàng (giữ nguyên đơn, không tách kiện) tới tối đa
   * DISPATCH_NEW_ORDER_BATCH_MAX_UNITS kiện. Đơn có toạ độ sai đi riêng: một
   * lượt có toạ độ sai bị planAutoDispatch từ chối cả lượt.
   */
  private takeNewOrderBatch(): PendingNewOrders[] {
    const hasValidCoordinates = (entry: PendingNewOrders) =>
      entry.orders.every(
        (o) =>
          isValidCoordinate(o.pickup?.lat, o.pickup?.lng) &&
          isValidCoordinate(o.delivery?.lat, o.delivery?.lng),
      );
    if (!hasValidCoordinates(this.pendingNewOrders[0])) {
      return [this.pendingNewOrders.shift()!];
    }
    const batch: PendingNewOrders[] = [];
    let units = 0;
    for (let i = 0; i < this.pendingNewOrders.length; ) {
      const entry = this.pendingNewOrders[i];
      if (!hasValidCoordinates(entry)) {
        i += 1;
        continue;
      }
      if (batch.length > 0 && units + entry.orders.length > this.newOrderBatchMaxUnits) break;
      batch.push(entry);
      units += entry.orders.length;
      this.pendingNewOrders.splice(i, 1);
    }
    return batch;
  }

  /** Every dispatchable order unit right now (same source as the recovery cron). */
  listDispatchableOrders(): Promise<OrderInputDto[]> {
    return this.gatherCandidateOrders({ orders: [] });
  }

  /** Pickup-proximity groups, same clustering planAutoDispatch uses. */
  clusterOrdersForBatch(orders: OrderInputDto[]): OrderInputDto[][] {
    return this.clusterOrdersByPickup(orders).map((cluster) => cluster.orders);
  }

  /** Load eligible orders server-side before entering the internal snapshot workflow. */
  async planAutoDispatchFromHttp(input: unknown) {
    const request = HttpAutoDispatchPlanRequest.parse(input);
    const orders = await this.gatherCandidateOrders(request);
    if (!orders.length) {
      return {
        success: true,
        message: 'No pending CREATED orders found to dispatch.',
        totalManifests: 0,
        manifests: [],
      };
    }
    return this.planAutoDispatch({ ...request, orders });
  }

  /** Main internal auto-dispatch workflow, including trusted event/recovery snapshots. */
  async planAutoDispatch(
    request: AutoDispatchPlanRequest,
    blacklistedVehicleIds: string[] = [],
    retryContext?: Partial<DispatchRetryContext>,
    skipPickupClustering = false,
  ) {
    request = request || ({} as any);
    const resolvedRetryContext = this.resolveRetryContext(
      blacklistedVehicleIds,
      retryContext,
    );
    this.logger.log('Starting Auto-Dispatch Optimization process...');

    // 1. Gather Candidate Orders
    const candidateOrders = await this.gatherCandidateOrders(request);
    request.orders = candidateOrders; // Sync it to request object for passing around

    if (!candidateOrders || candidateOrders.length === 0) {
      return {
        success: true,
        message: 'No pending CREATED orders found to dispatch.',
        totalManifests: 0,
        manifests: [],
      };
    }

    const invalidPickupOrders = candidateOrders.filter(
      (o) => !isValidCoordinate(o.pickup.lat, o.pickup.lng),
    );
    if (invalidPickupOrders.length > 0) {
      return {
        success: false,
        message: 'INVALID_PICKUP_COORDINATES',
        invalidOrderIds: invalidPickupOrders.map((o) => o.orderId),
        totalManifests: 0,
        manifests: [],
        failures: invalidPickupOrders.map((o) => ({
          orderId: o.orderId,
          code: 'INVALID_PICKUP_COORDINATES',
          stage: 'validation',
          retryable: false,
        })),
      };
    }

    const invalidDeliveryOrders = candidateOrders.filter(
      (o) => !isValidCoordinate(o.delivery.lat, o.delivery.lng),
    );
    if (invalidDeliveryOrders.length > 0) {
      return {
        success: false,
        message: 'INVALID_DELIVERY_COORDINATES',
        invalidOrderIds: invalidDeliveryOrders.map((o) => o.orderId),
        totalManifests: 0,
        manifests: [],
        failures: invalidDeliveryOrders.map((o) => ({
          orderId: o.orderId,
          code: 'INVALID_DELIVERY_COORDINATES',
          stage: 'validation',
          retryable: false,
        })),
      };
    }

    // Apply each order's declined-offer exclusions to every dispatch entry point.
    if (!retryContext?.declinedOffersApplied) {
      const declinedByParent =
        await this.findRecentlyDeclinedOffers(candidateOrders);
      if (declinedByParent.size > 0) {
        return this.planWithDeclinedOfferExclusions(
          request,
          candidateOrders,
          declinedByParent,
          blacklistedVehicleIds,
          retryContext,
          skipPickupClustering,
        );
      }
    }

    // EXPRESS: mỗi đơn hỏa tốc là một lần dispatch riêng, chạy TRƯỚC đơn thường
    // để giành tài xế rảnh gần nhất. Không bao giờ để VRP gộp đơn EXPRESS với
    // đơn khác, kể cả với một đơn EXPRESS khác. Các kiện của cùng một đơn vẫn đi
    // chung một lần gọi; VRP chỉ tách sang xe thứ hai khi một xe không chở hết,
    // và mỗi xe đó vẫn là một chuyến EXPRESS riêng.
    const expressGroups = this.groupExpressOrdersByParent(candidateOrders);
    const isSingleExpressBatch =
      expressGroups.length === 1 &&
      expressGroups[0].length === candidateOrders.length;
    if (expressGroups.length > 0 && !isSingleExpressBatch) {
      const results: any[] = [];
      for (const group of expressGroups) {
        results.push(
          await this.planAutoDispatch(
            { ...request, orders: group },
            blacklistedVehicleIds,
            retryContext,
            true,
          ),
        );
      }
      const standardOrders = candidateOrders.filter(
        (order) => !this.isExpressOrder(order),
      );
      if (standardOrders.length > 0) {
        results.push(
          await this.planAutoDispatch(
            { ...request, orders: standardOrders },
            blacklistedVehicleIds,
            retryContext,
            skipPickupClustering,
          ),
        );
      }
      return this.mergeDispatchResults(
        results,
        `Planned ${expressGroups.length} EXPRESS order(s) ahead of ${standardOrders.length} standard order unit(s).`,
      );
    }
    const isExpressBatch = isSingleExpressBatch;

    if (!skipPickupClustering && !isExpressBatch) {
      const pickupClusters = this.clusterOrdersByPickup(candidateOrders);
      if (pickupClusters.length > 1) {
        this.logger.log(
          `Split ${candidateOrders.length} order unit(s) into ${pickupClusters.length} pickup clusters at ${this.pickupClusterRadiusKm}km.`,
        );
        const clusterResults: any[] = [];

        // Process clusters serially. A manifest offered to the first cluster is
        // already a durable resource lock when the next cluster is evaluated.
        for (const [index, cluster] of pickupClusters.entries()) {
          this.logger.log(
            `Planning pickup cluster ${index + 1}/${pickupClusters.length} (${cluster.orders.length} order unit(s), center ${cluster.centerLat.toFixed(5)},${cluster.centerLng.toFixed(5)}).`,
          );
          clusterResults.push(
            await this.planAutoDispatch(
              { ...request, orders: cluster.orders },
              blacklistedVehicleIds,
              retryContext,
              true,
            ),
          );
        }

        return this.mergeDispatchResults(
          clusterResults,
          `Planned ${clusterResults.flatMap((result) => result.manifests || []).length} manifest(s) across ${pickupClusters.length} pickup clusters.`,
        );
      }
    }

    const centerLng = candidateOrders[0]?.pickup?.lng;
    const centerLat = candidateOrders[0]?.pickup?.lat;

    // Busy vehicles are handled by the insertion router: it merges the new
    // orders into the running route (and may re-sequence the remaining stops)
    // as long as no existing delivery arrives more than the tolerance later.
    // Only what it cannot place continues to the VRP with idle vehicles.
    // EXPRESS never rides along on someone else's route: idle vehicles only.
    // Kiện còn sót của một đơn đã có kiện khác trên chuyến đang chạy (đơn quá
    // tải một xe, bị chia): không ghép vào xe đang chạy — ghép vào đúng xe đó
    // nghĩa là bắt tài xế giao xong rồi quay lại lấy lượt hai trong khi có thể
    // đang có xe rảnh. Để VRP chia cho xe rảnh; không có xe rảnh thì chờ vòng
    // sau (tài xế kia xong chuyến sẽ thành xe rảnh).
    const splitParentIds = await this.parentOrdersOnLiveManifests(candidateOrders);
    const insertableOrders = candidateOrders.filter(
      (order) => !order.parentOrderId || !splitParentIds.has(order.parentOrderId),
    );
    const addon = isExpressBatch || insertableOrders.length === 0
      ? { offers: [] as ManifestAddonOffer[], acceptedOrderIds: new Set<string>() }
      : await this.offerAddonInsertions(
          insertableOrders,
          centerLng,
          centerLat,
          resolvedRetryContext,
        );
    const orders = candidateOrders.filter(
      (order) => !addon.acceptedOrderIds.has(order.orderId),
    );
    if (addon.acceptedOrderIds.size > 0) {
      await this.markOrdersDispatched(
        this.toParentOrderIds([...addon.acceptedOrderIds], candidateOrders),
      );
    }
    if (orders.length === 0) {
      return {
        success: true,
        message: `Offered ${addon.offers.length} add-on route change(s).`,
        totalManifests: 0,
        totalOrdersDispatched: candidateOrders.length,
        unassignedOrderIds: [],
        manifests: [],
        addonOffers: addon.offers,
      };
    }

    let currentRadius = 3;
    const maxRadius = isExpressBatch
      ? Math.max(currentRadius, this.expressMaxSearchRadiusKm)
      : this.standardMaxSearchRadiusKm;
    const step = 2;
    let vrpResult = null;
    let vehicles: VehicleInputDto[] = [];
    // Kết quả tốt nhất (xếp được nhiều kiện nhất) qua các bán kính. Xếp được
    // một phần thì vẫn mở rộng tiếp: đơn quá tải một xe cần thêm xe ở xa hơn,
    // dừng ở xe gần nhất là bỏ sót tài xế rảnh cách vài km.
    let bestResult: any = null;
    let bestAssigned = 0;
    let lastVehicleCount = -1;

    let dependencyError = false;

    // 2 & 3. Auto-expanding radius loop
    while (currentRadius <= maxRadius) {
      this.logger.log(
        `Searching for vehicles within ${currentRadius}km radius...`,
      );
      try {
        vehicles = await this.gatherAvailableVehicles(
          request,
          centerLng,
          centerLat,
          currentRadius,
          resolvedRetryContext.excludedVehicleIds,
          resolvedRetryContext.excludedDriverIds,
        );
      } catch (err: any) {
        if (err.message === 'DEPENDENCY_UNAVAILABLE') {
          dependencyError = true;
          break;
        }
        throw err;
      }

      if (vehicles && vehicles.length > 0 && vehicles.length === lastVehicleCount) {
        // Bán kính rộng hơn nhưng không thêm xe nào: VRP sẽ trả đúng kết quả cũ.
      } else if (vehicles && vehicles.length > 0) {
        lastVehicleCount = vehicles.length;
        try {
          // Preprocess and automatically split oversized orders if needed
          const effectiveOrders = this.preprocessOrdersForSplitting(
            orders,
            vehicles,
          );
          vrpResult = await this.callAiRoutingVrp(effectiveOrders, vehicles);
          if (
            vrpResult &&
            vrpResult.manifests &&
            vrpResult.manifests.length > 0
          ) {
            const assigned = this.countPlannedOrders(vrpResult, effectiveOrders);
            if (assigned > bestAssigned) {
              bestResult = vrpResult;
              bestAssigned = assigned;
            }
            if (assigned >= effectiveOrders.length) {
              this.logger.log(
                `AI Routing successfully assigned orders within ${currentRadius}km (Orders evaluated: ${effectiveOrders.length}).`,
              );
              break; // Found valid assignment
            }
            const availableInFleet = this.lastVehicleSearchDiagnostics?.availableDrivers;
            if (availableInFleet != null && vehicles.length >= availableInFleet) {
              // Mọi tài xế rảnh của cả đội đã nằm trong lần xét này.
              this.logger.log(
                `AI Routing assigned ${assigned}/${effectiveOrders.length} order unit(s); every available driver was already considered.`,
              );
              break;
            }
            this.logger.log(
              `AI Routing assigned ${assigned}/${effectiveOrders.length} order unit(s) within ${currentRadius}km. Expanding radius for the rest...`,
            );
          } else {
            this.logger.log(
              `Vehicles found in ${currentRadius}km, but AI Routing could not assign (capacity/route issues). Expanding radius...`,
            );
          }
        } catch (err: any) {
          if (err instanceof ServiceUnavailableException
            && (err.getResponse() as any)?.code === 'VRP_VALIDATION_UNAVAILABLE') throw err;
          if (err.message === 'DEPENDENCY_UNAVAILABLE' || err.code === 'ECONNREFUSED' || err.status === 502 || err.status === 503 || err.status === 504) {
            dependencyError = true;
            break;
          }
          this.logger.warn(
            `AI Routing failed at radius ${currentRadius}km: ${err.message}`,
          );
        }
      } else {
        const diagnostics = this.lastVehicleSearchDiagnostics;
        if (diagnostics?.availableDrivers === 0) {
          // No free driver exists anywhere in the fleet right now — the count
          // is radius-independent (fleet-wide fetch), so expanding further
          // can't help this loop. Busy drivers are handled earlier by the
          // add-on insertion step, not here.
          this.logger.log(
            'No AVAILABLE driver online in the whole fleet. Stopping radius expansion early.',
          );
          break;
        }
        this.logger.log(
          `No vehicles found in ${currentRadius}km. Expanding radius...`,
        );
      }

      currentRadius += step;
    }
    vrpResult = bestResult;

    if (
      !vrpResult ||
      !vrpResult.manifests ||
      vrpResult.manifests.length === 0
    ) {
      const pendingOrderIds = orders.map((o) => o.orderId);
      const pendingParentOrderIds = this.toParentOrderIds(
        pendingOrderIds,
        orders,
      );
      const waitingReason = this.classifyWaitingReason(
        isExpressBatch,
        dependencyError,
      );
      await this.markOrdersWaitingForDriver(
        pendingParentOrderIds,
        waitingReason,
      );
      await this.notifyManualInterventionRequired({
        orderIds: pendingOrderIds,
        reason: `${isExpressBatch ? 'Đơn HỎA TỐC chưa có tài xế rảnh: ' : ''}${this.describeWaitingReason(waitingReason)} (đã mở rộng bán kính quét đến ${maxRadius}km, loại trừ ${blacklistedVehicleIds.length} xe từ chối).`,
        zoneId: request.zoneId || 'HCM-ALL',
      }, orders);

      let finalCode = 'NO_CAPACITY';
      if (dependencyError) {
        finalCode = 'DEPENDENCY_UNAVAILABLE';
      } else if (this.lastVehicleSearchDiagnostics?.availableDrivers === 0) {
        finalCode = 'NO_AVAILABLE_DRIVER';
      } else if (this.lastVehicleSearchDiagnostics?.freshLocationDrivers === 0) {
        finalCode = 'NO_FRESH_LOCATION';
      } else if (vehicles.length === 0) {
        finalCode = 'NO_DRIVER_IN_RADIUS';
      }

      if (finalCode === 'NO_CAPACITY')
        await this.emitNoSingleVehicleCapacityEvents(orders, vehicles);

      return {
        success: addon.acceptedOrderIds.size > 0,
        message:
          'No vehicles could be assigned after expanding search radius to maximum limit.',
        totalManifests: 0,
        totalOrdersDispatched: addon.acceptedOrderIds.size,
        unassignedOrderIds: pendingOrderIds,
        waitingReason,
        manifests: [],
        addonOffers: addon.offers,
        failures: pendingOrderIds.map((orderId) => ({
          orderId,
          code: finalCode,
          stage: 'dispatch',
          retryable: true,
          radiusReachedKm: Math.min(currentRadius, maxRadius),
        })),
      };
    }

    return this.persistVrpResult(
      vrpResult,
      orders,
      vehicles,
      request,
      resolvedRetryContext,
      isExpressBatch,
      addon,
    );
  }

  /** Steps 4–5 of planAutoDispatch: persist a VRP result as offers and update order tracking. */
  private async persistVrpResult(
    vrpResult: any,
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
    request: AutoDispatchPlanRequest,
    resolvedRetryContext: DispatchRetryContext,
    isExpressBatch: boolean,
    addon: { offers: ManifestAddonOffer[]; acceptedOrderIds: Set<string> },
  ) {
    // 4. Persist new manifests. Changes to an active manifest are staged as an
    // add-on offer and do not alter its route until the driver accepts.
    const savedManifests: Manifest[] = [];
    const addonOffers: ManifestAddonOffer[] = [...addon.offers];

    for (const plan of vrpResult.manifests) {
      const activeManifest = await this.manifestRepo.findOne({
        where: [
          { vehicleId: plan.vehicleId, status: ManifestStatus.IN_PROGRESS },
          { vehicleId: plan.vehicleId, status: ManifestStatus.ASSIGNED },
        ],
      });
      const newPlanOrderIds = this.getNewPlanOrderIds(plan.orderIds, orders);
      const hasNewOrders = newPlanOrderIds.length > 0;

      if (activeManifest) {
        if (!hasNewOrders) {
          this.logger.log(
            `Skipping route overwrite for active manifest ${activeManifest.manifestCode}; no new orders were added.`,
          );
          continue;
        }

        if (!activeManifest.driverId || !activeManifest.vehicleId) {
          this.logger.warn(
            `Cannot create add-on offer for manifest ${activeManifest.id}: driver or vehicle is missing.`,
          );
          continue;
        }

        // The vehicle picked up a route between the candidate search and now.
        // An EXPRESS order must not become an add-on, and an EXPRESS route
        // takes nothing else; the order stays open for the next cycle.
        if (isExpressBatch || activeManifest.serviceType === 'EXPRESS') {
          this.logger.warn(
            `Skipping add-on offer for ${activeManifest.manifestCode}: EXPRESS orders and routes are never merged.`,
          );
          continue;
        }

        const existingOffer = await this.addonOfferRepo.findOne({
          where: { manifestId: activeManifest.id, status: AddonOfferStatus.PENDING },
        });
        if (existingOffer) {
          this.logger.log(
            `Active manifest ${activeManifest.manifestCode} already has pending add-on offer ${existingOffer.id}.`,
          );
          continue;
        }

        const offer = this.addonOfferRepo.create({
          manifestId: activeManifest.id,
          driverId: activeManifest.driverId,
          vehicleId: activeManifest.vehicleId,
          baseManifestVersion: activeManifest.version,
          newOrderIds: newPlanOrderIds,
          newOrderSnapshots: this.getSourceOrdersForPlan(
            newPlanOrderIds,
            orders,
          ),
          proposedStops: this.buildStopSnapshots(plan, orders, vehicles),
          proposedMetrics: this.buildAddonOfferMetrics(plan, activeManifest),
          status: AddonOfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 60_000),
        });
        let savedOffer: ManifestAddonOffer;
        try {
          savedOffer = await this.persistReservedAddonOffer(offer);
        } catch (error: any) {
          // The partial unique index protects against two dispatch workers
          // offering conflicting route changes for the same manifest.
          this.logger.warn(
            `Could not create add-on offer for ${activeManifest.manifestCode}: ${error.message}`,
          );
          continue;
        }
        addonOffers.push(savedOffer);
        this.dispatchGateway.emitManifestAddonOffered(
          activeManifest.driverId,
          savedOffer,
        );
        this.announceAddonOffer(savedOffer);
        this.logger.log(
          `Created add-on offer ${savedOffer.id} for manifest ${activeManifest.manifestCode}.`,
        );
        continue;
      }

      const savedManifest = await this.persistNewManifest(
        plan,
        orders,
        vehicles,
        request,
        resolvedRetryContext,
        isExpressBatch ? 'EXPRESS' : 'STANDARD',
      );
      if (!savedManifest) continue;
      savedManifests.push(savedManifest);

      // 5. Emit Socket Event to Driver and publish RabbitMQ
      this.notifyCommittedManifestOffer(savedManifest);

      // Delay RMQ events until accepted? Actually we can publish manifest.offered to RMQ if needed.
      // For now, let's wait until accepted to publish driver.assigned.
    }

    // Clear any stale WAITING_FOR_DRIVER tracking for orders actually offered
    // in this batch, and mark the VRP's own leftovers (e.g. capacity) as
    // still waiting so the recovery cron and any status UI stay accurate.
    const unassignedUnitOrderIds = vrpResult.unassignedOrders || [];
    const dispatchedParentOrderIds = this.toParentOrderIds(
      orders
        .map((o) => o.orderId)
        .filter((id) => !unassignedUnitOrderIds.includes(id)),
      orders,
    );
    const unassignedParentOrderIds = this.toParentOrderIds(
      unassignedUnitOrderIds,
      orders,
    );
    await this.markOrdersDispatched(dispatchedParentOrderIds);
    if (unassignedParentOrderIds.length) {
      await this.markOrdersWaitingForDriver(
        unassignedParentOrderIds,
        'NO_CAPACITY',
      );
    }

    return {
      success: true,
      message: `Successfully planned and dispatched ${savedManifests.length} manifest(s).`,
      totalOrdersDispatched:
        addon.acceptedOrderIds.size +
        orders.length -
        (vrpResult.unassignedOrders?.length || 0),
      unassignedOrderIds: vrpResult.unassignedOrders || [],
      manifests: savedManifests,
      addonOffers,
    };
  }

  /**
   * Peak-hour global VRP: every order of the batch against every idle vehicle
   * in one solver call. No add-on insertion and no radius loop. Orders with a
   * recently declined offer are returned as `deferredOrders` so the caller
   * dispatches them through planAutoDispatch, which applies the exclusions.
   * VRP failure/timeout throws so the caller can fall back.
   */
  async planGlobalBatch(
    orders: OrderInputDto[],
    opts: { timeoutMs: number },
  ): Promise<{
    manifests: Manifest[];
    unassignedOrderIds: string[];
    vehiclesConsidered: number;
    deferredOrders: OrderInputDto[];
  }> {
    const declinedByParent = await this.findRecentlyDeclinedOffers(orders);
    const deferredOrders = orders.filter((order) =>
      declinedByParent.has(order.parentOrderId || order.orderId),
    );
    const batchOrders = orders.filter(
      (order) => !deferredOrders.includes(order),
    );
    if (batchOrders.length === 0) {
      return {
        manifests: [],
        unassignedOrderIds: [],
        vehiclesConsidered: 0,
        deferredOrders,
      };
    }

    const centerLat =
      batchOrders.reduce((sum, order) => sum + order.pickup.lat, 0) /
      batchOrders.length;
    const centerLng =
      batchOrders.reduce((sum, order) => sum + order.pickup.lng, 0) /
      batchOrders.length;
    const retryContext = this.resolveRetryContext([], undefined);
    const request: AutoDispatchPlanRequest = { orders: batchOrders };
    const vehicles = await this.gatherAvailableVehicles(
      request,
      centerLng,
      centerLat,
      GLOBAL_BATCH_SEARCH_RADIUS_KM,
      retryContext.excludedVehicleIds,
      retryContext.excludedDriverIds,
    );

    const markAllWaiting = async () => {
      const ids = batchOrders.map((order) => order.orderId);
      await this.markOrdersWaitingForDriver(
        this.toParentOrderIds(ids, batchOrders),
        vehicles.length === 0 ? 'NO_AVAILABLE_DRIVER' : 'NO_CAPACITY',
      );
      return {
        manifests: [],
        unassignedOrderIds: ids,
        vehiclesConsidered: vehicles.length,
        deferredOrders,
      };
    };
    if (vehicles.length === 0) return markAllWaiting();

    const effectiveOrders = this.preprocessOrdersForSplitting(
      batchOrders,
      vehicles,
    );
    const vrpResult = (await this.callAiRoutingVrp(
      effectiveOrders,
      vehicles,
      opts.timeoutMs,
    )) as { manifests?: unknown[]; unassignedOrders?: string[] } | null;
    if (!vrpResult?.manifests?.length) return markAllWaiting();

    const persisted = await this.persistVrpResult(
      vrpResult,
      batchOrders,
      vehicles,
      request,
      retryContext,
      false,
      { offers: [], acceptedOrderIds: new Set<string>() },
    );
    return {
      manifests: persisted.manifests,
      unassignedOrderIds: vrpResult.unassignedOrders ?? [],
      vehiclesConsidered: vehicles.length,
      deferredOrders,
    };
  }

  private isExpressOrder(order: OrderInputDto): boolean {
    return order.serviceType === 'EXPRESS';
  }

  /**
   * Lời chào (chuyến mới hoặc đơn ghép) bị tài xế từ chối hoặc để hết hạn
   * trong DISPATCH_REJECT_COOLDOWN_MINUTES vừa qua, gom theo đơn cha. Suy ra từ
   * manifest REJECTED / add-on offer REJECTED|EXPIRED đã lưu, nên không phụ
   * thuộc lần dispatch nào đang chạy và vẫn đúng sau khi Dispatcher khởi động lại.
   */
  private async findRecentlyDeclinedOffers(
    orders: OrderInputDto[],
  ): Promise<Map<string, DeclinedOfferHistory>> {
    const history = new Map<string, DeclinedOfferHistory>();
    const parentIds = this.uniqueIds(
      orders.map((order) => order.parentOrderId || order.orderId),
    );
    if (parentIds.length === 0) return history;

    // So với NOW() của Postgres: updated_at là timestamp không múi giờ.
    const declinedRecently = Raw(
      (column) => `${column} >= NOW() - make_interval(mins => :cooldownMinutes)`,
      { cooldownMinutes: this.declinedOfferCooldownMinutes },
    );
    const record = (
      parentId: string,
      offerKey: string,
      driverId: string | null,
      vehicleId: string | null,
      seenOffers: Set<string>,
    ) => {
      const entry = history.get(parentId) ?? {
        offerCount: 0,
        driverIds: new Set<string>(),
        vehicleIds: new Set<string>(),
      };
      if (!seenOffers.has(`${parentId}:${offerKey}`)) {
        seenOffers.add(`${parentId}:${offerKey}`);
        entry.offerCount += 1;
      }
      if (driverId) entry.driverIds.add(driverId);
      if (vehicleId) entry.vehicleIds.add(vehicleId);
      history.set(parentId, entry);
    };
    const seenOffers = new Set<string>();

    const [rejectedStops, declinedAddons] = await Promise.all([
      this.stopRepo.find({
        where: {
          orderId: In(parentIds),
          stopType: 'PICKUP',
          manifest: {
            status: ManifestStatus.REJECTED,
            // RETRY_EXHAUSTED ghi đè lý do của lần từ chối cuối cùng.
            offerResolution: In(['DRIVER_REJECTED', 'OFFER_TIMEOUT', 'RETRY_EXHAUSTED']),
            updatedAt: declinedRecently,
          },
        },
        relations: { manifest: true },
      }),
      this.addonOfferRepo.find({
        where: {
          status: In([AddonOfferStatus.REJECTED, AddonOfferStatus.EXPIRED]),
          updatedAt: declinedRecently,
        },
      }),
    ]);

    const wanted = new Set(parentIds);
    for (const stop of rejectedStops ?? []) {
      if (!stop.manifest) continue;
      record(stop.orderId, stop.manifest.id, stop.manifest.driverId, stop.manifest.vehicleId, seenOffers);
    }
    for (const offer of declinedAddons ?? []) {
      const offerParents = this.uniqueIds(
        (offer.newOrderSnapshots || []).map(
          (order) => order.parentOrderId || order.orderId,
        ),
      ).filter((id) => wanted.has(id));
      for (const parentId of offerParents) {
        record(parentId, offer.id, offer.driverId, offer.vehicleId, seenOffers);
      }
    }
    return history;
  }

  /**
   * Dispatch lại các đơn có lịch sử từ chối, mỗi đơn một lượt với danh sách
   * loại trừ của riêng nó; các đơn khác đi chung một lượt. Thứ tự giữ ưu tiên
   * EXPRESS: đơn hỏa tốc bị từ chối → lượt chung (tự xếp EXPRESS trước) → đơn
   * thường bị từ chối.
   */
  private async planWithDeclinedOfferExclusions(
    request: AutoDispatchPlanRequest,
    candidateOrders: OrderInputDto[],
    declinedByParent: Map<string, DeclinedOfferHistory>,
    blacklistedVehicleIds: string[],
    retryContext: Partial<DispatchRetryContext> | undefined,
    skipPickupClustering: boolean,
  ) {
    const parentOf = (order: OrderInputDto) => order.parentOrderId || order.orderId;
    const declinedGroups = new Map<string, OrderInputDto[]>();
    const freshOrders: OrderInputDto[] = [];
    for (const order of candidateOrders) {
      if (!declinedByParent.has(parentOf(order))) {
        freshOrders.push(order);
        continue;
      }
      const group = declinedGroups.get(parentOf(order)) ?? [];
      group.push(order);
      declinedGroups.set(parentOf(order), group);
    }

    const planDeclinedGroup = (parentId: string, group: OrderInputDto[]) => {
      const declined = declinedByParent.get(parentId)!;
      this.logger.log(
        `Order ${parentId}: ${declined.offerCount} offer(s) declined in the last ${this.declinedOfferCooldownMinutes} min; excluding ${declined.driverIds.size} driver(s) from this dispatch.`,
      );
      return this.planAutoDispatch(
        { ...request, orders: group },
        blacklistedVehicleIds,
        {
          attempt: Math.max(retryContext?.attempt || 1, declined.offerCount + 1),
          excludedVehicleIds: this.uniqueIds([
            ...(retryContext?.excludedVehicleIds || []),
            ...declined.vehicleIds,
          ]),
          excludedDriverIds: this.uniqueIds([
            ...(retryContext?.excludedDriverIds || []),
            ...declined.driverIds,
          ]),
          declinedOffersApplied: true,
        },
        skipPickupClustering,
      );
    };

    const groups = [...declinedGroups.entries()];
    const isExpressGroup = ([, group]: [string, OrderInputDto[]]) =>
      group.some((order) => this.isExpressOrder(order));
    const results: any[] = [];
    for (const [parentId, group] of groups.filter(isExpressGroup)) {
      results.push(await planDeclinedGroup(parentId, group));
    }
    if (freshOrders.length > 0) {
      results.push(
        await this.planAutoDispatch(
          { ...request, orders: freshOrders },
          blacklistedVehicleIds,
          { ...retryContext, declinedOffersApplied: true },
          skipPickupClustering,
        ),
      );
    }
    for (const [parentId, group] of groups.filter((entry) => !isExpressGroup(entry))) {
      results.push(await planDeclinedGroup(parentId, group));
    }
    return this.mergeDispatchResults(
      results,
      `Planned ${declinedGroups.size} order(s) with declined-offer exclusions and ${freshOrders.length} other order unit(s).`,
    );
  }

  /** EXPRESS units grouped per parent order, so each order gets its own dispatch run. */
  private groupExpressOrdersByParent(
    orders: OrderInputDto[],
  ): OrderInputDto[][] {
    const groups = new Map<string, OrderInputDto[]>();
    for (const order of orders) {
      if (!this.isExpressOrder(order)) continue;
      const key = order.parentOrderId || order.orderId;
      const group = groups.get(key);
      if (group) group.push(order);
      else groups.set(key, [order]);
    }
    return [...groups.values()];
  }

  private mergeDispatchResults(results: any[], message: string) {
    return {
      success: results.every((result) => result.success),
      message,
      totalOrdersDispatched: results.reduce(
        (total, result) => total + (result.totalOrdersDispatched || 0),
        0,
      ),
      unassignedOrderIds: [
        ...new Set(
          results.flatMap((result) => result.unassignedOrderIds || []),
        ),
      ],
      manifests: results.flatMap((result) => result.manifests || []),
      addonOffers: results.flatMap((result) => result.addonOffers || []),
    };
  }

  private isOrderFromDispatchBatch(
    planOrderId: string,
    sourceOrderId: string,
  ): boolean {
    return (
      planOrderId === sourceOrderId ||
      planOrderId.startsWith(`${sourceOrderId}_PART_`)
    );
  }

  private getNewPlanOrderIds(
    planOrderIds: string[],
    orders: OrderInputDto[],
  ): string[] {
    return planOrderIds.filter((planOrderId) =>
      orders.some((order) =>
        this.isOrderFromDispatchBatch(planOrderId, order.orderId),
      ),
    );
  }

  private getSourceOrdersForPlan(
    planOrderIds: string[],
    orders: OrderInputDto[],
  ): OrderInputDto[] {
    return orders.filter((order) =>
      planOrderIds.some((planOrderId) =>
        this.isOrderFromDispatchBatch(planOrderId, order.orderId),
      ),
    );
  }

  /**
   * Serialises "is this order still free?" + "save the manifest" so two dispatch
   * paths (the 20 s recovery cron and a re-dispatch after a rejection) cannot
   * both turn the same order into a manifest in this process. Cross-instance
   * protection is provided separately by parent-order row locks inside each
   * final persistence transaction; this queue is only a local optimization.
   */
  private manifestPersistQueue: Promise<unknown> = Promise.resolve();

  private async withManifestPersistLock<T>(work: () => Promise<T>): Promise<T> {
    const run = this.manifestPersistQueue.then(work, work);
    this.manifestPersistQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * The open (not rejected/aborted) manifest that already carries any of these
   * shipment units, if any. Matching is per unit, never per parent order: an
   * order with several units may legitimately span several manifests (its units
   * split over vehicles), but each unit rides in exactly one. Orders without
   * shipment units are matched by order id.
   */
  private async findOpenManifestForUnits(
    unitIds: string[],
  ): Promise<Manifest | null> {
    const wanted = new Set(unitIds);
    const openManifests = await this.manifestRepo.find({
      where: [
        { status: ManifestStatus.OFFERED },
        { status: ManifestStatus.ASSIGNED },
        { status: ManifestStatus.IN_PROGRESS },
      ],
      relations: { stops: true },
    });
    for (const manifest of openManifests) {
      for (const stop of manifest.stops || []) {
        if (stop.status === StopStatus.FAILED || stop.status === StopStatus.CANCELED) continue;
        const carried = stop.shipmentUnitIds?.length
          ? stop.shipmentUnitIds
          : [stop.orderId];
        if (carried.some((id) => wanted.has(id))) return manifest;
      }
    }
    return null;
  }

  /** Persists one VRP plan as an OFFERED manifest, or returns null when it must be skipped. */
  private async persistNewManifest(
    plan: any,
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
    request: AutoDispatchPlanRequest,
    resolvedRetryContext: DispatchRetryContext,
    serviceType: 'STANDARD' | 'EXPRESS' = 'STANDARD',
  ): Promise<Manifest | null> {
    if (plan.localFallbackUnverified) throw new ServiceUnavailableException({
      code: 'VRP_VALIDATION_UNAVAILABLE', message: 'Local fallback plan has no authoritative constraint validation.',
    });
    return this.withManifestPersistLock(async () => {
      const claimedBy = await this.findOpenManifestForUnits(
        plan.orderIds || [],
      );
      if (claimedBy) {
        this.logger.warn(
          `Skipping manifest plan for driver ${plan.driverId}: its order(s) already belong to ${claimedBy.manifestCode} (${claimedBy.status}).`,
        );
        return null;
      }

      // Một lượt điều phối có thể chạy vài giây (VRP, nới bán kính) sau khi đã
      // gom đơn và tính danh sách loại trừ. Trong khoảng đó đơn có thể bị huỷ,
      // hoặc tài xế được chào trước đó vừa từ chối (đơn được nhả ra nên kiểm
      // trùng ở trên vẫn qua) — phải kiểm lại ngay trước khi ghi chuyến.
      const planOrders = this.getSourceOrdersForPlan(plan.orderIds || [], orders);
      const parentOrderIds = this.uniqueIds(
        planOrders.map((order) => order.parentOrderId || order.orderId),
      );
      if (parentOrderIds.length > 0) {
        const canceledOrders = await this.orderRepo.count({
          where: { orderId: In(parentOrderIds), dispatchStatus: OrderDispatchStatus.CANCELED },
        });
        if (canceledOrders > 0) {
          this.logger.warn(
            `Skipping manifest plan for driver ${plan.driverId}: ${canceledOrders} of its order(s) were cancelled while planning.`,
          );
          return null;
        }
      }
      const declinedByParent = await this.findRecentlyDeclinedOffers(planOrders);
      const declinedByThisResource = [...declinedByParent.values()].some(
        (declined) =>
          declined.driverIds.has(plan.driverId) ||
          declined.vehicleIds.has(plan.vehicleId),
      );
      if (declinedByThisResource) {
        this.logger.warn(
          `Skipping manifest plan for driver ${plan.driverId}: the driver declined one of its order(s) within the last ${this.declinedOfferCooldownMinutes} min.`,
        );
        return null;
      }

      const pendingResourceOffer = await this.manifestRepo.findOne({
        where: [
          { driverId: plan.driverId, status: ManifestStatus.OFFERED },
          { vehicleId: plan.vehicleId, status: ManifestStatus.OFFERED },
        ],
      });
      if (pendingResourceOffer) {
        this.logger.warn(
          `Skipping manifest plan for driver ${plan.driverId}: resource is already reserved by ${pendingResourceOffer.manifestCode}.`,
        );
        return null;
      }

      const manifestCode = `MNF-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
      const stopSnapshots = this.buildStopSnapshots(plan, orders, vehicles);
      const manifest = this.manifestRepo.create({
        manifestCode,
        driverId: plan.driverId,
        vehicleId: plan.vehicleId,
        zoneId: request.zoneId || 'HCM-ALL',
        status: ManifestStatus.OFFERED,
        serviceType,
        offerExpiresAt: new Date(
          Date.now() + this.manifestOfferTimeoutSeconds * 1_000,
        ),
        offerAttempt: resolvedRetryContext.attempt,
        excludedVehicleIds: resolvedRetryContext.excludedVehicleIds,
        excludedDriverIds: resolvedRetryContext.excludedDriverIds,
        offerResolution: null,
        totalOrders: new Set(stopSnapshots.map((stop) => stop.orderId)).size,
        totalWeight: plan.totalWeightKg,
        totalVolume: plan.totalVolumeCbm,
        totalDistanceKm: plan.totalDistanceKm,
        estimatedDurationMinutes: plan.estimatedMinutes,
        weightUtilizationPercent: plan.weightUtilizationPercent,
        volumeUtilizationPercent: plan.volumeUtilizationPercent,
      });
      try {
        return await this.manifestRepo.manager.transaction(async manager => {
          await lockShipmentUnitReservations(manager, stopSnapshots);
          const manifestRepository = manager.getRepository(Manifest);
          const stopRepository = manager.getRepository(ManifestStop);
          const savedManifest = await manifestRepository.save(manifest);

          const stopsToSave = stopSnapshots.map((stop) =>
            stopRepository.create({
              manifestId: savedManifest.id,
              orderId: stop.orderId,
              shipmentUnitIds: stop.shipmentUnitIds || null,
              orderCode: stop.orderCode || null,
              sequenceOrder: stop.sequence,
              stopType: stop.type,
              address: stop.address || null,
              lat: stop.lat,
              lng: stop.lng,
              weightKg: stop.weightKg || 0,
              volumeCbm: stop.volumeCbm || 0,
              shippingFee: stop.shippingFee || null,
              paymentMethod: stop.paymentMethod || null,
              declaredValue: stop.declaredValue || null,
              businessUserId: stop.businessUserId || null,
              customerName: stop.customerName || null,
              customerPhone: stop.customerPhone || null,
              status: StopStatus.PENDING,
            }),
          );

          await stopRepository.save(stopsToSave);
          savedManifest.stops = stopsToSave;
          return savedManifest;
        });
      } catch (error: any) {
        // Partial unique indexes make OFFERED/ASSIGNED/IN_PROGRESS a durable
        // lock even if two dispatch workers race after candidate selection.
        if (error?.code === '23505') {
          this.logger.warn(
            `Skipping manifest plan for driver ${plan.driverId}: Fleet resource was locked concurrently.`,
          );
          return null;
        }
        if (['55P03', '40P01', '40001'].includes(error?.code))
          throw new ConflictException('UNIT_RESERVATION_BUSY');
        throw error;
      }

    });
  }

  private buildStopSnapshots(
    plan: any,
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
  ): AddonOfferStopSnapshot[] {
    const effectiveOrders = this.preprocessOrdersForSplitting(orders, vehicles);
    const vehicle = vehicles.find((item) => item.vehicleId === plan.vehicleId);

    const snapshots = plan.stops.map((stop: any) => {
      const order =
        effectiveOrders.find((item) => item.orderId === stop.orderId) ||
        orders.find((item) => item.orderId === stop.orderId);
      // Insertion plans echo the persisted stop id, which is the only
      // unambiguous key (one order can have both a pickup and a delivery
      // pending). VRP plans have no stop id, so they still match by order.
      const pendingStop = stop.stopId
        ? vehicle?.pendingStops?.find((item) => item.stopId === stop.stopId)
        : vehicle?.pendingStops?.find((item) => item.orderId === stop.orderId);
      const contactPoint =
        stop.type === 'PICKUP' ? order?.pickup : order?.delivery;
      // Stop mới của chặng hoàn hàng: AI Routing coi là DELIVERY, nhưng thực
      // chất là trả hàng về điểm lấy gốc — không thu tiền ở điểm này.
      const isReturnStop =
        !stop.stopId && order?.returnLeg === true && stop.type === 'DELIVERY';

      return {
        stopId: stop.stopId || undefined,
        status: pendingStop?.status,
        etaMin: stop.etaMin ?? undefined,
        delayMin: stop.delayMin ?? undefined,
        isNew: stop.isNew ? true : undefined,
        // AI routes by a shipment-unit UUID. Persist the parent order UUID
        // and keep the physical IDs separately so cross-service UUID fields
        // never receive synthetic split identifiers.
        orderId: order?.parentOrderId || stop.orderId,
        shipmentUnitIds: order?.shipmentUnitId
          ? [order.shipmentUnitId]
          : pendingStop?.shipmentUnitIds || [],
        orderCode: order?.orderCode || pendingStop?.orderCode || stop.orderCode,
        sequence: stop.sequence,
        type: isReturnStop ? 'RETURN' : stop.type,
        address: stop.address,
        lat: stop.lat,
        lng: stop.lng,
        weightKg: order?.weightKg || pendingStop?.weightKg || 0,
        volumeCbm: order?.volumeCbm || pendingStop?.volumeCbm || 0,
        shippingFee: isReturnStop ? undefined : order?.shippingFee,
        paymentMethod: isReturnStop ? undefined : order?.paymentMethod,
        declaredValue: isReturnStop ? undefined : order?.declaredValue,
        businessUserId: order?.businessUserId,
        customerName: contactPoint?.contactName,
        customerPhone: contactPoint?.contactPhone,
      };
    });

    // A driver performs one pickup/delivery action for all parcels of the
    // same order that were placed on this manifest — but only when VRP
    // actually scheduled them back-to-back. When a single order's units are
    // too bulky to carry together, VRP interleaves them with an intervening
    // delivery (pickup unit A -> deliver A -> pickup unit B -> deliver B) so
    // the vehicle never carries more than one unit's volume/weight at a time;
    // merging those non-adjacent stops here would silently discard that
    // capacity-respecting sequencing and instruct the driver to carry both
    // units at once, which the vehicle may not physically fit. Only merge
    // stops that are directly adjacent in VRP's own sequence, so an
    // interleaved plan stays interleaved.
    const groupedStops: AddonOfferStopSnapshot[] = [];
    let lastKey: string | null = null;
    for (const snapshot of snapshots) {
      const key = `${snapshot.orderId}:${snapshot.type}`;
      const last = groupedStops[groupedStops.length - 1];
      // Existing stops keep their identity (stopId) and are never merged.
      if (last && lastKey === key && !last.stopId && !snapshot.stopId) {
        last.weightKg = (last.weightKg || 0) + (snapshot.weightKg || 0);
        last.volumeCbm = (last.volumeCbm || 0) + (snapshot.volumeCbm || 0);
        // Mỗi kiện mang tiền của riêng nó, nên gộp kiện là cộng tiền.
        last.declaredValue = (Number(last.declaredValue) || 0) + (Number(snapshot.declaredValue) || 0);
        last.shippingFee =
          Math.round(((Number(last.shippingFee) || 0) + (Number(snapshot.shippingFee) || 0)) * 100) / 100;
        last.shipmentUnitIds = Array.from(
          new Set([
            ...(last.shipmentUnitIds || []),
            ...(snapshot.shipmentUnitIds || []),
          ]),
        );
      } else {
        groupedStops.push({
          ...snapshot,
          shipmentUnitIds: [...(snapshot.shipmentUnitIds || [])],
        });
      }
      lastKey = key;
    }
    return groupedStops;
  }

  private buildAddonOfferMetrics(
    plan: any,
    manifest: Manifest,
  ): AddonOfferMetrics {
    return {
      totalOrders: plan.orderIds.length,
      totalWeightKg: plan.totalWeightKg,
      totalVolumeCbm: plan.totalVolumeCbm,
      totalDistanceKm: plan.totalDistanceKm,
      estimatedMinutes: plan.estimatedMinutes,
      weightUtilizationPercent: plan.weightUtilizationPercent,
      volumeUtilizationPercent: plan.volumeUtilizationPercent,
      additionalDistanceKm:
        Math.round((plan.totalDistanceKm - manifest.totalDistanceKm) * 10) / 10,
      additionalMinutes: Math.round(
        plan.estimatedMinutes - manifest.estimatedDurationMinutes,
      ),
    };
  }

  /**
   * Metrics for an offer produced by the insertion router. The additional
   * minutes/km are measured against the route as it is today, not against the
   * manifest totals (which describe the whole trip, not just what is left).
   */
  private buildInsertionMetrics(insertion: any): AddonOfferMetrics {
    const plan = insertion.plan;
    return {
      totalOrders: plan.orderIds.length,
      totalWeightKg: plan.totalWeightKg,
      totalVolumeCbm: plan.totalVolumeCbm,
      totalDistanceKm: plan.totalDistanceKm,
      estimatedMinutes: plan.estimatedMinutes,
      weightUtilizationPercent: plan.weightUtilizationPercent,
      volumeUtilizationPercent: plan.volumeUtilizationPercent,
      additionalDistanceKm:
        Math.round((insertion.additionalDistanceKm || 0) * 10) / 10,
      additionalMinutes: Math.round(insertion.additionalMinutes || 0),
      reordered: Boolean(insertion.reordered),
      firstStopChanged: Boolean(insertion.firstStopChanged),
      previousTargetStopId: insertion.previousFirstStop?.stopId ?? null,
      newTargetStopId: insertion.newFirstStop?.stopId ?? null,
      maxOldDeliveryDelayMin: insertion.maxOldDeliveryDelayMin ?? 0,
    };
  }

  /**
   * Ask the AI Routing insertion router to merge `orders` into a vehicle that
   * is already on the road. Returns null when the router is unreachable — the
   * caller then simply makes no add-on offer (the orders fall through to idle
   * vehicles) instead of guessing a route with a lower-quality fallback.
   */
  /** Tham số chèn đơn chung cho insert-orders và insert-orders-batch. */
  private insertOrdersParams(
    orders: OrderInputDto[],
    options: { maxAdditionalMin?: number | null } = {},
  ) {
    const service = readServiceDurationSeconds();
    return {
      orders,
      // Stopping for any pickup costs a full pickup service time. With
      // only the bare detour tolerance, a new pickup that sits right on
      // the way could never go before an old delivery and was always
      // pushed to after it (deliver order 1, drive back, pick order 2).
      maxDelayMin: this.addonMaxDelayMinutes + service.PICKUP / 60,
      maxAdditionalMin:
        options.maxAdditionalMin === undefined
          ? this.addonMaxExtraMinutes
          : options.maxAdditionalMin,
      serviceMinutes: {
        PICKUP: service.PICKUP / 60,
        DELIVERY: service.DELIVERY / 60,
      },
    };
  }

  /**
   * Thử chèn cùng nhóm đơn vào nhiều xe đang chạy bằng MỘT lời gọi (kiểm thử
   * tải 11/11/2026: gọi insert-orders song song cho từng xe làm ai-routing quá
   * tải, nhiều lời gọi hết thời gian chờ). Kết quả theo đúng thứ tự `vehicles`;
   * xe lỗi/không chèn được là null. ai-routing bản cũ chưa có endpoint (404/405)
   * thì quay về gọi từng xe như trước, để thứ tự deploy hai service không quan trọng.
   */
  private async callAiRoutingInsertBatch(
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
  ): Promise<Array<any | null>> {
    if (vehicles.length === 0) return [];
    try {
      const res = await fetch(
        `${this.aiRoutingUrl}/api/v1/routing/insert-orders-batch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vehicles, ...this.insertOrdersParams(orders) }),
          signal: AbortSignal.timeout(this.aiRoutingInsertBatchTimeoutMs),
        },
      );
      if (res.status === 404 || res.status === 405) {
        return Promise.all(
          vehicles.map((vehicle) => this.callAiRoutingInsert(orders, vehicle)),
        );
      }
      if (!res.ok) {
        this.logger.warn(
          `AI Routing insert-orders-batch returned HTTP ${res.status}; no add-on offers this round.`,
        );
        return vehicles.map(() => null);
      }
      const body: any = await res.json();
      const byVehicle = new Map<string, any>(
        (body?.results ?? []).map((item: any) => [item.vehicleId, item]),
      );
      return vehicles.map((vehicle) => {
        const item = byVehicle.get(vehicle.vehicleId);
        if (item?.error) {
          this.logger.warn(
            `AI Routing insertion failed for vehicle ${vehicle.vehicleId}: ${item.error}`,
          );
        }
        return item?.result ?? null;
      });
    } catch (error: any) {
      this.logger.warn(
        `AI Routing insert-orders-batch failed for ${vehicles.length} vehicle(s): ${error.message}`,
      );
      return vehicles.map(() => null);
    }
  }

  private async callAiRoutingInsert(
    orders: OrderInputDto[],
    vehicle: VehicleInputDto,
    options: { maxAdditionalMin?: number | null } = {},
  ): Promise<any | null> {
    try {
      const res = await fetch(
        `${this.aiRoutingUrl}/api/v1/routing/insert-orders`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vehicle,
            ...this.insertOrdersParams(orders, options),
          }),
          signal: AbortSignal.timeout(this.aiRoutingInsertTimeoutMs),
        },
      );
      if (res.ok) {
        return await res.json();
      }
      this.logger.warn(
        `AI Routing insert-orders returned HTTP ${res.status}; no add-on offer for vehicle ${vehicle.vehicleId}.`,
      );
    } catch (error: any) {
      this.logger.warn(
        `AI Routing insert-orders failed for vehicle ${vehicle.vehicleId}: ${error.message}`,
      );
    }
    return null;
  }

  private buildInsertionOffer(
    manifest: Manifest,
    vehicle: VehicleInputDto,
    insertion: any,
    orders: OrderInputDto[],
    expiresInMs: number,
  ): ManifestAddonOffer {
    const acceptedIds: string[] = insertion.acceptedOrderIds;
    return this.addonOfferRepo.create({
      manifestId: manifest.id,
      driverId: manifest.driverId!,
      vehicleId: manifest.vehicleId!,
      baseManifestVersion: manifest.version,
      newOrderIds: acceptedIds,
      newOrderSnapshots: this.getSourceOrdersForPlan(acceptedIds, orders),
      proposedStops: this.buildStopSnapshots(insertion.plan, orders, [vehicle]),
      proposedMetrics: this.buildInsertionMetrics(insertion),
      status: AddonOfferStatus.PENDING,
      expiresAt: new Date(Date.now() + expiresInMs),
    });
  }

  /** Routing/HTTP runs before the short parent-lock + offer persistence transaction. */
  private async persistReservedAddonOffer(offer: ManifestAddonOffer): Promise<ManifestAddonOffer> {
    const pickups = this.addonPickupStops(offer);
    return this.manifestRepo.manager.transaction(async manager => {
      await lockShipmentUnitReservations(manager, pickups);
      const locked = await manager.getRepository(Manifest).createQueryBuilder('manifest')
        .setLock('pessimistic_write').where('manifest.id = :id', { id: offer.manifestId }).getOne();
      if (!locked || !(RUNNING_MANIFEST_STATUSES as readonly string[]).includes(locked.status)
        || locked.version !== offer.baseManifestVersion || locked.serviceType === 'EXPRESS'
        || locked.driverId !== offer.driverId || locked.vehicleId !== offer.vehicleId
        || offer.expiresAt.getTime() <= Date.now())
        throw new ConflictException('ADDON_SNAPSHOT_STALE');
      return manager.getRepository(ManifestAddonOffer).save(offer);
    }).catch((error: any) => {
      if (['55P03', '40P01', '40001'].includes(error?.code))
        throw new ConflictException('UNIT_RESERVATION_BUSY');
      throw error;
    });
  }

  /**
   * Try to place `orders` on vehicles that are already running a route. Each
   * busy vehicle within the add-on radius is asked in parallel; the one that
   * takes the most orders (then adds the least time) gets an add-on offer, and
   * the rest are offered to the next best vehicle. Orders nobody can take
   * without breaking an existing delivery's tolerance stay in the pool for the
   * normal VRP over idle vehicles.
   */
  private async offerAddonInsertions(
    orders: OrderInputDto[],
    centerLng: number,
    centerLat: number,
    retryContext: DispatchRetryContext,
  ): Promise<{ offers: ManifestAddonOffer[]; acceptedOrderIds: Set<string> }> {
    const outcome = {
      offers: [] as ManifestAddonOffer[],
      acceptedOrderIds: new Set<string>(),
    };

    const activeManifests = await this.manifestRepo.count({
      where: [{ status: ManifestStatus.ASSIGNED }, { status: ManifestStatus.IN_PROGRESS }],
    });
    if (activeManifests === 0) return outcome;

    const candidates = (
      await this.gatherAvailableVehicles(
        { orders },
        centerLng,
        centerLat,
        this.addonSearchRadiusKm,
        retryContext.excludedVehicleIds,
        retryContext.excludedDriverIds,
        'BUSY',
      )
    ).slice(0, this.addonMaxCandidates);

    let remaining = [...orders];
    const usedVehicleIds = new Set<string>();
    while (remaining.length > 0) {
      const pool = candidates.filter(
        (vehicle) => !usedVehicleIds.has(vehicle.vehicleId),
      );
      if (pool.length === 0) break;

      const insertions = await this.callAiRoutingInsertBatch(remaining, pool);
      const answers = pool.map((vehicle, index) => ({
        vehicle,
        insertion: insertions[index],
      }));
      const viable = answers.filter(
        (answer) =>
          answer.insertion?.plan && answer.insertion.acceptedOrderIds?.length,
      );
      if (viable.length === 0) break;
      viable.sort(
        (left, right) =>
          right.insertion.acceptedOrderIds.length -
            left.insertion.acceptedOrderIds.length ||
          left.insertion.additionalMinutes - right.insertion.additionalMinutes,
      );

      const best = viable[0];
      usedVehicleIds.add(best.vehicle.vehicleId);
      const manifest = await this.manifestRepo.findOne({
        where: [
          { vehicleId: best.vehicle.vehicleId, status: ManifestStatus.IN_PROGRESS },
          { vehicleId: best.vehicle.vehicleId, status: ManifestStatus.ASSIGNED },
        ],
        relations: { stops: true },
      });
      if (!manifest?.driverId || !manifest.vehicleId) continue;
      const existingOffer = await this.addonOfferRepo.findOne({
        where: { manifestId: manifest.id, status: AddonOfferStatus.PENDING },
      });
      if (existingOffer) continue;

      const offer = this.buildInsertionOffer(
        manifest,
        best.vehicle,
        best.insertion,
        remaining,
        60_000,
      );
      let savedOffer: ManifestAddonOffer;
      try {
        savedOffer = await this.persistReservedAddonOffer(offer);
      } catch (error: any) {
        // The partial unique index protects against two dispatch workers
        // offering conflicting route changes for the same manifest.
        this.logger.warn(
          `Could not create add-on offer for ${manifest.manifestCode}: ${error.message}`,
        );
        continue;
      }
      outcome.offers.push(savedOffer);
      for (const id of best.insertion.acceptedOrderIds as string[]) {
        outcome.acceptedOrderIds.add(id);
      }
      remaining = remaining.filter(
        (order) => !outcome.acceptedOrderIds.has(order.orderId),
      );
      this.dispatchGateway.emitManifestAddonOffered(
        manifest.driverId,
        savedOffer,
      );
      this.announceAddonOffer(savedOffer);
      this.logger.log(
        `Created add-on offer ${savedOffer.id} for manifest ${manifest.manifestCode} (+${savedOffer.proposedMetrics.additionalMinutes} min, reordered=${savedOffer.proposedMetrics.reordered}).`,
      );
    }
    return outcome;
  }

  /**
   * Fetch orders from order-service or fallback
   */
  /** Đơn ở các trạng thái cho trước; lỗi mạng/HTTP thì trả rỗng (vòng sau thử lại). */
  private async fetchOrdersWithStatuses(statuses: readonly string[]): Promise<any[]> {
    const pages = await Promise.all(
      statuses.map(async (status) => {
        try {
          const res = await fetch(`${this.orderServiceUrl}/api/v1/orders?status=${status}&size=100`, {
            headers: this.internalHeaders(),
          });
          if (!res.ok) {
            this.logger.warn(`Could not fetch ${status} orders from order-service: HTTP ${res.status}`);
            return [];
          }
          const data: any = await res.json();
          return data?.data?.content ?? data?.content ?? (Array.isArray(data?.data) ? data.data : []);
        } catch (error: any) {
          this.logger.warn(`Could not fetch ${status} orders from order-service: ${error.message}`);
          return [];
        }
      }),
    );
    return pages.flat();
  }

  private async gatherCandidateOrders(
    request: AutoDispatchPlanRequest,
  ): Promise<OrderInputDto[]> {
    if (request && request.orders && request.orders.length > 0) {
      return request.orders;
    }

    try {
      // CREATED = never dispatched yet. DELAYED also needs to be retried here:
      // an accident/incident whose redispatch attempt failed for lack of an
      // eligible vehicle (see abortManifestForAccident) leaves the order
      // DELAYED with no active manifest at all — order-service never puts it
      // back to CREATED, so without this it would sit stuck forever, only
      // reachable by an admin hitting the manual-assign endpoint.
      // The activeOrderIds check below still excludes any DELAYED order whose
      // manifest is merely running late but genuinely still active (e.g. a
      // non-accident incident like BREAKDOWN, which never aborts the route).
      const [createdRes, delayedRes] = await Promise.all([
        fetch(`${this.orderServiceUrl}/api/v1/orders?status=CREATED`, {
          headers: this.internalHeaders(),
        }),
        fetch(`${this.orderServiceUrl}/api/v1/orders?status=DELAYED`, {
          headers: this.internalHeaders(),
        }),
      ]);
      // Đơn nhiều kiện mà lúc tạo chỉ đủ xe cho một phần: phần đã có xe kéo
      // trạng thái đơn sang PARTIALLY_* / PICKING_UP, nên nếu chỉ tra đơn
      // CREATED thì các kiện còn CREATED bị bỏ quên mãi dù sau đó có tài xế
      // khác vào ca. Chỉ lấy đúng các kiện CREATED của những đơn này.
      const partialOrders = await this.fetchOrdersWithStatuses(PARTIALLY_DISPATCHED_ORDER_STATUSES);
      const partialOrderIds = new Set(partialOrders.map((o: any) => o.id));
      // Đơn bị huỷ sau khi đã lấy hàng trong lúc hàng còn nằm ở chỗ tai nạn
      // (chuyến cũ ABORTED_INCIDENT, chưa ai tới nhận) chuyển sang RETURNING
      // nhưng không còn chuyến nào để chèn điểm RETURN: phải điều một tài xế
      // tới chỗ tai nạn lấy hàng rồi trả về điểm lấy gốc (chặng hoàn hàng).
      const returningOrders = await this.fetchOrdersWithStatuses(['RETURNING']);
      const extractOrders = (data: any): any[] => {
        if (Array.isArray(data)) return data;
        if (data?.data && Array.isArray(data.data.content))
          return data.data.content;
        if (data?.data && Array.isArray(data.data)) return data.data;
        if (Array.isArray(data?.content)) return data.content;
        if (Array.isArray(data?.value)) return data.value;
        return [];
      };
      if (createdRes.ok || delayedRes.ok) {
        const [createdOrders, delayedOrders] = await Promise.all([
          createdRes.ok ? createdRes.json().then(extractOrders) : [],
          delayedRes.ok ? delayedRes.json().then(extractOrders) : [],
        ]);
        if (!createdRes.ok) {
          this.logger.warn(
            `Could not fetch CREATED orders from order-service: HTTP ${createdRes.status}`,
          );
        }
        if (!delayedRes.ok) {
          this.logger.warn(
            `Could not fetch DELAYED orders from order-service: HTTP ${delayedRes.status}`,
          );
        }
        const rawOrders = [...createdOrders, ...delayedOrders, ...partialOrders, ...returningOrders];

        // DELAYED orders may carry a crash-site handoff recorded by
        // abortManifestForAccident (see DispatcherOrder.handoffLat/handoffLng
        // above) — one query for the whole batch rather than per order.
        const delayedParentIds = this.uniqueIds(
          [...delayedOrders, ...returningOrders].map((o: any) => o.id),
        );
        const handoffByOrderId = new Map<string, DispatcherOrder>();
        // Đơn có kiện đang nằm ở chỗ sự cố mà chưa biết chỗ đó ở đâu: các kiện
        // đã lấy phải chờ điều phối viên nhập điểm bàn giao, không tự điều về
        // điểm lấy gốc (hàng không còn ở đó).
        const awaitingHandoffOrderIds = new Set<string>();
        if (delayedParentIds.length > 0) {
          const handoffRows = await this.orderRepo.find({
            where: { orderId: In(delayedParentIds) },
          });
          for (const row of handoffRows) {
            if (row.dispatchStatus === OrderDispatchStatus.AWAITING_HANDOFF) {
              awaitingHandoffOrderIds.add(row.orderId);
            } else if (row.handoffLat != null && row.handoffLng != null) {
              handoffByOrderId.set(row.orderId, row);
            }
          }
        }

        const mappedOrders = rawOrders.flatMap((o: any) => {
          const handoffForReturn = handoffByOrderId.get(o.id);
          // Đơn RETURNING chỉ được điều lại khi biết hàng đang ở đâu (chỗ tai
          // nạn); RETURNING bình thường đang nằm trên một chuyến có điểm RETURN.
          if (!this.isDispatchOrderEligible(o, !!handoffForReturn)) return [];
          const totalDeclaredValue = (o.items || []).reduce(
            (sum: number, item: any) =>
              sum + (item.declaredValue || 0) * (item.quantity || 0),
            0,
          );
          const base = {
            orderCode: o.orderCode,
            pickup: {
              lat: o.contact?.senderLat,
              lng: o.contact?.senderLng,
              address: o.contact?.senderAddress || 'Pickup Address',
              contactName: o.contact?.senderName,
              contactPhone: o.contact?.senderPhone,
            },
            delivery: {
              lat: o.contact?.receiverLat,
              lng: o.contact?.receiverLng,
              address: o.contact?.receiverAddress || 'Delivery Address',
              contactName: o.contact?.receiverName,
              contactPhone: o.contact?.receiverPhone,
            },
            shippingFee: o.shippingFee || 0,
            paymentMethod: o.paymentMethod,
            declaredValue: totalDeclaredValue,
            businessUserId: o.customerId,
            serviceType: o.serviceType === 'EXPRESS' ? 'EXPRESS' : 'STANDARD',
          };
          const itemById = new Map<string, any>(
            (o.items || []).map((item: any) => [item.id, item]),
          );
          if (Array.isArray(o.shipmentUnits) && o.shipmentUnits.length > 0) {
            const orderUnitCount = o.shipmentUnits.length;
            return o.shipmentUnits
              // A never-touched unit is CREATED. A unit stuck after a failed
              // accident redispatch is whatever order-service's own lifecycle
              // left it at when the crash happened — PICKED_UP/IN_TRANSIT/
              // DELAYED, never rewound back to CREATED (order-service has no
              // reason to, since the outer order-level DELAYED fetch above is
              // what surfaces it here). Exclude only the genuinely terminal or
              // already-elsewhere states; activeOrderIds below is what
              // actually keeps a unit still on a live manifest from being
              // offered twice.
              .filter(
                (unit: any) =>
                  !['DELIVERED', 'CANCELED', 'RETURNED'].includes(unit.status) // status-literal-ok: trạng thái đơn/kiện của order-service
                  // Kiện đang hoàn chỉ điều lại khi đang chờ bàn giao ở chỗ tai nạn.
                  && (unit.status !== 'RETURNING' || !!handoffForReturn)
                  && (o.status !== 'RETURNING' || unit.status === 'RETURNING')
                  && (!partialOrderIds.has(o.id) || unit.status === 'CREATED')
                  && (o.status === 'DELAYED' || !!handoffForReturn || unit.status === 'CREATED')
                  && (!awaitingHandoffOrderIds.has(o.id) || unit.status === 'CREATED'),
              )
              .map((unit: any) => {
                const item: any = itemById.get(unit.orderItemId) || {};
                const lengthCm = item.length || 0;
                const widthCm = item.width || 0;
                const heightCm = item.height || 0;
                const handoff = unit.status !== 'CREATED' ? handoffByOrderId.get(o.id) : undefined;
                const returnLeg = unit.status === 'RETURNING' && !!handoff;
                return {
                  ...base,
                  // Chặng hoàn hàng: lấy ở chỗ tai nạn, trả về điểm lấy gốc.
                  ...(returnLeg ? { delivery: { ...base.pickup }, returnLeg: true } : {}),
                  // A unit that was already picked up before its driver's accident
                  // must be collected from the crash site, not the merchant this
                  // order's `base.pickup` still points to.
                  pickup: handoff
                    ? {
                        lat: handoff.handoffLat!,
                        lng: handoff.handoffLng!,
                        address: 'Vị trí xảy ra sự cố — bàn giao từ tài xế cũ',
                        contactName: handoff.handoffContactName || undefined,
                        contactPhone: handoff.handoffContactPhone || undefined,
                      }
                    : base.pickup,
                  orderId: unit.id,
                  parentOrderId: o.id,
                  shipmentUnitId: unit.id,
                  orderCode: unit.unitCode || o.orderCode,
                  weightKg: item.weight || 0,
                  volumeCbm: (lengthCm * widthCm * heightCm) / 1_000_000,
                  // AI Routing screens each unit against the cargo box with these;
                  // without them an over-long item passes on volume alone.
                  lengthCm,
                  widthCm,
                  heightCm,
                  // Tiền của riêng kiện này, không phải cả đơn (xem shippingFeeShare).
                  declaredValue: item.declaredValue || 0,
                  shippingFee: shippingFeeShare(
                    o.shippingFee,
                    totalDeclaredValue,
                    orderUnitCount,
                    item.declaredValue || 0,
                    1,
                  ),
                };
              });
          }
          if (awaitingHandoffOrderIds.has(o.id) && o.status !== 'CREATED') return [];
          const legacyHandoff = handoffByOrderId.get(o.id);
          const legacyReturnLeg = o.status === 'RETURNING' && !!legacyHandoff;
          return [
            {
              ...base,
              ...(legacyReturnLeg ? { delivery: { ...base.pickup }, returnLeg: true } : {}),
              pickup: legacyHandoff
                ? {
                    lat: legacyHandoff.handoffLat!,
                    lng: legacyHandoff.handoffLng!,
                    address: 'Vị trí xảy ra sự cố — bàn giao từ tài xế cũ',
                    contactName: legacyHandoff.handoffContactName || undefined,
                    contactPhone:
                      legacyHandoff.handoffContactPhone || undefined,
                  }
                : base.pickup,
              orderId: o.id,
              weightKg: o.items
                ? o.items.reduce(
                    (sum: number, item: any) =>
                      sum + (item.weight || 0) * (item.quantity || 0),
                    0,
                  )
                : 0,
              volumeCbm: 0,
            },
          ];
        });

        // Filter out orders that are already active in dispatcher
        const activeManifests = await this.manifestRepo.find({
          where: [
            { status: ManifestStatus.OFFERED },
            { status: ManifestStatus.ASSIGNED },
            { status: ManifestStatus.IN_PROGRESS },
            { status: ManifestStatus.COMPLETED },
          ],
          relations: { stops: true },
        });
        const exhaustedManifests = await this.manifestRepo.find({
          where: { offerResolution: 'RETRY_EXHAUSTED' },
          relations: { stops: true },
        });

        const activeOrderIds = new Set<string>();
        for (const m of [...activeManifests, ...exhaustedManifests]) {
          for (const stop of m.stops || []) {
            if (stop.status !== StopStatus.FAILED) {
              for (const unitId of stop.shipmentUnitIds || [stop.orderId]) {
                activeOrderIds.add(unitId);
              }
            }
          }
        }

        // An order in a pending add-on offer is reserved for the responding
        // driver. Do not let a scheduled dispatch cycle offer it again.
        const pendingAddonOffers = await this.addonOfferRepo.find({
          where: { status: AddonOfferStatus.PENDING },
        });
        for (const offer of pendingAddonOffers) {
          for (const orderId of offer.newOrderIds) {
            activeOrderIds.add(orderId);
          }
          for (const order of offer.newOrderSnapshots || []) {
            activeOrderIds.add(order.orderId);
          }
        }

        return mappedOrders.filter((o: any) => !activeOrderIds.has(o.orderId));
      }
    } catch (e: any) {
      this.logger.warn(
        `Could not fetch live orders from ${this.orderServiceUrl}: ${e.message}`,
      );
    }

    return [];
  }

  /**
   * Fetch vehicles, apply Dual Capacity, 3D Bounding Box, and Distance Constraints
   */
  private async gatherAvailableVehicles(
    request: AutoDispatchPlanRequest,
    centerLng?: number,
    centerLat?: number,
    radius: number = 1000,
    blacklistedVehicleIds: string[] = [],
    blacklistedDriverIds: string[] = [],
    mode: 'IDLE' | 'BUSY' = 'IDLE',
  ): Promise<VehicleInputDto[]> {
    this.lastVehicleSearchDiagnostics = null;
    try {
      const [vehicleResponse, driverResponse] = await Promise.all([
        fetch(`${this.fleetServiceUrl}/api/v1/vehicles`, {
          headers: this.internalHeaders(),
        }),
        fetch(`${this.fleetServiceUrl}/api/v1/drivers`, {
          headers: this.internalHeaders(),
        }),
      ]);
      if (!vehicleResponse.ok || !driverResponse.ok) {
        this.logger.warn(
          `Could not fetch Fleet dispatch snapshot (vehicles=${vehicleResponse.status}, drivers=${driverResponse.status}).`,
        );
        throw new Error('DEPENDENCY_UNAVAILABLE');
      }

      const rawVehicles = await vehicleResponse.json();
      const rawDrivers = await driverResponse.json();
      const vehicles = Array.isArray(rawVehicles)
        ? rawVehicles
        : rawVehicles.value || rawVehicles.data || [];
      // Chỉ tài xế đã được duyệt KYC mới được mời nhận chuyến hoặc đơn ghép.
      // Tài xế bị thu hồi khi đang chạy chuyến vẫn BUSY cho tới hết chuyến dở,
      // nhưng không được nhận thêm đơn ghép. Tài khoản bị admin khoá
      // (accountLocked, đồng bộ từ iam qua fleet) cũng vậy.
      const drivers = (
        Array.isArray(rawDrivers)
          ? rawDrivers
          : rawDrivers.value || rawDrivers.data || []
      ).filter(
        (driver: any) =>
          driver.verifyStatus === 'APPROVED' && !driver.accountLocked,
      );
      if (!vehicles.length || !drivers.length) {
        // No vehicle or no driver at all in the fleet — nothing to match
        // regardless of status, so 0 busy-with-manifest here is accurate.
        this.lastVehicleSearchDiagnostics = {
          availableDrivers: drivers.filter(
            (driver: any) => driver.status === 'AVAILABLE',
          ).length,
          busyDriversWithActiveManifest: 0,
          freshLocationDrivers: 0,
        };
        return [];
      }

      const locationUrl =
        process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
      const locationResponse = await fetch(
        `${locationUrl}/api/v1/locations/nearest?longitude=${centerLng}&latitude=${centerLat}&radius=${radius}&limit=100`,
        { headers: this.internalHeaders() },
      );
      if (!locationResponse.ok) {
        this.logger.warn(
          `Could not fetch fresh Redis GEO candidates (HTTP ${locationResponse.status}).`,
        );
        throw new Error('DEPENDENCY_UNAVAILABLE');
      }
      const locationPayload = await locationResponse.json();
      const locationMap = new Map<string, any>(
        Array.isArray(locationPayload?.data)
          ? locationPayload.data.map((location: any) => [
              location.driverId,
              location,
            ])
          : [],
      );
      // Khong loc theo tien ky quy (depositBalance) nua: dieu kien tien duy
      // nhat la so du kha dung du ky quy tien hang, giu that (holdDriverEscrow)
      // luc tai xe bam nhan chuyen/don ghep.
      const driverById = new Map<string, any>(
        drivers.map((driver: any) => [driver.id, driver]),
      );

      const eligibleDrivers = [...driverById.values()];

      // OFFERED is a durable resource reservation. ASSIGNED/IN_PROGRESS are
      // active routes; a BUSY driver may only be considered for an explicit
      // add-on proposal against that same active manifest.
      const lockedManifests = await this.manifestRepo.find({
        where: [
          { status: ManifestStatus.OFFERED },
          { status: ManifestStatus.ASSIGNED },
          { status: ManifestStatus.IN_PROGRESS },
        ],
        relations: { stops: true },
      });
      const offeredDriverIds = new Set(
        lockedManifests
          .filter((manifest) => manifest.status === ManifestStatus.OFFERED)
          .map((manifest) => manifest.driverId)
          .filter(Boolean),
      );
      const offeredVehicleIds = new Set(
        lockedManifests
          .filter((manifest) => manifest.status === ManifestStatus.OFFERED)
          .map((manifest) => manifest.vehicleId)
          .filter(Boolean),
      );
      const activeManifestByDriverId = new Map<string, Manifest>();
      lockedManifests
        .filter(
          (manifest) =>
            (RUNNING_MANIFEST_STATUSES as readonly string[]).includes(manifest.status) &&
            manifest.driverId,
        )
        .forEach((manifest) =>
          activeManifestByDriverId.set(manifest.driverId!, manifest),
        );

      // A BUSY driver already running an active manifest is a legitimate
      // add-on candidate (see the eligibility check below), not a dead end —
      // classifyWaitingReason() and the radius-expansion loop must be able to
      // tell "nobody online at all" apart from "only busy-with-capacity
      // drivers online", or add-on dispatch silently stops working the moment
      // every driver in the fleet is BUSY.
      // A driver on an EXPRESS route is dedicated to that one order and is
      // never offered anything else until it finishes.
      const isAddonCandidate = (driver: any) =>
        driver.status === 'BUSY' &&
        activeManifestByDriverId.has(driver.id) &&
        activeManifestByDriverId.get(driver.id)!.serviceType !== 'EXPRESS';
      this.lastVehicleSearchDiagnostics = {
        availableDrivers: eligibleDrivers.filter(
          (driver: any) => driver.status === 'AVAILABLE',
        ).length,
        busyDriversWithActiveManifest:
          eligibleDrivers.filter(isAddonCandidate).length,
        freshLocationDrivers: eligibleDrivers.filter(
          (driver: any) =>
            (driver.status === 'AVAILABLE' || isAddonCandidate(driver)) &&
            !!this.freshDispatchLocation(locationMap.get(driver.id), driver.id),
        ).length,
      };

      const candidates: Array<{
        distanceKm: number;
        vehicle: VehicleInputDto;
      }> = vehicles
        .map((vehicle: any) => {
          const driverId = vehicle.currentDriverId as string | null;
          if (!driverId || vehicle.status !== 'ACTIVE') return null;
          if (
            blacklistedVehicleIds.includes(vehicle.id) ||
            blacklistedDriverIds.includes(driverId)
          )
            return null;
          if (
            offeredVehicleIds.has(vehicle.id) ||
            offeredDriverIds.has(driverId)
          )
            return null;

          const driver = driverById.get(driverId);
          const location = locationMap.get(driverId);
          if (this.fleetEligibilityError(driver, vehicle, mode === 'BUSY') || !this.freshDispatchLocation(location, driverId)) {
            return null;
          }

          const activeManifest = activeManifestByDriverId.get(driverId);
          if (
            activeManifest
              ? driver.status !== 'BUSY'
              : driver.status !== 'AVAILABLE'
          ) {
            return null;
          }

          const maxWeightKg = Number(vehicle.maxWeight);
          const boxLengthCm = Number(vehicle.boxLength);
          const boxWidthCm = Number(vehicle.boxWidth);
          const boxHeightCm = Number(vehicle.boxHeight);
          if (
            ![maxWeightKg, boxLengthCm, boxWidthCm, boxHeightCm].every(
              (value) => Number.isFinite(value) && value > 0,
            )
          ) {
            this.logger.warn(
              `Skipping vehicle ${vehicle.id}: Fleet capacity dimensions must be positive kg/cm values.`,
            );
            return null;
          }

          // Fleet stores cargo-box dimensions in centimetres. Convert exactly
          // once at the boundary to AI Routing's metre/cubic-metre contract.
          const maxVolumeCbm =
            (boxLengthCm * boxWidthCm * boxHeightCm) / 1_000_000;
          if (mode === 'IDLE' && activeManifest) return null;
          if (mode === 'BUSY' && !activeManifest) return null;
          if (activeManifest?.serviceType === 'EXPRESS') return null;
          if (activeManifest && activeManifest.vehicleId !== vehicle.id) return null;
          if (lockedManifests.some(m => m.id !== activeManifest?.id && (m.vehicleId === vehicle.id || m.driverId === driverId) && (RUNNING_MANIFEST_STATUSES as readonly string[]).includes(m.status))) return null;

          const { currentWeightKg, currentVolumeCbm, pendingStops } =
            this.summarizeActiveManifest(activeManifest);

          // Weight/volume/dimension fit and route feasibility are decided by
          // AI Routing (the VRP for idle vehicles, the insertion router for
          // busy ones) — not re-checked here, so the two copies cannot drift.
          return {
            distanceKm: Number(location.distanceKm),
            vehicle: {
              vehicleId: vehicle.id,
              driverId,
              plateNumber: vehicle.plateNumber,
              maxWeightKg,
              maxVolumeCbm,
              boxLengthM: boxLengthCm / 100,
              boxWidthM: boxWidthCm / 100,
              boxHeightM: boxHeightCm / 100,
              currentLocation: {
                lat: location.latitude,
                lng: location.longitude,
                address: 'Fresh Redis GEO location',
              },
              currentWeightKg: Math.max(0, currentWeightKg),
              currentVolumeCbm: Math.max(0, currentVolumeCbm),
              pendingStops,
            } as VehicleInputDto,
          };
        })
        .filter(
          (
            candidate: { distanceKm: number; vehicle: VehicleInputDto } | null,
          ): candidate is { distanceKm: number; vehicle: VehicleInputDto } =>
            candidate !== null,
        );

      const sortedCandidates = candidates.sort(
        (left, right) => left.distanceKm - right.distanceKm,
      );
      this.logger.log(
        `Eligible Fleet + fresh Redis GEO candidates: ${sortedCandidates.length}/${vehicles.length} within ${radius}km.`,
      );
      await this.attachEscrowCapacities(
        sortedCandidates.map((candidate) => candidate.vehicle),
        driverById,
      );
      return sortedCandidates.map((candidate) => candidate.vehicle);
    } catch (e: any) {
      this.logger.warn(
        `Could not gather Fleet + Location dispatch candidates: ${e.message}`,
      );
    }

    return [];
  }

  /**
   * Call the authoritative VRP validator; unverified local plans cannot be committed.
   */
  private async callAiRoutingVrp(
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
    timeoutMs: number = this.aiRoutingVrpTimeoutMs,
  ): Promise<any> {
    const payload = { orders, vehicles };
    this.logger.log(
      `Calling AI Routing VRP at ${this.aiRoutingUrl}/api/v1/routing/optimize-vrp`,
    );

    try {
      const res = await fetch(
        `${this.aiRoutingUrl}/api/v1/routing/optimize-vrp`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.internalHeaders(),
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        },
      );

      if (res.ok) {
        return await res.json();
      }
      this.logger.warn(
        `AI Routing Service returned HTTP ${res.status}. Local fallback cannot verify mandatory routing constraints.`,
      );
    } catch (err: any) {
      this.logger.warn(
        `Could not connect to AI Routing Service (${err.message}). Local fallback persistence is disabled.`,
      );
    }

    throw new ServiceUnavailableException({
      code: 'VRP_VALIDATION_UNAVAILABLE',
      message: 'Routing validation is unavailable; unverified local fallback cannot create offers.',
    });
  }

  /**
   * Local heuristic retained for diagnostics only; it does not prove packing/time constraints.
   */
  private solveLocalVrpFallback(
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
  ): any {
    this.logger.log(
      '[DispatchService] Running internal Nearest-Neighbor VRP-PDP solver.',
    );
    const manifests: any[] = [];
    const availableVehicles = [...vehicles];
    const pendingOrders = [...orders];

    for (const v of availableVehicles) {
      if (pendingOrders.length === 0) break;
      const assignedForVehicle: OrderInputDto[] = [];
      // Start from what the vehicle already carries so an en-route vehicle
      // cannot be overloaded by orders added on top of its current load.
      let totalW = v.currentWeightKg || 0;
      let totalV = v.currentVolumeCbm || 0;
      // Tiền hàng tài xế còn ký quỹ được (xem attachEscrowCapacities).
      let escrowLeft = v.escrowCapacity ?? Infinity;

      const remainingOrders: OrderInputDto[] = [];
      for (const ord of pendingOrders) {
        const w = ord.weightKg || 1;
        const vol = ord.volumeCbm || 0.05;
        const maxW = v.maxWeightKg || 1500;
        const maxV = v.maxVolumeCbm || 6;
        const escrow = Math.max(0, Number(ord.declaredValue) || 0);

        if (totalW + w <= maxW && totalV + vol <= maxV && escrow <= escrowLeft) {
          assignedForVehicle.push(ord);
          totalW += w;
          totalV += vol;
          escrowLeft -= escrow;
        } else {
          remainingOrders.push(ord);
        }
      }

      pendingOrders.length = 0;
      pendingOrders.push(...remainingOrders);

      if (assignedForVehicle.length > 0) {
        const stops: any[] = [];
        let seq = 1;
        let totalDist = 0;
        let prevLat = v.currentLocation?.lat;
        let prevLng = v.currentLocation?.lng;

        // 0. Preserve existing pending stops first, in their committed order —
        // the vehicle is already en route to them and they must not be dropped
        // just because this fallback solver had to run.
        for (const pending of v.pendingStops || []) {
          stops.push({
            sequence: seq++,
            orderId: pending.orderId,
            orderCode: pending.orderCode || 'ORD',
            type: pending.type,
            address:
              pending.address ||
              (pending.type === 'PICKUP' ? 'Điểm lấy hàng' : 'Điểm giao hàng'),
            lat: pending.lat,
            lng: pending.lng,
          });
          if (prevLat != null && prevLng != null) {
            totalDist += haversineKm(prevLat, prevLng, pending.lat, pending.lng);
          }
          prevLat = pending.lat;
          prevLng = pending.lng;
        }

        // 1. Add pickups
        for (const ord of assignedForVehicle) {
          stops.push({
            sequence: seq++,
            orderId: ord.orderId,
            orderCode: ord.orderCode || 'ORD',
            type: 'PICKUP',
            address: ord.pickup.address || 'Điểm lấy hàng',
            lat: ord.pickup.lat,
            lng: ord.pickup.lng,
          });
          if (prevLat != null && prevLng != null) {
            totalDist += haversineKm(
              prevLat,
              prevLng,
              ord.pickup.lat,
              ord.pickup.lng,
            );
          }
          prevLat = ord.pickup.lat;
          prevLng = ord.pickup.lng;
        }

        // 2. Add deliveries
        for (const ord of assignedForVehicle) {
          stops.push({
            sequence: seq++,
            orderId: ord.orderId,
            orderCode: ord.orderCode || 'ORD',
            type: 'DELIVERY',
            address: ord.delivery.address || 'Điểm giao hàng',
            lat: ord.delivery.lat,
            lng: ord.delivery.lng,
          });
          if (prevLat != null && prevLng != null) {
            totalDist += haversineKm(
              prevLat,
              prevLng,
              ord.delivery.lat,
              ord.delivery.lng,
            );
          }
          prevLat = ord.delivery.lat;
          prevLng = ord.delivery.lng;
        }

        const maxW = v.maxWeightKg || 1500;
        const maxV = v.maxVolumeCbm || 6;

        manifests.push({
          localFallbackUnverified: true,
          vehicleId: v.vehicleId,
          driverId: v.driverId,
          plateNumber: v.plateNumber || '51K-DEFAULT',
          totalWeightKg: Math.round(totalW * 100) / 100,
          totalVolumeCbm: Math.round(totalV * 1000) / 1000,
          weightUtilizationPercent: Math.min(
            100,
            Math.round((totalW / maxW) * 100),
          ),
          volumeUtilizationPercent: Math.min(
            100,
            Math.round((totalV / maxV) * 100),
          ),
          totalDistanceKm: Math.round(totalDist * 10) / 10,
          estimatedMinutes: Math.round(
            (totalDist / 30) * 60 + stops.length * 5,
          ),
          orderIds: assignedForVehicle.map((o) => o.orderId),
          stops,
        });
      }
    }

    return {
      success: true,
      totalManifests: manifests.length,
      unassignedOrders: pendingOrders.map((o) => o.orderId),
      manifests,
    };
  }

  /**
   * Chốt ETA đã hứa cho các stop chưa có ETA, ngay sau khi tài xế nhận chuyến.
   * Chạy nền: tính ETA cần GPS + router (vài giây) và không được làm chậm việc
   * nhận chuyến. Lỗi chỉ để stop không có ETA — stop đó không tính vào tỉ lệ
   * đúng hạn, không phạt tài xế.
   */
  private recordPlannedEtas(manifestId: string): void {
    if (!this.manifestEtaService) return;
    const etaService = this.manifestEtaService;
    (async () => {
      const eta = await etaService.getManifestEtas(manifestId, {
        userId: 'dispatcher-system',
        roles: ['SUPER_ADMIN'],
      });
      const etaByStopId = new Map(
        eta.stops.map((stop) => [stop.stopId, stop.estimatedArrivalAt]),
      );
      const stops = await this.stopRepo.find({
        where: { manifestId, plannedEtaAt: IsNull() },
      });
      for (const stop of stops) {
        const estimatedArrivalAt = etaByStopId.get(stop.id);
        if (!estimatedArrivalAt || this.isStopTerminal(stop.status)) continue;
        await this.stopRepo.update(stop.id, {
          plannedEtaAt: new Date(estimatedArrivalAt),
        });
      }
    })().catch((error: any) =>
      this.logger.warn(
        `Could not record planned ETAs for manifest ${manifestId}: ${error?.message}`,
      ),
    );
  }

  async acceptManifest(id: string) {
    const manifest = await this.manifestRepo.findOne({
      where: { id },
      relations: { stops: true },
    });
    if (!manifest) throw new NotFoundException('Manifest not found');
    if (!manifest.driverId) throw new ConflictException('Manifest has no driver');
    const coordinator = this.escrowAcceptance;
    // All external eligibility checks happen before the short claim/finalization transactions.
    // Completed retries return current state without another hold, event or stop transition.
    const completed = await this.manifestRepo.manager.getRepository(EscrowAcceptanceOperation).findOne({
      where: { kind: 'INITIAL', offerId: id, state: 'COMPLETED' },
    });
    if (completed) return manifest;
    await this.assertAcceptancePrerequisites(manifest);
    const pickupOrders = manifest.stops.filter(stop => stop.stopType === 'PICKUP');
    await this.assertOrderStopsEligible(pickupOrders);
    const { operation, replay } = await coordinator.claim(id, id, 'INITIAL', manifest.driverId,
      async (manager, locked) => {
        if (locked.status !== ManifestStatus.OFFERED || (locked.offerExpiresAt && locked.offerExpiresAt.getTime() <= Date.now()))
          throw new ConflictException('Manifest offer is no longer available');
        const stops = await manager.getRepository(ManifestStop).find({ where: { manifestId: id } });
        return this.escrowHoldsFor(id, stops.filter(stop => stop.stopType === 'PICKUP'));
      });
    if (replay) return manifest;
    const accepted = await coordinator.execute(operation, async manager => {
      await lockShipmentUnitReservations(manager, pickupOrders, { manifestId: id });
      const locked = await manager.getRepository(Manifest).createQueryBuilder('manifest')
        .setLock('pessimistic_write').where('manifest.id = :id', { id }).getOne();
      if (!locked || locked.status !== ManifestStatus.OFFERED || locked.driverId !== operation.driverId
        || locked.version !== manifest.version
        || (locked.offerExpiresAt && locked.offerExpiresAt.getTime() <= Date.now()))
        throw new ConflictException('Manifest offer is no longer available');
      const changed = await manager.getRepository(Manifest).createQueryBuilder().update(Manifest)
        .set({ status: ManifestStatus.ASSIGNED }).where('id = :id AND status = :offered', { id, offered: ManifestStatus.OFFERED }).execute();
      if (!changed.affected) throw new ConflictException('Manifest offer is no longer available');
      locked.status = ManifestStatus.ASSIGNED;
      locked.stops = await manager.getRepository(ManifestStop).find({ where: { manifestId: id } });
      await enqueueAssignmentEvents(manager, operation.id, locked, locked.stops.filter(stop => stop.stopType === 'PICKUP'));
      // Only a fully successful acceptance (escrow included) breaks a rejection streak.
      if (cascadingRejectionEnabled())
        await this.cascadingRejection.recordAcceptance(manager, locked);
      return locked;
    }, () => true, async () => {
      await this.assertAcceptancePrerequisites(manifest);
      await this.assertOrderStopsEligible(pickupOrders);
    });
    if (!accepted) return this.manifestRepo.findOneOrFail({ where: { id }, relations: { stops: true } });
    manifest.status = ManifestStatus.ASSIGNED;
    await this.synchronizeFleetDriverStatus(
      manifest.driverId,
      'BUSY',
      `accepted ${manifest.manifestCode}`,
    ).catch((error: Error) =>
      this.logger.error(
        `Manifest ${manifest.manifestCode} accepted but Fleet BUSY sync failed: ${error.message}`,
      ),
    );

    // Durable assignment snapshots committed above; the outbox publisher owns delivery.

    // Once the driver accepts, activate only the first ready stop. Each
    // transition publishes task.status.changed so Order becomes PICKING_UP.
    const activeManifest = await this.startPickupStops(manifest);
    this.recordPlannedEtas(manifest.id);

    // 1. Emit socket notification to driver and admin
    if (activeManifest.driverId) {
      this.dispatchGateway.emitManifestAccepted(
        activeManifest.driverId,
        activeManifest,
      );
    }

    return activeManifest;
  }

  /**
   * Tài xế thay đã lấy hàng tại điểm bàn giao: xoá toạ độ bàn giao để một lần
   * điều phối lại sau này (đơn RETURNING sau giao thất bại, hoặc sự cố lần hai
   * không có GPS) không gửi tài xế khác tới chỗ sự cố cũ, nơi hàng đã rời đi.
   * Chỉ xoá khi điểm lấy vừa xong trùng điểm bàn giao (đơn chia nhiều xe còn
   * có điểm lấy gốc của doanh nghiệp).
   */
  private async clearHandoffAfterPickup(stop: ManifestStop): Promise<void> {
    if (!stop.orderId || stop.lat == null || stop.lng == null) return;
    const parentOrderId = stop.orderId.split('_PART_')[0];
    try {
      await this.orderRepo
        .createQueryBuilder()
        .update(DispatcherOrder)
        .set({
          handoffLat: null,
          handoffLng: null,
          handoffContactName: null,
          handoffContactPhone: null,
        })
        .where('order_id = :orderId', { orderId: parentOrderId })
        .andWhere('handoff_lat IS NOT NULL AND handoff_lng IS NOT NULL')
        .andWhere('ABS(handoff_lat - :lat) < 0.000001', { lat: Number(stop.lat) })
        .andWhere('ABS(handoff_lng - :lng) < 0.000001', { lng: Number(stop.lng) })
        .execute();
    } catch (error: any) {
      this.logger.warn(
        `Could not clear handoff point of order ${parentOrderId} after pickup: ${error.message}`,
      );
    }
  }

  /**
   * Đơn có hàng nằm ở chỗ tài xế gặp tai nạn / hỏng xe mà không có vị trí GPS
   * — đang chờ điều phối viên nhập điểm bàn giao (AWAITING_HANDOFF).
   */
  async listAwaitingHandoffs(): Promise<
    Array<{
      orderId: string;
      orderCode: string | null;
      crashedDriverId: string | null;
      manifestCode: string | null;
      contactName: string | null;
      contactPhone: string | null;
      since: Date;
    }>
  > {
    const rows = await this.orderRepo.find({
      where: { dispatchStatus: OrderDispatchStatus.AWAITING_HANDOFF },
      order: { updatedAt: 'ASC' },
    });
    const result: Awaited<ReturnType<DispatchService['listAwaitingHandoffs']>> = [];
    for (const row of rows) {
      const crashed = await this.findCrashedManifestForOrder(row.orderId);
      result.push({
        orderId: row.orderId,
        orderCode: crashed?.orderCode ?? null,
        crashedDriverId: crashed?.manifest.driverId ?? null,
        manifestCode: crashed?.manifest.manifestCode ?? null,
        contactName: row.handoffContactName,
        contactPhone: row.handoffContactPhone,
        since: row.updatedAt,
      });
    }
    return result;
  }

  /**
   * Điều phối viên nhập nơi hàng đang nằm cho một đơn AWAITING_HANDOFF: lưu
   * làm điểm bàn giao (như khi báo sự cố có GPS), mở lại điều phối tự động và
   * báo order-service điền toạ độ cho các dòng bàn giao còn trống (để chia
   * cước theo quãng đường).
   */
  async setHandoffLocation(orderId: string, lat: number, lng: number): Promise<void> {
    if (!isValidCoordinate(lat, lng)) {
      throw new BadRequestException('INVALID_HANDOFF_COORDINATES');
    }
    const row = await this.orderRepo.findOne({ where: { orderId } });
    if (!row) throw new NotFoundException(`Order ${orderId} is unknown to dispatcher.`);
    if (row.dispatchStatus !== OrderDispatchStatus.AWAITING_HANDOFF) {
      throw new ConflictException({
        code: 'HANDOFF_NOT_AWAITING',
        message: 'Đơn này không chờ nhập điểm bàn giao.',
      });
    }
    await this.orderRepo
      .createQueryBuilder()
      .update(DispatcherOrder)
      .set({
        handoffLat: lat,
        handoffLng: lng,
        dispatchStatus: OrderDispatchStatus.WAITING_FOR_DRIVER,
        waitingReason: null,
      })
      .where('order_id = :orderId', { orderId })
      .andWhere("dispatch_status = 'AWAITING_HANDOFF'")
      .execute();

    const crashed = await this.findCrashedManifestForOrder(orderId);
    const channel = await this.ensureRabbitPublisherChannel();
    if (channel) {
      try {
        channel.publish(
          'vector.events',
          'dispatch.handoff.located',
          Buffer.from(
            JSON.stringify({
              orderId,
              fromDriverId: crashed?.manifest.driverId ?? null,
              lat,
              lng,
              source: 'MANUAL',
              timestamp: new Date().toISOString(),
            }),
          ),
          { persistent: true, contentType: 'application/json' },
        );
      } catch (error: any) {
        this.logger.error(`Failed to publish dispatch.handoff.located for ${orderId}: ${error.message}`);
      }
    } else {
      this.logger.warn(`Could not publish dispatch.handoff.located for ${orderId}; fare split keeps the old rule.`);
    }
    this.triggerFastRecoveryCheck(`handoff location set for order ${orderId}`);
  }

  /** Chuyến gần nhất của đơn bị huỷ vì sự cố — để biết tài xế nào đang giữ hàng. */
  private async findCrashedManifestForOrder(
    orderId: string,
  ): Promise<{ manifest: Manifest; orderCode: string | null } | null> {
    const stop = await this.stopRepo
      .createQueryBuilder('stop')
      .innerJoinAndSelect('stop.manifest', 'manifest')
      .where('stop.order_id = :orderId', { orderId })
      .andWhere('manifest.status = :abortedStatus', {
        abortedStatus: ManifestStatus.ABORTED_INCIDENT,
      })
      .orderBy('manifest.updated_at', 'DESC')
      .getOne();
    if (!stop?.manifest) return null;
    return { manifest: stop.manifest, orderCode: stop.orderCode ?? null };
  }

  /**
   * Called from AppService when fleet-service confirms a driver's accident
   * (accident.confirmed). Aborts whatever route that driver still had open
   * and hands every cancelled stop to a fresh driver, same pipeline
   * `redispatchClosedManifestOffer` already uses for a rejected/expired
   * manifest offer.
   *
   * Orders whose pickup stop was already completed (in progress on a
   * DELIVERY or RETURN leg) can only be auto-redispatched when this event
   * carries the accident's GPS coordinates (`incidentLat`/`incidentLng` —
   * from the driver's own incident report, see ReportIncidentScreen; absent
   * for the silent/unresponsive-driver detection path). When present, that
   * location becomes the new "pickup" point — a fresh driver is routed there
   * to collect the goods from the crashed vehicle and continue to the
   * original destination. Without coordinates there is no reliable signal
   * for where the goods physically are (fleet-service already fell back to
   * the driver's last known fix), so those orders are parked as
   * AWAITING_HANDOFF — kept out of auto-dispatch until a dispatcher enters
   * the handoff point (setHandoffLocation) — and announced through
   * notifyManualInterventionRequired. Also used for BREAKDOWN incidents.
   */
  async abortManifestForAccident(
    driverId: string,
    vehicleId: string | null,
    orderIds: string[],
    incidentLat: number | null = null,
    incidentLng: number | null = null,
    crashedDriver?: {
      driverName?: string;
      driverPhone?: string;
      vehiclePlateNumber?: string;
    },
    incidentType: string | null = null,
  ): Promise<void> {
    if (!driverId) {
      this.logger.warn('abortManifestForAccident called without a driverId.');
      return;
    }

    const manifest = await this.manifestRepo.findOne({
      where: { driverId, status: In([...RUNNING_MANIFEST_STATUSES]) },
      relations: { stops: true },
    });

    if (!manifest) {
      this.logger.warn(
        `No active manifest found for driver ${driverId}; nothing to abort for orders ${orderIds.join(', ')}.`,
      );
      return;
    }

    const incompleteStops = manifest.stops.filter(
      (stop) => !this.isStopTerminal(stop.status),
    );
    if (incompleteStops.length === 0) {
      manifest.status = ManifestStatus.ABORTED_INCIDENT;
      await this.manifestRepo.save(manifest);
      this.logger.log(
        `Manifest ${manifest.manifestCode} had no incomplete stops when driver ${driverId}'s accident was confirmed.`,
      );
      return;
    }

    const now = new Date();
    // The stops below are the same objects as manifest.stops, so remember what
    // state each one was really in before it is marked CANCELED: whether the
    // pickup was done / a RETURN leg was open decides where the replacement
    // driver has to go.
    const originalStatusByStopId = new Map(
      manifest.stops.map((stop) => [stop.id, stop.status]),
    );
    for (const stop of incompleteStops) {
      stop.status = StopStatus.CANCELED;
      stop.completionNotes = `Manifest aborted: driver reported ${incidentType === 'BREAKDOWN' ? 'a breakdown' : 'an accident'}.`;
    }
    await this.stopRepo.save(incompleteStops);
    manifest.status = ManifestStatus.ABORTED_INCIDENT;
    await this.manifestRepo.save(manifest);

    const incidentLocation =
      incidentLat != null && incidentLng != null
        ? { lat: incidentLat, lng: incidentLng }
        : null;

    const { redispatchable, needsManualIntervention } =
      this.splitAccidentStopsByPickupState(
        manifest.stops,
        incompleteStops,
        incidentLocation,
        originalStatusByStopId,
        crashedDriver,
      );
    // The inputs are rebuilt from stop snapshots, not from order-service, so
    // the service type has to be carried over from the aborted route or an
    // EXPRESS order would be redispatched as a standard one.
    for (const orderInput of [...redispatchable, ...needsManualIntervention]) {
      orderInput.serviceType = manifest.serviceType || 'STANDARD';
    }

    this.logger.warn(
      `Manifest ${manifest.manifestCode} aborted after driver ${driverId}'s accident at ${now.toISOString()}: ` +
        `${redispatchable.length} order unit(s) auto-redispatchable, ${needsManualIntervention.length} need manual handoff.`,
    );

    const handoffContactName = crashedDriver?.driverName
      ? crashedDriver.vehiclePlateNumber
        ? `Tài xế cũ: ${crashedDriver.driverName} — Xe ${crashedDriver.vehiclePlateNumber}`
        : `Tài xế cũ: ${crashedDriver.driverName}`
      : null;

    if (needsManualIntervention.length > 0) {
      const awaitingOrderIds = this.uniqueIds(
        needsManualIntervention.map((o) => o.parentOrderId || o.orderId),
      );
      // Không có toạ độ nào (kể cả vị trí cuối fleet đã tra): giữ các kiện đã
      // lấy khỏi vòng điều phối tự động — trước đây vòng 20s điều chúng về
      // điểm lấy gốc của doanh nghiệp trong khi hàng còn ở chỗ sự cố. Xoá luôn
      // toạ độ bàn giao của một sự cố trước (nếu có), vì hàng không còn ở đó.
      await this.orderRepo
        .createQueryBuilder()
        .update(DispatcherOrder)
        .set({
          dispatchStatus: OrderDispatchStatus.AWAITING_HANDOFF,
          waitingReason: 'NO_HANDOFF_LOCATION',
          handoffLat: null,
          handoffLng: null,
          handoffContactName,
          handoffContactPhone: crashedDriver?.driverPhone || null,
        })
        .where('order_id IN (:...ids)', { ids: awaitingOrderIds })
        .andWhere('dispatch_status <> :canceledDispatchStatus', {
          canceledDispatchStatus: OrderDispatchStatus.CANCELED,
        })
        .execute();
      await this.notifyManualInterventionRequired({
        orderIds: awaitingOrderIds,
        zoneId: manifest.zoneId || 'HCM-ALL',
        // Lý do này hiện trên lịch sử đơn của doanh nghiệp (order-service DISPATCH_ATTENTION).
        reason: `Hàng đã lấy còn ở chỗ tài xế báo ${this.incidentLabel(incidentType)} nhưng không có vị trí GPS — đang chờ điều phối viên xác định điểm bàn giao để cử tài xế khác tới lấy.`,
      }, needsManualIntervention);
    }

    // Persist the crash-site handoff BEFORE attempting to redispatch, not
    // after: if planAutoDispatch below finds no vehicle right now, the order
    // is left DELAYED and only the 20s recovery cron will retry it later —
    // by then this in-memory computation is long gone. Without a durable
    // record, that later retry falls back to gatherCandidateOrders' generic
    // mapping, which only knows the order's ORIGINAL merchant address and
    // would wrongly send the replacement driver there instead of to wherever
    // the crashed driver actually left the goods.
    const handoffOrderIds = this.uniqueIds(
      redispatchable
        .filter(
          (o) =>
            o.pickup.address === 'Vị trí xảy ra sự cố — bàn giao từ tài xế cũ',
        )
        .map((o) => o.parentOrderId || o.orderId),
    );
    if (handoffOrderIds.length > 0 && incidentLocation) {
      await this.orderRepo
        .createQueryBuilder()
        .update(DispatcherOrder)
        .set({
          handoffLat: incidentLocation.lat,
          handoffLng: incidentLocation.lng,
          handoffContactName,
          handoffContactPhone: crashedDriver?.driverPhone || null,
          // Một sự cố trước của cùng đơn thiếu GPS: giờ đã biết hàng ở đâu.
          // SQL thô: các literal bên dưới là OrderDispatchStatus.AWAITING_HANDOFF /
          // WAITING_FOR_DRIVER (src/entities/statuses.ts); giữ nguyên dạng CASE.
          dispatchStatus: () =>
            "CASE WHEN dispatch_status = 'AWAITING_HANDOFF' THEN 'WAITING_FOR_DRIVER' ELSE dispatch_status END",
          waitingReason: () =>
            "CASE WHEN dispatch_status = 'AWAITING_HANDOFF' THEN NULL ELSE waiting_reason END",
        })
        .where('order_id IN (:...ids)', { ids: handoffOrderIds })
        .execute();
    }

    if (redispatchable.length === 0) {
      return;
    }

    const retryContext: DispatchRetryContext = {
      attempt: 1,
      excludedVehicleIds: this.uniqueIds([vehicleId, manifest.vehicleId]),
      excludedDriverIds: this.uniqueIds([driverId, manifest.driverId]),
    };
    await this.planAutoDispatch(
      { orders: redispatchable, zoneId: manifest.zoneId || 'HCM-ALL' },
      retryContext.excludedVehicleIds,
      retryContext,
    );
  }

  /**
   * Rebuilds OrderInputDto entries directly from the manifest's own stop
   * snapshots instead of gatherCandidateOrders — those orders left CREATED
   * status the moment this manifest was made, so the status=CREATED fetch
   * gatherCandidateOrders normally does against order-service would never
   * find them.
   *
   * Three cases per group, matching where the driver was in the route:
   *  1. Pickup stop not yet done ("trên đường lấy hàng") — unchanged:
   *     redispatch to the original merchant pickup address.
   *  2. Pickup done, no RETURN stop ("trên đường giao hàng") — goods are on
   *     the crashed vehicle. With `incidentLocation`, redispatch using that
   *     as the new pickup ("go collect from the old driver") and the
   *     original delivery address as the destination.
   *  3. Pickup done, an open RETURN stop exists ("trên đường hoàn hàng",
   *     created by applyOrderCancellation) — same idea, but the destination
   *     is the RETURN stop's own address (where the goods are being
   *     returned to), not the original delivery address.
   * Cases 2 and 3 fall back to needsManualIntervention only when no GPS at
   * all was captured for the accident — a manual "Bao cao su co" report
   * carries the driver's live fix, and the automatic 5-minute silent-driver
   * path (location.cron.ts's hard timeout) falls back to the driver's last
   * known fix from just before it went silent. `crashedDriver` (name/phone/
   * plate) is attached as the handoff pickup's contact so the replacement
   * driver has a way to reach whoever is still there with the goods.
   */
  private splitAccidentStopsByPickupState(
    allStops: ManifestStop[],
    canceledStops: ManifestStop[],
    incidentLocation: { lat: number; lng: number } | null,
    originalStatusByStopId?: Map<string, string>,
    crashedDriver?: {
      driverName?: string;
      driverPhone?: string;
      vehiclePlateNumber?: string;
    },
  ): {
    redispatchable: OrderInputDto[];
    needsManualIntervention: OrderInputDto[];
  } {
    // So the replacement driver can call ahead or spot the right vehicle at the
    // handoff point, instead of a bare address with no way to reach anyone.
    const handoffContactName = crashedDriver?.driverName
      ? crashedDriver.vehiclePlateNumber
        ? `Tài xế cũ: ${crashedDriver.driverName} — Xe ${crashedDriver.vehiclePlateNumber}`
        : `Tài xế cũ: ${crashedDriver.driverName}`
      : undefined;
    const handoffContactPhone = crashedDriver?.driverPhone || undefined;
    // Status before the abort marked the open stops CANCELED (falls back to the
    // current one when the caller did not snapshot it).
    const statusOf = (stop: ManifestStop) =>
      originalStatusByStopId?.get(stop.id) ?? stop.status;
    const groupKey = (stop: ManifestStop) =>
      `${stop.orderId}:${(stop.shipmentUnitIds || []).slice().sort().join(',')}`;

    const canceledGroupKeys = this.uniqueIds(canceledStops.map(groupKey));
    const redispatchable: OrderInputDto[] = [];
    const needsManualIntervention: OrderInputDto[] = [];

    for (const key of canceledGroupKeys) {
      const groupStops = allStops.filter((stop) => groupKey(stop) === key);
      const pickupStop = groupStops.find((stop) => stop.stopType === 'PICKUP');
      const deliveryStop = groupStops.find(
        (stop) => stop.stopType === 'DELIVERY',
      );
      if (!pickupStop || !deliveryStop) {
        this.logger.error(
          `Cannot rebuild order input for group ${key}: pickup or delivery stop is missing.`,
        );
        continue;
      }
      const returnStop = groupStops.find(
        (stop) =>
          stop.stopType === 'RETURN' && !this.isStopTerminal(statusOf(stop)),
      );
      // Money/weight fields always come from deliveryStop — they don't
      // change with stop status, so this stays correct even when the
      // physical destination (below) is the RETURN stop instead.
      const destinationStop = returnStop || deliveryStop;

      // OrderInputDto is per shipment-unit (see gatherCandidateOrders' own
      // fan-out), but a stop only carries aggregate weight/volume/value for
      // every unit it covers — split evenly across units of a batched stop.
      // Approximate, but this only feeds a capacity check on a fallback
      // re-dispatch path, not the original assignment.
      const unitIds =
        destinationStop.shipmentUnitIds &&
        destinationStop.shipmentUnitIds.length > 0
          ? destinationStop.shipmentUnitIds
          : [destinationStop.orderId];
      const unitCount = unitIds.length;
      const pickupAlreadyDone = this.isStopTerminal(statusOf(pickupStop));

      for (const unitId of unitIds) {
        const orderInput: OrderInputDto = {
          orderId: unitId,
          shipmentUnitId: unitId !== deliveryStop.orderId ? unitId : undefined,
          parentOrderId: deliveryStop.orderId,
          orderCode: deliveryStop.orderCode || undefined,
          weightKg: (deliveryStop.weightKg || 0) / unitCount,
          volumeCbm: (deliveryStop.volumeCbm || 0) / unitCount,
          pickup:
            pickupAlreadyDone && incidentLocation
              ? {
                  lat: incidentLocation.lat,
                  lng: incidentLocation.lng,
                  address: 'Vị trí xảy ra sự cố — bàn giao từ tài xế cũ',
                  contactName: handoffContactName,
                  contactPhone: handoffContactPhone,
                }
              : {
                  lat: pickupStop.lat ?? 0,
                  lng: pickupStop.lng ?? 0,
                  address: pickupStop.address || undefined,
                },
          delivery: {
            lat: destinationStop.lat ?? 0,
            lng: destinationStop.lng ?? 0,
            address: destinationStop.address || undefined,
          },
          shippingFee: (deliveryStop.shippingFee || 0) / unitCount,
          paymentMethod: deliveryStop.paymentMethod || undefined,
          declaredValue: (deliveryStop.declaredValue || 0) / unitCount,
          businessUserId: deliveryStop.businessUserId || undefined,
          returnLeg: returnStop ? true : undefined,
        };

        if (pickupAlreadyDone && !incidentLocation) {
          needsManualIntervention.push(orderInput);
        } else {
          redispatchable.push(orderInput);
        }
      }
    }

    return { redispatchable, needsManualIntervention };
  }

  async rejectManifest(
    id: string,
    report: RejectionReport = UNSPECIFIED_REJECTION,
  ) {
    const manifest = await this.closeOfferedManifest(
      id,
      'DRIVER_REJECTED',
      report,
    );
    if (!manifest) {
      throw new ConflictException('Manifest is not in OFFERED status');
    }
    await this.handleClosedManifestOffer(manifest);
    return manifest;
  }

  private async expireManifestOffer(id: string): Promise<void> {
    const manifest = await this.closeOfferedManifest(id, 'OFFER_TIMEOUT');
    if (!manifest) {
      return;
    }
    this.logger.log(
      `Manifest ${manifest.manifestCode} expired without a driver response.`,
    );
    await this.handleClosedManifestOffer(manifest);
  }

  /**
   * Atomically wins the OFFERED -> REJECTED transition. An accept or another
   * timeout worker that already changed the status makes this a no-op. With
   * detection enabled, the outcome ledger commits with the transition.
   */
  private async closeOfferedManifest(
    id: string,
    resolution: Exclude<ManifestOfferResolution, 'RETRY_EXHAUSTED'>,
    report: RejectionReport | null = null,
  ): Promise<Manifest | null> {
    const record = cascadingRejectionEnabled();
    return this.manifestRepo.manager.transaction((manager) =>
      closeOfferInTransaction(
        manager,
        id,
        resolution,
        record
          ? (tx, manifest) =>
              this.cascadingRejection.recordClose(
                tx,
                manifest,
                resolution,
                report,
              )
          : undefined,
      ),
    );
  }

  private async handleClosedManifestOffer(manifest: Manifest): Promise<void> {
    if (manifest.driverId) {
      this.dispatchGateway.emitManifestRejected(manifest.driverId, manifest);
    }
    await this.publishManifestRejectedEvent(manifest);
    void this.redispatchClosedManifestOffer(manifest).catch((error: Error) =>
      this.logger.error(`Manifest offer re-dispatch failed: ${error.message}`),
    );
  }

  private async publishManifestRejectedEvent(
    manifest: Manifest,
  ): Promise<void> {
    const channel = await this.ensureRabbitPublisherChannel();
    if (!channel) {
      return;
    }

    try {
      const rejectEvent = {
        manifestId: manifest.id,
        manifestCode: manifest.manifestCode,
        driverId: manifest.driverId,
        vehicleId: manifest.vehicleId,
        orderIds: manifest.stops
          .filter((stop) => stop.stopType === 'PICKUP')
          .map((stop) => stop.orderId),
        rejectedAt: new Date().toISOString(),
      };
      channel.publish(
        'vector.events',
        'manifest.rejected',
        Buffer.from(JSON.stringify(rejectEvent)),
      );
      this.logger.log(
        `[DispatchService] Published manifest.rejected RMQ event for ${manifest.manifestCode}`,
      );
    } catch (error: any) {
      this.logger.warn(
        `Failed to publish manifest.rejected RMQ event: ${error.message}`,
      );
    }
  }

  private async redispatchClosedManifestOffer(
    manifest: Manifest,
  ): Promise<void> {
    const nextAttempt = (manifest.offerAttempt || 1) + 1;
    const maxOfferAttempt = this.maxManifestRedispatchAttempts + 1;
    if (nextAttempt > maxOfferAttempt) {
      const changed = await this.manifestRepo.manager.transaction(
        async (manager) => {
          const source = await manager.findOne(Manifest, {
            where: { id: manifest.id },
            lock: { mode: 'pessimistic_write' },
          });
          // Missing legacy facts may retain exhaustion behavior, but cannot mint
          // a C1 event. Known current facts must still meet the retry boundary.
          if (
            !source ||
            source.status !== ManifestStatus.REJECTED ||
            (source.offerResolution != null &&
              !['DRIVER_REJECTED', 'OFFER_TIMEOUT'].includes(
                source.offerResolution,
              )) ||
            (Number.isSafeInteger(source.offerAttempt) &&
              source.offerAttempt > 0 &&
              source.offerAttempt + 1 <= maxOfferAttempt)
          )
            return false;
          const stops = await manager.find(ManifestStop, {
            where: { manifestId: source.id },
          });
          const eventId = uuidv4();
          const event = RedispatchExhaustedEventSchema.safeParse({
            eventId,
            eventVersion: 1,
            eventType: 'dispatch.redispatch_exhausted.v1',
            aggregateType: 'Manifest',
            manifestId: source.id,
            parentOrderIds: this.uniqueIds(
              stops
                .filter((stop) => stop.stopType === 'PICKUP')
                .map((stop) => stop.orderId),
            ),
            offerAttempt: source.offerAttempt,
            maxRedispatchAttempts: this.maxManifestRedispatchAttempts,
            finalCloseReason: source.offerResolution,
            occurredAt: new Date().toISOString(),
            // This is a new server-originated event, not a claimed upstream cause.
            correlationId: eventId,
            causationId: null,
          });
          const result = await manager.update(
            Manifest,
            {
              id: source.id,
              status: ManifestStatus.REJECTED,
              offerResolution: source.offerResolution ?? IsNull(),
            },
            { offerResolution: 'RETRY_EXHAUSTED' },
          );
          if (!result.affected) return false;
          if (event.success) {
            await manager.query(
              `INSERT INTO stop_status_event_outbox
             (id, aggregate_type, aggregate_id, event_type, payload)
             VALUES ($1, 'Manifest', $2, 'dispatch.redispatch_exhausted.v1', $3::jsonb)`,
              [eventId, source.id, JSON.stringify(event.data)],
            );
          } else {
            this.logger.warn(
              `Manifest ${source.id} exhausted without complete C1 event evidence.`,
            );
          }
          return true;
        },
      );
      if (!changed) return;
      manifest.offerResolution = 'RETRY_EXHAUSTED';
      const orderIds = this.uniqueIds(
        manifest.stops
          .filter((stop) => stop.stopType === 'PICKUP')
          .map((stop) => stop.orderId),
      );
      await this.notifyManualInterventionRequired({
        orderIds,
        zoneId: manifest.zoneId || 'HCM-ALL',
        reason: `Manifest ${manifest.manifestCode} reached the maximum of ${this.maxManifestRedispatchAttempts} re-dispatch attempts.`,
      }, manifest.stops);
      return;
    }

    const orderIds = new Set(
      this.uniqueIds(
        manifest.stops
          .filter((stop) => stop.stopType === 'PICKUP')
          .map((stop) => stop.orderId),
      ),
    );
    const availableOrders = await this.gatherCandidateOrders({
      orders: [],
      zoneId: manifest.zoneId || 'HCM-ALL',
    });
    // manifest.stops.orderId is the parent Order UUID (see buildStopSnapshots),
    // but gatherCandidateOrders returns shipment-unit-level entries whose
    // .orderId is the shipment-unit UUID with the parent UUID kept separately
    // in .parentOrderId — compare against that, or this always comes up empty.
    const targetOrders = availableOrders.filter((order) =>
      orderIds.has(order.parentOrderId || order.orderId),
    );
    if (!targetOrders.length) {
      await this.notifyManualInterventionRequired({
        orderIds: [...orderIds],
        zoneId: manifest.zoneId || 'HCM-ALL',
        reason: `Orders from manifest ${manifest.manifestCode} cannot be re-dispatched because they are no longer eligible.`,
      }, manifest.stops);
      return;
    }

    const retryContext: DispatchRetryContext = {
      attempt: nextAttempt,
      excludedVehicleIds: this.uniqueIds([
        ...(manifest.excludedVehicleIds || []),
        manifest.vehicleId,
      ]),
      excludedDriverIds: this.uniqueIds([
        ...(manifest.excludedDriverIds || []),
        manifest.driverId,
      ]),
    };
    this.logger.log(
      `Re-dispatching ${targetOrders.length} order unit(s) after ${manifest.offerResolution}; offer ${nextAttempt}/${maxOfferAttempt}.`,
    );
    await this.planAutoDispatch(
      { orders: targetOrders, zoneId: manifest.zoneId || 'HCM-ALL' },
      retryContext.excludedVehicleIds,
      retryContext,
    );
  }

  @Cron('*/10 * * * * *')
  async expirePendingAddonOffers() {
    const expiredOffers = await this.addonOfferRepo.find({
      where: {
        status: AddonOfferStatus.PENDING,
        expiresAt: LessThanOrEqual(new Date()),
      },
    });

    for (const offer of expiredOffers) {
      await this.expireAddonOffer(offer.id);
    }
  }

  async getDriverAddonOffers(
    driverId: string,
    status: string = AddonOfferStatus.PENDING,
  ): Promise<ManifestAddonOffer[]> {
    await this.expirePendingAddonOffers();
    return this.addonOfferRepo.find({
      where: {
        driverId,
        status: status as ManifestAddonOffer['status'],
        expiresAt: MoreThan(new Date()),
      },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Applies an insertion-router offer to the manifest without deleting stops:
   * existing stops keep their id (and evidence, fee, contact data) and only get
   * a new sequence; only the new orders' stops are created. Returns null when
   * the route on the road is no longer the one the offer was computed for.
   */
  private async resequenceStopsInPlace(
    stopRepository: Repository<ManifestStop>,
    existingStops: ManifestStop[],
    offer: ManifestAddonOffer,
  ): Promise<ManifestStop[] | null> {
    const open: readonly string[] = [StopStatus.PENDING, StopStatus.IN_PROGRESS, StopStatus.ARRIVED];
    const proposed = [...offer.proposedStops].sort(
      (left, right) => left.sequence - right.sequence,
    );
    const proposedOldIds = new Set(
      proposed.filter((stop) => stop.stopId).map((stop) => stop.stopId!),
    );
    const openStops = existingStops.filter((stop) =>
      open.includes(stop.status),
    );
    if (
      openStops.length !== proposedOldIds.size ||
      openStops.some((stop) => !proposedOldIds.has(stop.id))
    ) {
      return null;
    }
    const byId = new Map(existingStops.map((stop) => [stop.id, stop]));
    for (const snapshot of proposed) {
      if (
        snapshot.stopId &&
        snapshot.status !== StopStatus.ARRIVED &&
        byId.get(snapshot.stopId)?.status === StopStatus.ARRIVED
      ) {
        return null;
      }
    }

    const closedStops = existingStops.filter(
      (stop) => !open.includes(stop.status),
    );
    const offset = Math.max(
      0,
      ...closedStops.map((stop) => stop.sequenceOrder),
    );
    const updated: ManifestStop[] = [];
    const created: ManifestStop[] = [];
    proposed.forEach((snapshot, index) => {
      const sequenceOrder = offset + index + 1;
      if (snapshot.stopId) {
        const stop = byId.get(snapshot.stopId)!;
        stop.sequenceOrder = sequenceOrder;
        // The driver was heading here, but the new route goes elsewhere first.
        if (stop.status === StopStatus.IN_PROGRESS && index !== 0) {
          stop.status = StopStatus.PENDING;
        }
        updated.push(stop);
        return;
      }
      created.push(
        stopRepository.create({
          manifestId: offer.manifestId,
          orderId: snapshot.orderId,
          shipmentUnitIds: snapshot.shipmentUnitIds || null,
          orderCode: snapshot.orderCode || null,
          sequenceOrder,
          stopType: snapshot.type,
          address: snapshot.address || null,
          lat: snapshot.lat,
          lng: snapshot.lng,
          weightKg: snapshot.weightKg || 0,
          volumeCbm: snapshot.volumeCbm || 0,
          shippingFee: snapshot.shippingFee || null,
          paymentMethod: snapshot.paymentMethod || null,
          declaredValue: snapshot.declaredValue || null,
          businessUserId: snapshot.businessUserId || null,
          customerName: snapshot.customerName || null,
          customerPhone: snapshot.customerPhone || null,
          status: StopStatus.PENDING,
        }),
      );
    });
    await stopRepository.save([...updated, ...created]);
    return [...closedStops, ...updated, ...created];
  }

  async acceptAddonOffer(id: string, driverId: string): Promise<Manifest> {
    const pendingOffer = await this.addonOfferRepo.findOne({ where: { id } });
    if (!pendingOffer) throw new NotFoundException('Add-on offer not found');
    if (pendingOffer.driverId !== driverId) throw new ForbiddenException('This add-on offer belongs to another driver');
    const current = await this.manifestRepo.findOne({ where: { id: pendingOffer.manifestId }, relations: { stops: true } });
    if (!current) throw new NotFoundException('Active manifest not found');
    if (pendingOffer.status === AddonOfferStatus.ACCEPTED) return current;
    await this.assertAcceptancePrerequisites(current, true);
    await this.assertAddonOrdersEligible(pendingOffer.newOrderIds, this.addonPickupStops(pendingOffer));
    const coordinator = this.escrowAcceptance;
    const { operation, replay } = await coordinator.claim(pendingOffer.manifestId, id, 'ADDON', driverId,
      async manager => {
        const offer = await manager.getRepository(ManifestAddonOffer).findOne({ where: { id } });
        if (!offer || offer.status !== AddonOfferStatus.PENDING || offer.driverId !== driverId || offer.expiresAt.getTime() <= Date.now())
          throw new ConflictException('Add-on offer is no longer available');
        // Routing IDs may be unit IDs; persisted pickups carry parent order IDs.
        // Reuse the C4 parent/unit mapping and exclude existing stop identities.
        return this.escrowHoldsFor(offer.manifestId, this.addonPickupStops(offer));
      });
    if (replay) return current;
    const runAddonAcceptance = () => coordinator.execute(operation,
      async (manager) => {
        await lockShipmentUnitReservations(manager, this.addonPickupStops(pendingOffer), { addonOfferId: id });
        const offerRepository = manager.getRepository(ManifestAddonOffer);
        const stopRepository = manager.getRepository(ManifestStop);
        const manifestRepository = manager.getRepository(Manifest);
        const offer = await offerRepository
          .createQueryBuilder('offer')
          .setLock('pessimistic_write')
          .where('offer.id = :id', { id })
          .getOne();

        if (!offer) {
          throw new NotFoundException('Add-on offer not found');
        }
        if (offer.driverId !== driverId) {
          throw new ForbiddenException(
            'This add-on offer belongs to another driver',
          );
        }
        if (offer.status !== AddonOfferStatus.PENDING) {
          throw new ConflictException(
            `Add-on offer is already ${offer.status.toLowerCase()}`,
          );
        }
        if (offer.expiresAt.getTime() <= Date.now()) {
          offer.status = AddonOfferStatus.EXPIRED;
          await offerRepository.save(offer);
          return {
            offer,
            expired: true,
            superseded: false,
            manifest: null as Manifest | null,
          };
        }

        const manifest = await manifestRepository
          .createQueryBuilder('manifest')
          .setLock('pessimistic_write')
          .where('manifest.id = :manifestId', { manifestId: offer.manifestId })
          .getOne();
        if (!manifest) {
          throw new NotFoundException('Active manifest not found');
        }

        const existingStops = await stopRepository
          .createQueryBuilder('stop')
          .setLock('pessimistic_write')
          .where('stop.manifest_id = :manifestId', { manifestId: manifest.id })
          .getMany();

        if (manifest.version !== offer.baseManifestVersion) {
          offer.status = AddonOfferStatus.SUPERSEDED;
          await offerRepository.save(offer);
          return {
            offer,
            expired: false,
            superseded: true,
            manifest: null as Manifest | null,
          };
        }

        if (manifest.driverId !== driverId || ![...RUNNING_MANIFEST_STATUSES].includes(manifest.status)) {
          throw new ConflictException('Active manifest is no longer eligible');
        }

        // Offers from the insertion router carry stop ids and re-sequence the
        // existing stops in place; older offers (VRP) rebuild the pending stops.
        let finalStops: ManifestStop[] | null = null;
        if (offer.proposedStops.some((stop) => stop.stopId)) {
          finalStops = await this.resequenceStopsInPlace(
            stopRepository,
            existingStops,
            offer,
          );
          if (!finalStops) {
            offer.status = AddonOfferStatus.SUPERSEDED;
            await offerRepository.save(offer);
            return {
              offer,
              expired: false,
              superseded: true,
              manifest: null as Manifest | null,
            };
          }
        } else {
          const stopSnapshotKey = (
            orderId: string,
            stopType: string,
            shipmentUnitIds?: string[] | null,
          ) => {
            const unitKey = (shipmentUnitIds || []).slice().sort().join(',');
            return `${orderId}:${stopType}:${unitKey || 'legacy'}`;
          };
          const preservedStops = existingStops.filter(
            (stop) => stop.status !== StopStatus.PENDING,
          );
          const preservedStopKeys = new Set(
            preservedStops.map((stop) =>
              stopSnapshotKey(
                stop.orderId,
                stop.stopType,
                stop.shipmentUnitIds,
              ),
            ),
          );
          const replacementSnapshots = offer.proposedStops
            .filter(
              (stop) =>
                !preservedStopKeys.has(
                  stopSnapshotKey(
                    stop.orderId,
                    stop.type,
                    stop.shipmentUnitIds,
                  ),
                ),
            )
            .sort((left, right) => left.sequence - right.sequence);
          const sequenceOffset = Math.max(
            0,
            ...preservedStops.map((stop) => stop.sequenceOrder),
          );

          await stopRepository.delete({
            manifestId: manifest.id,
            status: StopStatus.PENDING,
          });
          const replacementStops = replacementSnapshots.map((stop, index) =>
            stopRepository.create({
              manifestId: manifest.id,
              orderId: stop.orderId,
              shipmentUnitIds: stop.shipmentUnitIds || null,
              orderCode: stop.orderCode || null,
              sequenceOrder: sequenceOffset + index + 1,
              stopType: stop.type,
              address: stop.address || null,
              lat: stop.lat,
              lng: stop.lng,
              weightKg: stop.weightKg || 0,
              volumeCbm: stop.volumeCbm || 0,
              shippingFee: stop.shippingFee || null,
              paymentMethod: stop.paymentMethod || null,
              declaredValue: stop.declaredValue || null,
              businessUserId: stop.businessUserId || null,
              customerName: stop.customerName || null,
              customerPhone: stop.customerPhone || null,
              status: StopStatus.PENDING,
            }),
          );
          await stopRepository.save(replacementStops);
          finalStops = [...preservedStops, ...replacementStops];
        }

        const metrics = offer.proposedMetrics;
        if (offer.proposedStops.some((stop) => stop.stopId)) {
          // Offer của router chèn đơn mô tả phần tuyến CÒN LẠI, không phải cả
          // chuyến; cộng phần tăng thêm vào tổng của chuyến để số km/phút/kg
          // trên app (Home, chi tiết chuyến) vẫn là số của cả chuyến như trước
          // khi ghép đơn, thay vì đột ngột co về phần còn lại.
          const newPickups = offer.proposedStops.filter(
            (stop) => !stop.stopId && stop.type === 'PICKUP',
          );
          manifest.totalWeight =
            (manifest.totalWeight || 0) +
            newPickups.reduce((sum, stop) => sum + (stop.weightKg || 0), 0);
          manifest.totalVolume =
            (manifest.totalVolume || 0) +
            newPickups.reduce((sum, stop) => sum + (stop.volumeCbm || 0), 0);
          manifest.totalDistanceKm =
            Math.round(
              ((manifest.totalDistanceKm || 0) +
                (metrics.additionalDistanceKm || 0)) *
                10,
            ) / 10;
          manifest.estimatedDurationMinutes = Math.round(
            (manifest.estimatedDurationMinutes || 0) +
              (metrics.additionalMinutes || 0),
          );
        } else {
          manifest.totalWeight = metrics.totalWeightKg;
          manifest.totalVolume = metrics.totalVolumeCbm;
          manifest.totalDistanceKm = metrics.totalDistanceKm;
          manifest.estimatedDurationMinutes = metrics.estimatedMinutes;
        }
        manifest.weightUtilizationPercent =
          metrics.weightUtilizationPercent || 0;
        manifest.volumeUtilizationPercent =
          metrics.volumeUtilizationPercent || 0;
        manifest.totalOrders = new Set(
          finalStops.map((stop) => stop.orderId),
        ).size;
        manifest.stops = finalStops;
        const savedManifest = await manifestRepository.save(manifest);
        savedManifest.stops = manifest.stops;

        offer.status = AddonOfferStatus.ACCEPTED;
        await offerRepository.save(offer);
        await enqueueAssignmentEvents(manager, operation.id, savedManifest, this.addonPickupStops(offer));
        return {
          offer,
          expired: false,
          superseded: false,
          manifest: savedManifest,
        };
      },
      result => !result.expired && !result.superseded && !!result.manifest,
      async () => {
        await this.assertAcceptancePrerequisites(current, true);
        await this.assertAddonOrdersEligible(pendingOffer.newOrderIds, this.addonPickupStops(pendingOffer));
      },
    );
    const result = await runAddonAcceptance();
    if (!result) return this.manifestRepo.findOneOrFail({ where: { id: pendingOffer.manifestId }, relations: { stops: true } });

    if (result.expired || result.superseded || !result.manifest) {
      if (result.expired) {
        this.dispatchGateway.emitManifestAddonResolved(
          result.offer.driverId,
          'manifest.addon.expired',
          result.offer,
        );
        this.redispatchAddonOrders(result.offer);
      } else if (result.superseded) {
        // Tuyến đang chạy đã khác lúc offer được tính (vd tài xế vừa xong một
        // điểm): báo qua socket để app đóng hộp thoại có lý do, và trả đơn về
        // hàng chờ để điều phối lại thay vì đợi cron.
        this.dispatchGateway.emitManifestAddonResolved(
          result.offer.driverId,
          'manifest.addon.superseded',
          result.offer,
        );
        this.redispatchAddonOrders(result.offer);
      }
      throw new ConflictException(
        result.expired
          ? 'Add-on offer has expired'
          : 'Lộ trình đã thay đổi, đề xuất này không còn phù hợp. Vui lòng chờ đề xuất mới.',
      );
    }

    const activeManifest = await this.startPickupStops(result.manifest);
    // Stop cũ giữ ETA đã hứa; chỉ stop mới (chưa có ETA) được chốt ETA mới.
    this.recordPlannedEtas(result.manifest.id);

    this.dispatchGateway.emitManifestAddonResolved(
      result.offer.driverId,
      'manifest.addon.accepted',
      {
        offerId: result.offer.id,
        manifest: activeManifest,
      },
    );
    this.dispatchGateway.emitManifestUpdated(
      result.offer.driverId,
      activeManifest,
    );
    return activeManifest;
  }

  async rejectAddonOffer(
    id: string,
    driverId: string,
  ): Promise<ManifestAddonOffer> {
    const offer = await this.manifestRepo.manager.transaction(
      async (manager) => {
        const offerRepository = manager.getRepository(ManifestAddonOffer);
        const lockedOffer = await offerRepository
          .createQueryBuilder('offer')
          .setLock('pessimistic_write')
          .where('offer.id = :id', { id })
          .getOne();

        if (!lockedOffer) {
          throw new NotFoundException('Add-on offer not found');
        }
        if (lockedOffer.driverId !== driverId) {
          throw new ForbiddenException(
            'This add-on offer belongs to another driver',
          );
        }
        if (lockedOffer.status !== AddonOfferStatus.PENDING) {
          throw new ConflictException(
            `Add-on offer is already ${lockedOffer.status.toLowerCase()}`,
          );
        }

        lockedOffer.status =
          lockedOffer.expiresAt.getTime() <= Date.now()
            ? AddonOfferStatus.EXPIRED
            : AddonOfferStatus.REJECTED;
        return offerRepository.save(lockedOffer);
      },
    );

    const event =
      offer.status === AddonOfferStatus.EXPIRED
        ? 'manifest.addon.expired'
        : 'manifest.addon.rejected';
    this.dispatchGateway.emitManifestAddonResolved(
      offer.driverId,
      event,
      offer,
    );
    this.redispatchAddonOrders(offer);
    return offer;
  }

  private async expireAddonOffer(id: string): Promise<void> {
    const offer = await this.manifestRepo.manager.transaction(
      async (manager) => {
        const offerRepository = manager.getRepository(ManifestAddonOffer);
        const lockedOffer = await offerRepository
          .createQueryBuilder('offer')
          .setLock('pessimistic_write')
          .where('offer.id = :id', { id })
          .getOne();

        if (
          !lockedOffer ||
          lockedOffer.status !== AddonOfferStatus.PENDING ||
          lockedOffer.expiresAt.getTime() > Date.now()
        ) {
          return null;
        }

        lockedOffer.status = AddonOfferStatus.EXPIRED;
        return offerRepository.save(lockedOffer);
      },
    );

    if (offer) {
      this.logger.log(`Add-on offer ${offer.id} expired.`);
      this.dispatchGateway.emitManifestAddonResolved(
        offer.driverId,
        'manifest.addon.expired',
        offer,
      );
      this.redispatchAddonOrders(offer);
    }
  }

  private redispatchAddonOrders(offer: ManifestAddonOffer): void {
    if (!offer.newOrderSnapshots?.length) {
      this.logger.warn(
        `Cannot redispatch add-on offer ${offer.id}: no order snapshots were stored.`,
      );
      return;
    }

    this.manifestRepo
      .findOne({ where: { id: offer.manifestId } })
      .then((manifest) =>
        this.planAutoDispatch(
          {
            orders: offer.newOrderSnapshots,
            zoneId: manifest?.zoneId || 'HCM-ALL',
          },
          [offer.vehicleId],
        ),
      )
      .catch((error: Error) =>
        this.logger.error(
          `Re-dispatch for add-on offer ${offer.id} failed: ${error.message}`,
        ),
      );
  }

  /**
   * Số liệu hoạt động của một tài xế, dùng cho xét duyệt vay ký quỹ.
   *
   * Dispatcher là nơi duy nhất biết một chuyến đã hoàn thành hay chưa, nên
   * payment-service hỏi ở đây thay vì tự đoán.
   */
  /**
   * location-service hỏi trước khi mở cảnh báo nghi tai nạn (im lặng GPS lâu):
   * tài xế đang ARRIVED ở một điểm dừng thì đang chờ/giao hàng chứ không gặp
   * nạn; lastStopActionAt là lần cuối tài xế tự cập nhật một điểm dừng (bằng
   * chứng còn hoạt động), tính trên chuyến đang chạy.
   */
  async getDriverStopActivity(driverId: string): Promise<{
    driverId: string;
    atStop: boolean;
    arrivedStopId: string | null;
    lastStopActionAt: string | null;
  }> {
    const [row] = await this.stopRepo.query(
      `SELECT
         (SELECT s.id FROM manifest_stops s
            WHERE s.manifest_id = ANY(active.ids) AND s.status = '${StopStatus.ARRIVED}'
            ORDER BY s.sequence_order LIMIT 1) AS arrived_stop_id,
         (SELECT MAX(o.created_at) FROM stop_status_event_outbox o
            WHERE o.aggregate_id IN (
              SELECT s.id FROM manifest_stops s WHERE s.manifest_id = ANY(active.ids))) AS last_stop_action_at
       FROM (SELECT COALESCE(array_agg(m.id), '{}') AS ids FROM manifests m
               WHERE m.driver_id = $1 AND m.status IN (${toSqlInList(RUNNING_MANIFEST_STATUSES)})) active`,
      [driverId],
    );
    return {
      driverId,
      atStop: !!row?.arrived_stop_id,
      arrivedStopId: row?.arrived_stop_id ?? null,
      lastStopActionAt: row?.last_stop_action_at
        ? new Date(row.last_stop_action_at).toISOString()
        : null,
    };
  }

  async getDriverStats(driverId: string): Promise<{
    driverId: string;
    completedManifests: number;
    firstManifestAt: string | null;
    daysActive: number;
  }> {
    const [completedManifests, firstManifest] = await Promise.all([
      this.manifestRepo.count({ where: { driverId, status: ManifestStatus.COMPLETED } }),
      this.manifestRepo.findOne({
        where: { driverId },
        order: { createdAt: 'ASC' },
        select: { id: true, createdAt: true },
      }),
    ]);

    const firstManifestAt = firstManifest?.createdAt ?? null;
    const daysActive = firstManifestAt
      ? Math.floor(
          (Date.now() - new Date(firstManifestAt).getTime()) / 86_400_000,
        )
      : 0;

    return {
      driverId,
      completedManifests,
      firstManifestAt: firstManifestAt
        ? new Date(firstManifestAt).toISOString()
        : null,
      daysActive,
    };
  }

  async getAllManifests(): Promise<Manifest[]> {
    return this.manifestRepo.find({
      relations: { stops: true },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Các kiện của đơn đã được lấy thật (điểm PICKUP COMPLETED) — nguồn gốc của
   * sự thật cho bước huỷ đơn bên order-service. wholeOrder = true khi có điểm
   * lấy cũ không ghi shipmentUnitIds (lấy cả đơn).
   */
  async getCompletedPickups(orderId: string): Promise<{ wholeOrder: boolean; unitIds: string[] }> {
    const stops = await this.stopRepo.find({
      where: { orderId, stopType: 'PICKUP', status: StopStatus.COMPLETED },
      select: { id: true, shipmentUnitIds: true },
    });
    const unitIds = new Set<string>();
    let wholeOrder = false;
    for (const stop of stops) {
      if (!stop.shipmentUnitIds || stop.shipmentUnitIds.length === 0) wholeOrder = true;
      else stop.shipmentUnitIds.forEach((id) => unitIds.add(id));
    }
    return { wholeOrder, unitIds: [...unitIds] };
  }

  /**
   * Danh sách chuyến một tài xế được xem: chuyến đứng tên mình (kể cả đề nghị
   * đang chào mình) và các chuyến chào mở chưa có ai nhận — đúng những gì app
   * tài xế vẫn lọc ra trước đây, nhưng giờ lọc ở server.
   */
  async getManifestsVisibleToDriver(driverId: string): Promise<Manifest[]> {
    return this.manifestRepo.find({
      where: [
        { driverId },
        { driverId: IsNull(), status: ManifestStatus.OFFERED, offerExpiresAt: MoreThan(new Date()) },
      ],
      relations: { stops: true },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Returns only the active/past trip identity required by an order-tracking
   * surface. A parent order can be split into shipment units, so matching on
   * both the parent order id and its unit ids keeps the relation accurate
   * without denormalising a manifest code into order-service.
   */
  async getManifestSummariesByOrderId(
    orderId: string,
    shipmentUnitIds: string[] = [],
  ) {
    const query = this.manifestRepo
      .createQueryBuilder('manifest')
      .innerJoin('manifest.stops', 'stop')
      .select([
        'manifest.id',
        'manifest.manifestCode',
        'manifest.status',
        'manifest.totalOrders',
        'manifest.createdAt',
      ])
      .where('stop.order_id = :orderId', { orderId });

    if (shipmentUnitIds.length > 0) {
      query.orWhere('stop.shipment_unit_ids ?| ARRAY[:...shipmentUnitIds]', {
        shipmentUnitIds,
      });
    }

    return query.distinct(true).orderBy('manifest.createdAt', 'DESC').getMany();
  }

  async getManifestById(id: string): Promise<Manifest | null> {
    return this.manifestRepo.findOne({
      where: { id },
      relations: { stops: true },
    });
  }

  private async startPickupStops(manifest: Manifest): Promise<Manifest> {
    // Exactly one stop may be actionable at a time.  In particular, accepting
    // an add-on while en route must keep the current delivery active; starting
    // its new pickup here created two IN_PROGRESS stops and left the driver app
    // anchored to an obsolete destination.
    const hasActiveStop = manifest.stops.some((stop) =>
      ([StopStatus.IN_PROGRESS, StopStatus.ARRIVED] as readonly string[]).includes(stop.status),
    );
    const nextPendingStop = hasActiveStop
      ? undefined
      : this.findNextReadyStop(manifest.stops);

    if (nextPendingStop) {
      await this.updateStopStatus(
        nextPendingStop.id,
        StopStatus.IN_PROGRESS,
        'Driver accepted the assigned delivery route.',
      );
    }

    const activeManifest = await this.getManifestById(manifest.id);
    if (!activeManifest) {
      throw new NotFoundException(`Manifest ${manifest.id} no longer exists.`);
    }
    return activeManifest;
  }

  /**
   * Order Splitting Logic (Multi-Vehicle Knapsack Splitting)
   * Splits a large order that exceeds available truck capacities into sub-orders.
   */
  private splitLargeOrder(
    order: OrderInputDto,
    maxCapWeight: number,
    maxCapVolume: number,
  ): OrderInputDto[] {
    if (order.allowSplit === false) {
      return [order];
    }

    const targetMaxWeight = Math.max(10, maxCapWeight * 0.9); // 90% threshold for safety margin
    const targetMaxVolume = Math.max(0.1, maxCapVolume * 0.9);

    // Case 1: Order has detailed sub-items
    if (order.items && order.items.length > 0) {
      const parts: any[][] = [[]];
      let currentPartWeight = 0;
      let currentPartVolume = 0;

      // Sort items descending by weight
      const sortedItems = [...order.items].sort(
        (a, b) => b.weightKg - a.weightKg,
      );

      for (const item of sortedItems) {
        const itemW = item.weightKg || 1;
        const itemV = item.volumeCbm || 0.01;

        if (
          (currentPartWeight + itemW > targetMaxWeight ||
            currentPartVolume + itemV > targetMaxVolume) &&
          parts[parts.length - 1].length > 0
        ) {
          parts.push([]);
          currentPartWeight = 0;
          currentPartVolume = 0;
        }

        parts[parts.length - 1].push(item);
        currentPartWeight += itemW;
        currentPartVolume += itemV;
      }

      const totalParts = parts.length;
      return parts.map((partItems, idx) => {
        const partNum = idx + 1;
        const partWeight = partItems.reduce((s, i) => s + (i.weightKg || 0), 0);
        const partVolume = partItems.reduce(
          (s, i) => s + (i.volumeCbm || 0),
          0,
        );

        return {
          ...order,
          orderId: `${order.orderId}_PART_${partNum}`,
          orderCode: `${order.orderCode || order.orderId} [Phần ${partNum}/${totalParts}]`,
          parentOrderId: order.orderId,
          partNumber: partNum,
          totalParts: totalParts,
          weightKg: Math.round(partWeight * 100) / 100,
          volumeCbm: Math.round(partVolume * 1000) / 1000,
          items: partItems,
        };
      });
    }

    // Case 2: Order does not have individual items list, only aggregate weight/volume
    const orderWeight = order.weightKg || 1;
    const orderVolume = order.volumeCbm || 0.05;

    const numPartsWeight = Math.ceil(orderWeight / targetMaxWeight);
    const numPartsVolume = Math.ceil(orderVolume / targetMaxVolume);
    const totalParts = Math.max(2, Math.max(numPartsWeight, numPartsVolume));

    const subOrders: OrderInputDto[] = [];
    const splitWeight = Math.round((orderWeight / totalParts) * 100) / 100;
    const splitVolume = Math.round((orderVolume / totalParts) * 1000) / 1000;

    for (let partNum = 1; partNum <= totalParts; partNum++) {
      subOrders.push({
        ...order,
        orderId: `${order.orderId}_PART_${partNum}`,
        orderCode: `${order.orderCode || order.orderId} [Phần ${partNum}/${totalParts}]`,
        parentOrderId: order.orderId,
        partNumber: partNum,
        totalParts: totalParts,
        weightKg: splitWeight,
        volumeCbm: splitVolume,
      });
    }

    return subOrders;
  }

  /**
   * Preprocess candidate orders: automatically splits oversized orders across available trucks
   */
  private preprocessOrdersForSplitting(
    orders: OrderInputDto[],
    vehicles: VehicleInputDto[],
  ): OrderInputDto[] {
    if (!vehicles || vehicles.length === 0 || !orders || orders.length === 0) {
      return orders;
    }

    const maxTruckWeight = Math.max(
      ...vehicles.map((v) => v.maxWeightKg || 500),
    );
    const maxTruckVolume = Math.max(
      ...vehicles.map((v) => v.maxVolumeCbm || 4),
    );

    const processedOrders: OrderInputDto[] = [];

    for (const order of orders) {
      const orderW = order.weightKg || 1;
      const orderV = order.volumeCbm || 0.05;

      if (
        !order.shipmentUnitId &&
        (orderW > maxTruckWeight || orderV > maxTruckVolume)
      ) {
        this.logger.log(
          `[Order Splitting] Order ${order.orderCode || order.orderId} exceeds maximum truck capacity (${orderW}kg/${orderV}m³ > max truck ${maxTruckWeight}kg/${maxTruckVolume}m³). Splitting order into sub-orders...`,
        );
        const subOrders = this.splitLargeOrder(
          order,
          maxTruckWeight,
          maxTruckVolume,
        );
        this.logger.log(
          `[Order Splitting] Order ${order.orderCode || order.orderId} split into ${subOrders.length} parts.`,
        );
        processedOrders.push(...subOrders);
      } else {
        processedOrders.push(order);
      }
    }

    return processedOrders;
  }

  /**
   * Dispatch Board kéo-thả: điều phối viên tự chọn thẳng một xe cho một đơn
   * (thường là đơn CANCELED/DELAYED cần điều phối lại ngay), bỏ qua vòng lặp
   * VRP auto-expand-radius. Manifest vẫn được tạo ở trạng thái OFFERED và đi
   * qua đúng luồng accept/reject/escrow sẵn có của tài xế — chỉ có bước chọn
   * xe là thủ công.
   */
  async manualAssignOrder(orderId: string, vehicleId: string, driverIdInput?: string, shipmentUnitIds?: string[]): Promise<Manifest> {
    const prepared = await this.prepareManualAssignment(orderId, vehicleId, driverIdInput, shipmentUnitIds);
    let saved: Manifest;
    try {
      saved = await this.manifestRepo.manager.transaction(manager => prepared.persist(manager));
    } catch (error: any) {
      if (error?.code === '23505') throw new ConflictException('Xe/t?i x? v?a b? kho? b?i m?t chuy?n kh?c. Vui l?ng th? l?i.');
      if (['55P03', '40P01', '40001'].includes(error?.code)) throw new ConflictException('UNIT_RESERVATION_BUSY');
      throw error;
    }
    prepared.notify(saved);
    return saved;
  }

  async prepareManualAssignment(
    orderId: string,
    vehicleId: string,
    driverIdInput?: string,
    shipmentUnitIds?: string[],
    captureApprovalState = false,
  ) {
    const orderRes = await fetch(
      `${this.orderServiceUrl}/api/v1/orders/${orderId}`,
      {
        headers: this.internalHeaders(),
      },
    );
    if (!orderRes.ok) {
      throw new NotFoundException(
        `Order ${orderId} not found (order-service HTTP ${orderRes.status}).`,
      );
    }
    const orderPayload = await orderRes.json();
    const order = orderPayload?.data || orderPayload;
    if (!order?.contact?.senderAddress || !order?.contact?.receiverAddress) {
      throw new BadRequestException(
        'Order is missing pickup/delivery contact details.',
      );
    }
    if (!isValidCoordinate(order.contact.senderLat, order.contact.senderLng)) {
      throw new BadRequestException('INVALID_PICKUP_COORDINATES');
    }
    if (
      !isValidCoordinate(order.contact.receiverLat, order.contact.receiverLng)
    ) {
      throw new BadRequestException('INVALID_DELIVERY_COORDINATES');
    }

    const vehicleRes = await fetch(
      `${this.fleetServiceUrl}/api/v1/vehicles/${vehicleId}`,
      {
        headers: this.internalHeaders(),
      },
    );
    if (!vehicleRes.ok) {
      throw new NotFoundException(
        `Vehicle ${vehicleId} not found (fleet-service HTTP ${vehicleRes.status}).`,
      );
    }
    const vehicle = await vehicleRes.json();
    const driverId = driverIdInput || vehicle.currentDriverId;
    if (!driverId) {
      throw new BadRequestException(
        `Vehicle ${vehicle.plateNumber} has no driver currently assigned.`,
      );
    }
    if (vehicle.status !== 'ACTIVE') {
      throw new ConflictException(
        `Vehicle ${vehicle.plateNumber} is not ACTIVE (current status: ${vehicle.status}).`,
      );
    }
    // Cùng điều kiện với gatherAvailableVehicles: xe thiếu tải trọng hoặc kích
    // thước thùng thì luồng tự động không bao giờ dùng, gán tay cũng vậy —
    // trước đây coi là "không giới hạn" nên thả bao nhiêu kg cũng lọt.
    const maxWeightKg = Number(vehicle.maxWeight);
    const boxLengthCm = Number(vehicle.boxLength);
    const boxWidthCm = Number(vehicle.boxWidth);
    const boxHeightCm = Number(vehicle.boxHeight);
    if (
      ![maxWeightKg, boxLengthCm, boxWidthCm, boxHeightCm].every(
        (value) => Number.isFinite(value) && value > 0,
      )
    ) {
      throw new BadRequestException(
        `Xe ${vehicle.plateNumber} chưa khai báo đủ tải trọng và kích thước thùng nên không thể điều phối.`,
      );
    }

    const conflictingManifest = await this.manifestRepo.findOne({
      where: [
        { driverId, status: In([...LIVE_MANIFEST_STATUSES]) },
        { vehicleId, status: In([...LIVE_MANIFEST_STATUSES]) },
      ],
    });
    if (conflictingManifest) {
      throw new ConflictException(
        `Xe/tài xế đang bận với chuyến ${conflictingManifest.manifestCode}. Hãy chọn xe khác.`,
      );
    }

    // Cả đơn (unitIds = null) hay chỉ tập kiện được kéo — dùng chung một cách
    // tính để chặn cứng quá tải/quá khổ nhất quán giữa hai trường hợp.
    await this.assertAcceptancePrerequisites({ driverId, vehicleId } as Manifest);
    const payload = this.resolveManualAssignUnits(order, shipmentUnitIds);

    // conflictingManifest ở trên chỉ bắt xe/tài xế đang bận — không bắt được
    // trường hợp CHÍNH ĐƠN NÀY đã nằm trong một chuyến active khác (vd vừa
    // được processNewOrder auto-dispatch, hoặc đã bị kéo tay trước đó).
    // resolveManualAssignUnits() cũng không đủ: nó chỉ chặn qua
    // shipmentUnit.status ở order-service, mà trạng thái đó chỉ được cập
    // nhật khi tài xế ACCEPT manifest — trong lúc manifest còn ở OFFERED
    // (chưa ai accept), shipment unit vẫn còn CREATED nên không bắt được.
    // Phải tự tra thẳng bảng manifest/stop của chính dispatcher-service.
    const conflictingOrderManifest = await this.findActiveManifestForOrderUnits(
      order.id,
      payload.unitIds,
    );
    if (conflictingOrderManifest) {
      throw new ConflictException(
        `Đơn ${order.orderCode} đã có kiện đang nằm trong chuyến ${conflictingOrderManifest.manifestCode} (${conflictingOrderManifest.status}). Huỷ/chờ chuyến đó xử lý xong trước khi gán thủ công lại.`,
      );
    }

    const totalWeightKg = payload.weightKg;
    const totalVolumeCbm = payload.volumeCbm;
    const totalDeclaredValue = payload.declaredValue;
    // Gán thủ công một phần kiện: điểm dừng chỉ mang phần phí ship của các kiện đó.
    const stopShippingFee = payload.unitIds
      ? shippingFeeShare(
          order.shippingFee,
          this.orderDeclaredValue(order.items || []),
          (order.shipmentUnits || []).length,
          totalDeclaredValue,
          payload.unitIds.length,
        )
      : order.shippingFee ?? null;
    const maxVolumeCbm = (boxLengthCm * boxWidthCm * boxHeightCm) / 1_000_000;

    if (totalWeightKg > maxWeightKg) {
      throw new BadRequestException(
        `Đơn hàng (${totalWeightKg.toFixed(1)}kg) vượt tải trọng xe ${vehicle.plateNumber} (${maxWeightKg}kg).`,
      );
    }
    if (totalVolumeCbm > maxVolumeCbm) {
      throw new BadRequestException(
        `Đơn hàng (${totalVolumeCbm.toFixed(2)}m³) vượt thể tích thùng xe ${vehicle.plateNumber} (${maxVolumeCbm.toFixed(2)}m³).`,
      );
    }
    const oversizedItem = payload.parcels.find(
      (item: any) =>
        !this.itemFitsBox(item, boxLengthCm, boxWidthCm, boxHeightCm),
    );
    if (oversizedItem) {
      throw new BadRequestException(
        `Kiện "${oversizedItem.itemName || ''}" không vừa kích thước thùng xe ${vehicle.plateNumber}.`,
      );
    }
    // Tổng thể tích vừa chưa chắc xếp được: như VRP, từ 2 kiện trở lên thì
    // xếp 3D thật trong thùng (ai-routing) trước khi chào chuyến.
    if (payload.parcels.length > 1) {
      const unpackable = await this.findUnpackableParcels(
        payload.parcels,
        {
          vehicleId,
          driverId,
          plateNumber: vehicle.plateNumber,
          maxWeightKg,
          maxVolumeCbm,
          boxLengthM: boxLengthCm / 100,
          boxWidthM: boxWidthCm / 100,
          boxHeightM: boxHeightCm / 100,
        },
        order,
      );
      if (unpackable.length > 0) {
        const names = [
          ...new Set(
            unpackable.map((item: any) => item.itemName || 'không tên'),
          ),
        ];
        throw new BadRequestException(
          `Không xếp được các kiện vào thùng xe ${vehicle.plateNumber} dù tổng thể tích vừa (vướng: ${names.join(', ')}). Hãy tách kiện sang xe khác.`,
        );
      }
    }

    // Như điều phối tự động (attachEscrowCapacities): tài xế phải đủ số dư khả
    // dụng để ký quỹ tiền hàng — trước đây gán tay vẫn chào cho tài xế thiếu
    // tiền, tới lúc bấm nhận mới hỏng (409) và mất một lượt chào của đơn.
    await this.assertManualAssignEscrow(driverId, totalDeclaredValue, vehicle.plateNumber);

    const distanceKm =
      order.contact.senderLat && order.contact.receiverLat
        ? haversineKm(
            order.contact.senderLat,
            order.contact.senderLng,
            order.contact.receiverLat,
            order.contact.receiverLng,
          )
        : 0;

    const manifestCode = `MNF-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
    const manifest = this.manifestRepo.create({
      manifestCode,
      driverId,
      vehicleId,
      zoneId: null,
      status: ManifestStatus.OFFERED,
      // Một manifest gán tay chỉ chứa đúng đơn này, nên mang luôn loại dịch vụ của đơn.
      serviceType: order.serviceType === 'EXPRESS' ? 'EXPRESS' : 'STANDARD',
      offerExpiresAt: new Date(
        Date.now() + this.manifestOfferTimeoutSeconds * 1_000,
      ),
      offerAttempt: 1,
      excludedVehicleIds: [],
      excludedDriverIds: [],
      offerResolution: null,
      totalOrders: 1,
      totalWeight: totalWeightKg,
      totalVolume: totalVolumeCbm,
      totalDistanceKm: Math.round(distanceKm * 10) / 10,
      estimatedDurationMinutes: Math.round((distanceKm / 30) * 60) + 10,
      weightUtilizationPercent:
        maxWeightKg > 0
          ? Math.min(100, Math.round((totalWeightKg / maxWeightKg) * 100))
          : 0,
      volumeUtilizationPercent:
        maxVolumeCbm > 0
          ? Math.min(100, Math.round((totalVolumeCbm / maxVolumeCbm) * 100))
          : 0,
    });

    await this.assertAcceptancePrerequisites({ driverId, vehicleId } as Manifest);
    await this.assertOrderStopsEligible([{ orderId: order.id, shipmentUnitIds: payload.unitIds }]);

    const approvalLocation = captureApprovalState ? await this.fetchDriverCurrentLocation(driverId) : null;
    if (captureApprovalState && !approvalLocation) throw new ConflictException('NO_FRESH_LOCATION');
    const businessFingerprint = createHash('sha256').update(JSON.stringify({ order, vehicle, payload, approvalLocation })).digest('hex');
    const persist = async (manager: EntityManager, approved?: ApprovedRoute, validateLocked?: () => Promise<void>) => {
        await lockShipmentUnitReservations(manager, [{ orderId: order.id, shipmentUnitIds: payload.unitIds }]);
        if (validateLocked) await validateLocked();
        if (approved) {
          if (approved.driverId !== driverId || approved.vehicleId !== vehicleId || approved.parentOrderId !== order.id
            || JSON.stringify([...approved.shipmentUnitIds].sort()) !== JSON.stringify([...(payload.unitIds || [])].sort())
            || Date.parse(approved.expiresAt) <= Date.now()) throw new ConflictException('APPROVAL_ROUTE_MISMATCH');
          manifest.totalDistanceKm = approved.distanceKm;
          manifest.estimatedDurationMinutes = approved.estimatedMinutes;
        }
        const manifestRepository = manager.getRepository(Manifest);
        const stopRepository = manager.getRepository(ManifestStop);
        const saved = await manifestRepository.save(manifest);

        let stops = [
          stopRepository.create({
            manifestId: saved.id,
            orderId: order.id,
            shipmentUnitIds: payload.unitIds,
            orderCode: order.orderCode,
            sequenceOrder: 1,
            stopType: 'PICKUP',
            address: order.contact.senderAddress,
            lat: order.contact.senderLat ?? null,
            lng: order.contact.senderLng ?? null,
            weightKg: totalWeightKg,
            volumeCbm: totalVolumeCbm,
            shippingFee: stopShippingFee,
            paymentMethod: order.paymentMethod ?? null,
            declaredValue: totalDeclaredValue,
            businessUserId: order.customerId ?? null,
            customerName: order.contact.senderName ?? null,
            customerPhone: order.contact.senderPhone ?? null,
            status: StopStatus.PENDING,
          }),
          stopRepository.create({
            manifestId: saved.id,
            orderId: order.id,
            shipmentUnitIds: payload.unitIds,
            orderCode: order.orderCode,
            sequenceOrder: 2,
            stopType: 'DELIVERY',
            address: order.contact.receiverAddress,
            lat: order.contact.receiverLat ?? null,
            lng: order.contact.receiverLng ?? null,
            weightKg: totalWeightKg,
            volumeCbm: totalVolumeCbm,
            shippingFee: stopShippingFee,
            paymentMethod: order.paymentMethod ?? null,
            declaredValue: totalDeclaredValue,
            businessUserId: order.customerId ?? null,
            customerName: order.contact.receiverName ?? null,
            customerPhone: order.contact.receiverPhone ?? null,
            status: StopStatus.PENDING,
          }),
        ];
        if (approved) {
          const units = this.buildUnitOrderInputs(order, payload.unitIds || []);
          stops = approved.stops.map(step => {
            const unit = units.find(input => input.shipmentUnitId === step.shipmentUnitId);
            if (!unit) throw new ConflictException('APPROVAL_ROUTE_MISMATCH');
            const base = stops[step.type === 'PICKUP' ? 0 : 1];
            return stopRepository.create({ ...base, sequenceOrder: step.sequence,
              shipmentUnitIds: [step.shipmentUnitId], weightKg: unit.weightKg,
              volumeCbm: unit.volumeCbm, declaredValue: unit.declaredValue ?? null,
              shippingFee: unit.shippingFee ?? null });
          });
        }
        await stopRepository.save(stops);
        if (approved && Date.parse(approved.expiresAt) <= Date.now()) throw new ConflictException('APPROVAL_PROPOSAL_EXPIRED');
        saved.stops = stops;
        return saved;

    };
    return { persist, businessFingerprint, notify: (savedManifest: Manifest) => {
      this.notifyCommittedManifestOffer(savedManifest);
      this.logger.log(`Manual assign: order ${order.orderCode} -> vehicle ${vehicle.plateNumber} (manifest ${manifestCode}).`);
    } };
  }

  private itemFitsBox(
    item: any,
    boxLengthCm: number,
    boxWidthCm: number,
    boxHeightCm: number,
  ): boolean {
    const dims = [item.length || 0, item.width || 0, item.height || 0].sort(
      (a, b) => a - b,
    );
    const box = [boxLengthCm, boxWidthCm, boxHeightCm].sort((a, b) => a - b);
    return dims[0] <= box[0] && dims[1] <= box[1] && dims[2] <= box[2];
  }

  /**
   * Xếp 3D các kiện (mỗi phần tử = một kiện vật lý) vào thùng xe bằng đúng bộ
   * xếp hàng VRP dùng (ai-routing BinPackingService). Trả về các kiện không
   * xếp được; ai-routing không phản hồi thì báo 503 như nhánh chèn add-on.
   */
  private async findUnpackableParcels(
    parcels: any[],
    vehicle: VehicleInputDto,
    order: any,
  ): Promise<any[]> {
    const pickup = {
      lat: order.contact.senderLat,
      lng: order.contact.senderLng,
      address: order.contact.senderAddress,
    };
    const delivery = {
      lat: order.contact.receiverLat,
      lng: order.contact.receiverLng,
      address: order.contact.receiverAddress,
    };
    const orders = parcels.map((item: any, index: number) => {
      const lengthCm = item.length || 0;
      const widthCm = item.width || 0;
      const heightCm = item.height || 0;
      return {
        orderId: `parcel-${index}`,
        orderCode: order.orderCode,
        weightKg: item.weight || 0,
        volumeCbm: (lengthCm * widthCm * heightCm) / 1_000_000,
        lengthCm,
        widthCm,
        heightCm,
        pickup,
        delivery,
      };
    });

    let result: any;
    try {
      const res = await fetch(
        `${this.aiRoutingUrl}/api/v1/routing/check-packing`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orders, vehicle }),
          signal: AbortSignal.timeout(this.aiRoutingInsertTimeoutMs),
        },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      result = await res.json();
    } catch (error: any) {
      this.logger.warn(
        `AI Routing check-packing failed for vehicle ${vehicle.vehicleId}: ${error.message}`,
      );
      throw new ServiceUnavailableException(
        'Dịch vụ xếp hàng (AI Routing) không phản hồi. Vui lòng thử lại.',
      );
    }
    if (result?.is_feasible === true) return [];
    const failed = new Set<string>(result?.failed_orders || []);
    const unpackable = parcels.filter((_, index) =>
      failed.has(`parcel-${index}`),
    );
    // Không khả thi mà không chỉ ra kiện nào (vd vượt tổng thể tích) — coi cả lô là vướng.
    return unpackable.length > 0 ? unpackable : parcels;
  }

  /**
   * Resolve the physical load and selected units for manual assignment.
   * Unit-aware full orders select remaining CREATED units; legacy orders
   * retain item times quantity totals and order-level stops.
   */
  /**
   * Checks dispatcher-service's own manifest/stop tables — not order-service's
   * shipment-unit status, which lags until a driver ACCEPTs — for whether the
   * requested order (or specific unit IDs, when scoped) already has a stop on
   * a still-active (OFFERED/ASSIGNED/IN_PROGRESS) manifest. `unitIds: null`
   * means "the whole order", which conflicts with ANY active stop for it;
   * a legacy stop with no unit-level granularity (`shipmentUnitIds` empty)
   * is treated as covering the whole order too, so it conflicts with any
   * requested subset.
   */
  /** Số kiện đầu vào được VRP xếp vào ít nhất một chuyến. */
  private countPlannedOrders(vrpResult: any, orders: OrderInputDto[]): number {
    const planned = new Set<string>(
      (vrpResult?.manifests || []).flatMap((plan: any) => plan.orderIds || []),
    );
    return orders.filter((order) => planned.has(order.orderId)).length;
  }

  /** Đơn cha (của các kiện đang chờ) đã có kiện khác trên một chuyến chưa kết thúc. */
  private async parentOrdersOnLiveManifests(orders: OrderInputDto[]): Promise<Set<string>> {
    const parentIds = this.uniqueIds(
      orders.map((order) => order.parentOrderId).filter((id): id is string => !!id),
    );
    if (parentIds.length === 0) return new Set();
    const stops = (await this.stopRepo.find({
      where: {
        orderId: In(parentIds),
        manifest: { status: In([ManifestStatus.OFFERED, ManifestStatus.ASSIGNED, StopStatus.IN_PROGRESS]) },
      },
      relations: { manifest: true },
    })) ?? [];
    return new Set(
      stops
        .filter((stop) => stop.status !== StopStatus.FAILED && stop.status !== StopStatus.CANCELED)
        .map((stop) => stop.orderId),
    );
  }

  private async findActiveManifestForOrderUnits(
    orderId: string,
    unitIds: string[] | null,
  ): Promise<Manifest | null> {
    const activeManifests =
      (await this.manifestRepo.find({
        where: { status: In([...LIVE_MANIFEST_STATUSES]) },
        relations: { stops: true },
      })) ?? [];

    for (const manifest of activeManifests) {
      for (const stop of manifest.stops || []) {
        if (stop.orderId !== orderId) continue;
        if (stop.status === StopStatus.FAILED || stop.status === StopStatus.CANCELED) continue;

        const stopUnitIds = stop.shipmentUnitIds?.length
          ? stop.shipmentUnitIds
          : null;
        const overlaps =
          !unitIds || !stopUnitIds
            ? true
            : stopUnitIds.some((id) => unitIds.includes(id));
        if (overlaps) return manifest;
      }
    }
    return null;
  }

  private resolveManualAssignUnits(
    order: any,
    shipmentUnitIds?: string[],
  ): {
    unitIds: string[] | null;
    weightKg: number;
    volumeCbm: number;
    declaredValue: number;
    /** Mỗi phần tử là một kiện vật lý (item lặp theo quantity) — đầu vào xếp thùng. */
    parcels: any[];
  } {
    this.assertManualOrderEligible(order);
    if ((!shipmentUnitIds || !shipmentUnitIds.length) && order.shipmentUnits?.length) {
      const remaining = order.shipmentUnits.filter((unit: any) => unit.status === 'CREATED').map((unit: any) => unit.id);
      if (!remaining.length) throw new ConflictException('ORDER_HAS_NO_ELIGIBLE_UNITS');
      return this.resolveManualAssignUnits(order, remaining);
    }
    const items: any[] = order.items || [];
    const itemById = new Map<string, any>(
      items.map((item: any) => [item.id, item]),
    );

    if (shipmentUnitIds && shipmentUnitIds.length > 0) {
      const requested = new Set(shipmentUnitIds);
      const allUnits: any[] = order.shipmentUnits || [];
      const selected = allUnits.filter((unit) => requested.has(unit.id));

      const foundIds = new Set(selected.map((unit) => unit.id));
      const missing = shipmentUnitIds.filter((id) => !foundIds.has(id));
      if (missing.length) {
        throw new NotFoundException(
          `Không tìm thấy kiện trên đơn ${order.orderCode}: ${missing.join(', ')}.`,
        );
      }

      const notCreated = selected.filter((unit) => unit.status !== 'CREATED');
      if (notCreated.length) {
        throw new ConflictException(
          `Kiện ${notCreated.map((unit) => unit.unitCode || unit.id).join(', ')} đã được điều phối hoặc không còn ở trạng thái chờ.`,
        );
      }

      let weightKg = 0;
      let volumeCbm = 0;
      let declaredValue = 0;
      const parcels: any[] = [];
      for (const unit of selected) {
        const item = itemById.get(unit.orderItemId) || {};
        weightKg += item.weight || 0;
        volumeCbm +=
          ((item.length || 0) * (item.width || 0) * (item.height || 0)) /
          1_000_000;
        declaredValue += item.declaredValue || 0;
        parcels.push(item);
      }
      return {
        unitIds: selected.map((unit) => unit.id),
        weightKg,
        volumeCbm,
        declaredValue,
        parcels,
      };
    }

    const weightKg = items.reduce(
      (sum: number, item: any) =>
        sum + (item.weight || 0) * (item.quantity || 1),
      0,
    );
    const volumeCbm = items.reduce(
      (sum: number, item: any) =>
        sum +
        (((item.length || 0) * (item.width || 0) * (item.height || 0)) /
          1_000_000) *
          (item.quantity || 1),
      0,
    );
    const declaredValue = items.reduce(
      (sum: number, item: any) =>
        sum + (item.declaredValue || 0) * (item.quantity || 1),
      0,
    );
    return {
      unitIds: null,
      weightKg,
      volumeCbm,
      declaredValue,
      parcels: items.flatMap((item: any) =>
        Array.from({ length: Math.max(1, item.quantity || 1) }, () => item),
      ),
    };
  }

  /**
   * Dựng OrderInputDto cấp kiện cho VRP khi chèn thủ công vào một chuyến đang
   * chạy. Mỗi kiện là một routing order riêng (orderId = shipmentUnitId,
   * parentOrderId = đơn cha) — đúng khuôn `gatherCandidateOrders`, để
   * `buildStopSnapshots` gộp lại đúng đơn và giữ đủ id kiện.
   */
  private buildUnitOrderInputs(
    order: any,
    shipmentUnitIds?: string[],
  ): OrderInputDto[] {
    this.assertManualOrderEligible(order);
    const items: any[] = order.items || [];
    const itemById = new Map<string, any>(
      items.map((item: any) => [item.id, item]),
    );
    const base = {
      orderCode: order.orderCode,
      pickup: {
        lat: order.contact?.senderLat,
        lng: order.contact?.senderLng,
        address: order.contact?.senderAddress,
        contactName: order.contact?.senderName,
        contactPhone: order.contact?.senderPhone,
      },
      delivery: {
        lat: order.contact?.receiverLat,
        lng: order.contact?.receiverLng,
        address: order.contact?.receiverAddress,
        contactName: order.contact?.receiverName,
        contactPhone: order.contact?.receiverPhone,
      },
      shippingFee: order.shippingFee || 0,
      paymentMethod: order.paymentMethod,
      businessUserId: order.customerId,
    };

    const allUnits: any[] = order.shipmentUnits || [];
    if (allUnits.length === 0) {
      // Đơn kiểu cũ không có shipment unit — route ở cấp đơn.
      const weightKg = items.reduce(
        (sum: number, item: any) =>
          sum + (item.weight || 0) * (item.quantity || 1),
        0,
      );
      const volumeCbm = items.reduce(
        (sum: number, item: any) =>
          sum +
          (((item.length || 0) * (item.width || 0) * (item.height || 0)) /
            1_000_000) *
            (item.quantity || 1),
        0,
      );
      const declaredValue = items.reduce(
        (sum: number, item: any) =>
          sum + (item.declaredValue || 0) * (item.quantity || 1),
        0,
      );
      return [
        {
          ...base,
          orderId: order.id,
          weightKg,
          volumeCbm,
          declaredValue,
        } as OrderInputDto,
      ];
    }

    const requested =
      shipmentUnitIds && shipmentUnitIds.length > 0
        ? new Set(shipmentUnitIds)
        : null;
    const selected = allUnits.filter((unit) =>
      requested ? requested.has(unit.id) : unit.status === 'CREATED',
    );
    if (requested) {
      const missing = [...requested].filter(
        (id) => !selected.some((unit) => unit.id === id),
      );
      if (missing.length) {
        throw new NotFoundException(
          `Không tìm thấy kiện trên đơn ${order.orderCode}: ${missing.join(', ')}.`,
        );
      }
      const notCreated = selected.filter((unit) => unit.status !== 'CREATED');
      if (notCreated.length) {
        throw new ConflictException(
          `Kiện ${notCreated.map((unit) => unit.unitCode || unit.id).join(', ')} đã được điều phối hoặc không còn ở trạng thái chờ.`,
        );
      }
    }
    if (selected.length === 0) {
      throw new BadRequestException(
        `Đơn ${order.orderCode} không còn kiện nào ở trạng thái chờ để điều phối.`,
      );
    }

    return selected.map((unit) => {
      const item: any = itemById.get(unit.orderItemId) || {};
      const lengthCm = item.length || 0;
      const widthCm = item.width || 0;
      const heightCm = item.height || 0;
      return {
        ...base,
        orderId: unit.id,
        parentOrderId: order.id,
        shipmentUnitId: unit.id,
        orderCode: unit.unitCode || order.orderCode,
        weightKg: item.weight || 0,
        volumeCbm: (lengthCm * widthCm * heightCm) / 1_000_000,
        lengthCm,
        widthCm,
        heightCm,
        declaredValue: item.declaredValue || 0,
        shippingFee: shippingFeeShare(
          order.shippingFee,
          this.orderDeclaredValue(items),
          allUnits.length,
          item.declaredValue || 0,
          1,
        ),
      } as OrderInputDto;
    });
  }

  /** Tổng giá trị khai báo của cả đơn (mỗi món × số lượng). */
  private orderDeclaredValue(items: any[]): number {
    return items.reduce((sum: number, item: any) => sum + (item.declaredValue || 0) * (item.quantity || 1), 0);
  }

  /** Returns a verified fresh heartbeat; missing GPS never permits a tracking fallback. */
  private async fetchDriverCurrentLocation(
    driverId: string,
  ): Promise<{ lat: number; lng: number } | null> {
    const locationUrl =
      process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
    try {
      const response = await fetch(
        `${locationUrl}/api/v1/locations/internal/drivers/${encodeURIComponent(driverId)}`,
        {
          headers: this.internalHeaders(),
          signal: AbortSignal.timeout(this.fleetRequestTimeoutMs),
        },
      );
      if (!response.ok) return null;
      const payload = await response.json();
      const location = payload?.data ?? payload;
      return this.freshDispatchLocation(location, driverId);
    } catch {
      return null;
    }
  }

  /**
   * Tải đang chở (từ các điểm đã xong) và các điểm dừng chưa xong của một
   * manifest đang chạy — gồm cả điểm đang hướng tới (IN_PROGRESS) và điểm đã
   * tới (ARRIVED), kèm stopId/status để router chèn đơn đổi thứ tự tại chỗ.
   */
  private summarizeActiveManifest(manifest?: Manifest | null): {
    currentWeightKg: number;
    currentVolumeCbm: number;
    pendingStops: ManifestStopInputDto[];
  } {
    let currentWeightKg = 0;
    let currentVolumeCbm = 0;
    const pendingStops: ManifestStopInputDto[] = [];
    const sortedStops = [...(manifest?.stops || [])].sort(
      (left, right) => left.sequenceOrder - right.sequenceOrder,
    );
    for (const stop of sortedStops) {
      if (([StopStatus.SUCCESS, StopStatus.COMPLETED] as readonly string[]).includes(stop.status)) {
        if (stop.stopType === 'PICKUP') {
          currentWeightKg += stop.weightKg;
          currentVolumeCbm += stop.volumeCbm;
        } else if (stop.stopType === 'DELIVERY' || stop.stopType === 'RETURN') {
          // A FAILED delivery keeps its goods on board; they only leave the
          // vehicle when the RETURN stop back to the pickup completes.
          currentWeightKg -= stop.weightKg;
          currentVolumeCbm -= stop.volumeCbm;
        }
      } else if (([StopStatus.PENDING, StopStatus.IN_PROGRESS, StopStatus.ARRIVED] as readonly string[]).includes(stop.status)) {
        pendingStops.push({
          stopId: stop.id,
          status: stop.status,
          sequence: stop.sequenceOrder,
          orderId: stop.orderId,
          shipmentUnitIds: stop.shipmentUnitIds || undefined,
          orderCode: stop.orderCode || '',
          // AI Routing only knows PICKUP/DELIVERY; a RETURN stop unloads goods
          // at the original pickup, which is a delivery for routing purposes.
          type: stop.stopType === 'PICKUP' ? 'PICKUP' : 'DELIVERY',
          address: stop.address || '',
          lat: stop.lat || 0,
          lng: stop.lng || 0,
          weightKg: stop.weightKg,
          volumeCbm: stop.volumeCbm,
        });
      }
    }
    return { currentWeightKg, currentVolumeCbm, pendingStops };
  }

  /**
   * Dựng VehicleInputDto cho xe của một manifest đang chạy: tải đang chở, các
   * điểm dừng chưa xong, và điểm xuất phát = GPS hiện tại. Dùng chung logic
   * với gatherAvailableVehicles (summarizeActiveManifest).
   */
  private buildActiveVehicleInput(
    manifest: Manifest,
    vehicle: any,
    currentLocation: { lat: number; lng: number },
  ): VehicleInputDto {
    const boxLengthCm = Number(vehicle.boxLength);
    const boxWidthCm = Number(vehicle.boxWidth);
    const boxHeightCm = Number(vehicle.boxHeight);
    const maxWeightKg = Number(vehicle.maxWeight);
    const maxVolumeCbm = (boxLengthCm * boxWidthCm * boxHeightCm) / 1_000_000;

    const { currentWeightKg, currentVolumeCbm, pendingStops } =
      this.summarizeActiveManifest(manifest);

    return {
      vehicleId: manifest.vehicleId!,
      driverId: manifest.driverId!,
      plateNumber: vehicle.plateNumber,
      maxWeightKg,
      maxVolumeCbm,
      boxLengthM: boxLengthCm / 100,
      boxWidthM: boxWidthCm / 100,
      boxHeightM: boxHeightCm / 100,
      currentLocation: { lat: currentLocation.lat, lng: currentLocation.lng },
      currentWeightKg: Math.max(0, currentWeightKg),
      currentVolumeCbm: Math.max(0, currentVolumeCbm),
      pendingStops,
    };
  }

  /**
   * Dispatch Board kéo-thả vào một chuyến ĐANG CHẠY: chèn (đơn hoặc kiện) vào
   * manifest ASSIGNED/IN_PROGRESS dưới dạng add-on offer thủ công. Tính lại
   * tuyến qua đúng VRP như nhánh auto, rồi tái dùng nguyên luồng
   * accept/reject/expire/redispatch của ManifestAddonOffer. Chặn cứng nếu kiện
   * không vừa năng lực còn lại của xe.
   */
  async manualAppendToManifest(
    targetManifestId: string,
    orderId: string,
    shipmentUnitIds?: string[],
  ): Promise<ManifestAddonOffer> {
    const manifest = await this.manifestRepo.findOne({
      where: { id: targetManifestId },
      relations: { stops: true },
    });
    if (!manifest) {
      throw new NotFoundException(`Manifest ${targetManifestId} not found.`);
    }
    if (![...RUNNING_MANIFEST_STATUSES].includes(manifest.status)) {
      throw new ConflictException(
        `Chỉ chèn được vào chuyến đang chạy (ASSIGNED/IN_PROGRESS). Chuyến ${manifest.manifestCode} đang ở trạng thái ${manifest.status}.`,
      );
    }
    if (!manifest.driverId || !manifest.vehicleId) {
      throw new ConflictException(
        `Chuyến ${manifest.manifestCode} thiếu tài xế hoặc xe.`,
      );
    }
    if (manifest.serviceType === 'EXPRESS') {
      throw new ConflictException(
        `Chuyến ${manifest.manifestCode} là chuyến HỎA TỐC riêng, không nhận thêm đơn khác.`,
      );
    }

    const existingOffer = await this.addonOfferRepo.findOne({
      where: { manifestId: manifest.id, status: AddonOfferStatus.PENDING },
    });
    if (existingOffer) {
      throw new ConflictException(
        `Chuyến ${manifest.manifestCode} đang có một đề xuất bổ sung chờ tài xế phản hồi.`,
      );
    }

    const orderRes = await fetch(
      `${this.orderServiceUrl}/api/v1/orders/${orderId}`,
      {
        headers: this.internalHeaders(),
      },
    );
    if (!orderRes.ok) {
      throw new NotFoundException(
        `Order ${orderId} not found (order-service HTTP ${orderRes.status}).`,
      );
    }
    const orderPayload = await orderRes.json();
    const order = orderPayload?.data || orderPayload;
    if (!order?.contact?.senderAddress || !order?.contact?.receiverAddress) {
      throw new BadRequestException(
        'Order is missing pickup/delivery contact details.',
      );
    }
    if (!isValidCoordinate(order.contact.senderLat, order.contact.senderLng)) {
      throw new BadRequestException('INVALID_PICKUP_COORDINATES');
    }
    if (
      !isValidCoordinate(order.contact.receiverLat, order.contact.receiverLng)
    ) {
      throw new BadRequestException('INVALID_DELIVERY_COORDINATES');
    }
    if (order.serviceType === 'EXPRESS') {
      throw new ConflictException(
        `Đơn ${order.orderCode} là đơn HỎA TỐC, phải đi chuyến riêng — hãy gán vào một xe đang rảnh.`,
      );
    }

    const vehicleRes = await fetch(
      `${this.fleetServiceUrl}/api/v1/vehicles/${manifest.vehicleId}`,
      {
        headers: this.internalHeaders(),
      },
    );
    if (!vehicleRes.ok) {
      throw new NotFoundException(
        `Vehicle ${manifest.vehicleId} not found (fleet-service HTTP ${vehicleRes.status}).`,
      );
    }
    const vehicle = await vehicleRes.json();

    const newOrderInputs = this.buildUnitOrderInputs(order, shipmentUnitIds);
    const selectedUnitIds = newOrderInputs.map(input => input.shipmentUnitId).filter((id): id is string => !!id);
    if (await this.findActiveManifestForOrderUnits(order.id, selectedUnitIds.length ? selectedUnitIds : null))
      throw new ConflictException('ORDER_HAS_ACTIVE_MANIFEST');
    await this.assertAcceptancePrerequisites(manifest, true);
    const currentLocation = await this.fetchDriverCurrentLocation(manifest.driverId);
    if (!currentLocation) throw new ConflictException('NO_FRESH_LOCATION');
    const vehicleInput = this.buildActiveVehicleInput(
      manifest,
      vehicle,
      currentLocation,
    );

    // Điều phối viên chủ động chọn nên không áp trần thời gian phụ trội; dung
    // sai trễ của các đơn giao cũ vẫn được giữ.
    const insertion = await this.callAiRoutingInsert(
      newOrderInputs,
      vehicleInput,
      { maxAdditionalMin: null },
    );
    if (!insertion) {
      throw new ServiceUnavailableException(
        'Dịch vụ tính lộ trình (AI Routing) không phản hồi. Vui lòng thử lại.',
      );
    }
    if (!insertion.plan || !insertion.acceptedOrderIds?.length) {
      const reasons = (insertion.rejectedOrders || []).map(
        (item: any) => item.reason,
      );
      const detail = reasons.includes('CAPACITY')
        ? 'vượt tải trọng, thể tích hoặc kích thước thùng còn lại của chuyến'
        : 'làm trễ quá dung sai của các đơn đang giao trên chuyến';
      throw new BadRequestException(
        `Không xếp được kiện vào xe ${vehicle.plateNumber}: ${detail}.`,
      );
    }

    const offer = this.buildInsertionOffer(
      manifest,
      vehicleInput,
      insertion,
      newOrderInputs,
      this.manifestOfferTimeoutSeconds * 1_000,
    );

    await this.assertAcceptancePrerequisites(manifest, true);
    await this.assertAddonOrdersEligible(offer.newOrderIds, this.addonPickupStops(offer));

    let savedOffer: ManifestAddonOffer;
    try {
      savedOffer = await this.persistReservedAddonOffer(offer);
    } catch (error: any) {
      // Ràng buộc unique một add-on PENDING mỗi manifest — hai điều phối viên
      // chèn cùng lúc thì người sau nhận 409 thay vì tạo offer chồng.
      if (error?.code === '23505') {
        throw new ConflictException(
          `Chuyến ${manifest.manifestCode} vừa có một đề xuất bổ sung khác. Vui lòng thử lại.`,
        );
      }
      throw error;
    }

    this.dispatchGateway.emitManifestAddonOffered(
      manifest.driverId,
      savedOffer,
    );
    this.announceAddonOffer(savedOffer);
    this.logger.log(
      `Manual add-on: order ${order.orderCode} -> manifest ${manifest.manifestCode} (offer ${savedOffer.id}).`,
    );
    return savedOffer;
  }

  /** Các chuyến đang chào (OFFERED) chưa ai nhận — nguồn cho màn "Nhận đơn". */
  async getOpenManifests(): Promise<Manifest[]> {
    return this.manifestRepo.find({
      where: { status: ManifestStatus.OFFERED, offerExpiresAt: MoreThan(new Date()) },
      relations: { stops: true },
      order: { createdAt: 'DESC' },
    });
  }

  async assertManifestOwner(
    manifestId: string,
    driverId: string,
  ): Promise<void> {
    const manifest = await this.manifestRepo.findOne({
      where: { id: manifestId },
    });
    if (!manifest) throw new NotFoundException('Manifest not found');
    if (manifest.driverId !== driverId)
      throw new ForbiddenException('This manifest belongs to another driver.');
  }

  async assertStopOwner(stopId: string, driverId: string): Promise<void> {
    const stop = await this.stopRepo.findOne({ where: { id: stopId } });
    if (!stop) throw new NotFoundException('Manifest stop not found');
    await this.assertManifestOwner(stop.manifestId, driverId);
  }

  async updateStopStatus(
    stopId: string,
    status: string,
    details?:
      | { notes?: string; evidenceImageUrl?: string; failureReason?: string }
      | string,
    driverId?: string,
    operationKey?: string,
  ): Promise<ManifestStop> {
    const nextStatus = status.toUpperCase();
    const notes = typeof details === 'string' ? details : details?.notes;
    const evidenceImageUrl =
      typeof details === 'string' ? undefined : details?.evidenceImageUrl;
    const failureReason =
      typeof details === 'string' ? undefined : details?.failureReason;
    if (driverId) await this.assertDriverMayUpdateStop(stopId, nextStatus);
    if (nextStatus === StopStatus.ARRIVED) {
      if (!driverId)
        throw new ForbiddenException(
          'Only an authenticated driver can confirm arrival.',
        );
      const candidate = await this.stopRepo.findOne({ where: { id: stopId } });
      if (!candidate) throw new NotFoundException('Manifest stop not found.');
      this.assertStopStatusTransition(
        candidate.status.toUpperCase(),
        nextStatus,
        candidate.stopType,
      );

      try {
        await this.arrivalGeofenceService.verifyArrival(candidate, driverId);
      } catch (err: any) {
        if (err.getResponse?.()?.code === 'OUTSIDE_ARRIVAL_GEOFENCE') {
          const approvedException = await this.arrivalExceptionRepo.findOne({
            where: { stopId: candidate.id, status: 'APPROVED' },
          });
          if (!approvedException) {
            throw err;
          }
          await this.arrivalGeofenceService.verifyArrival(
            candidate,
            driverId,
            true,
          );
        } else {
          throw err;
        }
      }
    } else if (nextStatus === StopStatus.COMPLETED) {
      const candidate = await this.stopRepo.findOne({ where: { id: stopId } });
      if (candidate) {
        this.assertStopStatusTransition(
          candidate.status.toUpperCase(),
          nextStatus,
          candidate.stopType,
        );
        if (candidate.stopType === 'PICKUP') {
          if (driverId && candidate.manifestId) {
            const manifest = await this.manifestRepo.findOne({
              where: { id: candidate.manifestId },
            });
            if (manifest?.driverId !== driverId) {
              throw new ForbiddenException('You do not own this manifest.');
            }
          }
        }
      }
    } else {
      const candidate = await this.stopRepo.findOne({ where: { id: stopId } });
      if (candidate) {
        this.assertStopStatusTransition(
          candidate.status.toUpperCase(),
          nextStatus,
          candidate.stopType,
        );
      }
    }
    if (
      driverId &&
      (nextStatus === StopStatus.SUCCESS || nextStatus === StopStatus.COMPLETED)
    ) {
      const candidate = await this.stopRepo.findOne({ where: { id: stopId } });
      if (candidate?.stopType === 'PICKUP' && !this.isStopTerminal(candidate.status)) {
        await this.ensurePickupEscrow(candidate);
      }
    }
    const transition = await this.stopStatusEventOutbox.transition({
      stopId, status: nextStatus as StopStatus, notes, evidenceImageUrl, failureReason, operationKey,
    });
    if (!transition.changed) return transition.stop;
    const stop = transition.stop;

    if (
      stop.stopType === 'PICKUP' &&
      (nextStatus === StopStatus.COMPLETED || nextStatus === StopStatus.SUCCESS)
    ) {
      await this.clearHandoffAfterPickup(stop);
    }

    // Also update the manifest status if all stops are completed
    const manifest = await this.manifestRepo.findOne({
      where: { id: stop.manifestId },
      relations: { stops: true },
    });

    if (manifest && manifest.stops) {
      const allDone = manifest.stops.every((s) =>
        isTerminalStop(s.status),
      );
      if (allDone && manifest.status !== ManifestStatus.COMPLETED) {
        manifest.status = ManifestStatus.COMPLETED;
        await this.manifestRepo.save(manifest);
        await this.synchronizeFleetDriverStatus(
          manifest.driverId,
          'AVAILABLE',
          `completed ${manifest.manifestCode}`,
        ).catch((error: Error) =>
          this.logger.error(
            `Manifest ${manifest.manifestCode} completed but Fleet AVAILABLE sync failed: ${error.message}`,
          ),
        );

        // Publish manifest.completed event
        const channel = await this.ensureRabbitPublisherChannel();
        if (channel) {
          try {
            channel.publish(
              'vector.events',
              'manifest.completed',
              Buffer.from(
                JSON.stringify({
                  manifestId: manifest.id,
                  vehicleId: manifest.vehicleId,
                  driverId: manifest.driverId,
                }),
              ),
            );
          } catch (e: any) {
            this.logger.error(
              `Failed to publish manifest.completed event: ${e.message}`,
            );
          }
        }
      } else if (!allDone && manifest.status === ManifestStatus.ASSIGNED) {
        // If manifest was just ASSIGNED, update to IN_PROGRESS upon first stop activity
        manifest.status = ManifestStatus.IN_PROGRESS;
        await this.manifestRepo.save(manifest);
      } else if (!allDone) {
        // Advance the manifest version for every stop transition. A pending
        // add-on offer with an older route snapshot must not overwrite it.
        await this.manifestRepo.save(manifest);
      }

      if (
        !allDone &&
        stop.stopType === 'DELIVERY' &&
        (nextStatus === StopStatus.SUCCESS || nextStatus === StopStatus.COMPLETED)
      ) {
        // The driver stays BUSY on the same manifest here, so no
        // driver-status transition fires anywhere - without this, a newly
        // freed slot of capacity would sit unused until the next 20s tick.
        this.triggerFastRecoveryCheck(
          `stop ${stop.id} delivered, capacity freed on manifest ${manifest.manifestCode}`,
        );
      }
    }

    // task.status.changed is persisted with the stop in PostgreSQL.
    // The dedicated publisher sends it with broker confirms after commit.

    // The driver app proceeds directly from a completed pickup to the next
    // actionable stop. Start that stop only once every earlier stop is
    // terminal, preserving pickup-before-delivery precedence for batched
    // manifests while keeping the mobile flow free of an extra action.
    // A failed stop is just as finished as a completed one: without this the
    // route stalls on the failed delivery, and the RETURN stop appended for it
    // would never start.
    if (
      (nextStatus === StopStatus.SUCCESS ||
        nextStatus === StopStatus.COMPLETED ||
        nextStatus === StopStatus.FAILED) &&
      manifest?.stops
    ) {
      const nextPendingStop = this.findNextReadyStop(manifest.stops);
      if (nextPendingStop) {
        await this.updateStopStatus(
          nextPendingStop.id,
          StopStatus.IN_PROGRESS,
          `Previous stop ${stop.sequenceOrder} ${nextStatus === StopStatus.FAILED ? 'failed' : 'completed'}.`,
        );
      }
    }

    // Báo lại manifest mới cho tài xế mỗi khi một điểm dừng kết thúc. Trước đây
    // chỉ phát khi giao thất bại (chèn RETURN), nên điểm dừng được hoàn tất từ
    // nơi khác (thiết bị khác, driver-simulator) không tới được app: màn bằng
    // chứng cứ đứng chờ một thao tác đã vô tác dụng (OBS-11).
    const stopFinished =
      nextStatus === StopStatus.SUCCESS ||
      nextStatus === StopStatus.COMPLETED ||
      nextStatus === StopStatus.FAILED;
    if (manifest && (transition.returnStop || stopFinished)) {
      if (transition.returnStop) {
        this.logger.log(
          `Delivery stop ${stop.id} failed (${stop.failureReason ?? 'no reason'}); RETURN stop ${transition.returnStop.id} appended to manifest ${manifest.manifestCode}.`,
        );
      }
      const updatedManifest = await this.getManifestById(manifest.id);
      if (updatedManifest?.driverId) {
        this.dispatchGateway.emitManifestUpdated(updatedManifest.driverId, updatedManifest);
      }
    }

    return stop;
  }

  private findNextReadyStop(stops: ManifestStop[]): ManifestStop | undefined {
    const orderedStops = [...stops].sort(
      (left, right) => left.sequenceOrder - right.sequenceOrder,
    );
    const terminalStatuses = new Set<string>(TERMINAL_STOP_STATUSES);

    return orderedStops.find(
      (stop, index) =>
        stop.status === StopStatus.PENDING &&
        orderedStops
          .slice(0, index)
          .every((previousStop) => terminalStatuses.has(previousStop.status)),
    );
  }

  /**
   * Thao tác của tài xế chỉ hợp lệ trên chuyến đã nhận và còn đang chạy (chuyến
   * mới được chào, đã từ chối, đã huỷ hay đã kết thúc thì không), và điểm giao
   * chỉ được tới / giao / báo thất bại khi hàng của nó đã được lấy trên chính
   * chuyến này. Luồng nội bộ (không có driverId) không đi qua đây.
   */
  private async assertDriverMayUpdateStop(
    stopId: string,
    nextStatus: string,
  ): Promise<void> {
    const stop = await this.stopRepo.findOne({ where: { id: stopId } });
    if (!stop) throw new NotFoundException('Manifest stop not found.');
    // Gửi lại đúng trạng thái hiện tại (app retry) để outbox trả kết quả cũ.
    if (stop.status.toUpperCase() === nextStatus) return;
    const manifest = await this.manifestRepo.findOne({
      where: { id: stop.manifestId },
    });
    if (!manifest) throw new NotFoundException('Manifest not found.');
    if (![...RUNNING_MANIFEST_STATUSES].includes(manifest.status)) {
      throw new ConflictException(
        `Manifest is ${manifest.status}; stops can only be updated on an accepted, active manifest.`,
      );
    }
    if (
      stop.stopType !== 'DELIVERY' ||
      !([StopStatus.ARRIVED, StopStatus.COMPLETED, StopStatus.SUCCESS, StopStatus.FAILED] as readonly string[]).includes(nextStatus)
    ) {
      return;
    }
    const units = new Set(stop.shipmentUnitIds ?? []);
    const pickups = await this.stopRepo.find({
      where: {
        manifestId: stop.manifestId,
        orderId: stop.orderId,
        stopType: 'PICKUP',
      },
    });
    const pickupPending = pickups.some(
      (pickup) =>
        (!units.size ||
          !pickup.shipmentUnitIds?.length ||
          pickup.shipmentUnitIds.some((unitId) => units.has(unitId))) &&
        !([StopStatus.COMPLETED, StopStatus.SUCCESS] as readonly string[]).includes(pickup.status.toUpperCase()),
    );
    if (pickupPending) {
      throw new ConflictException(
        'Phải lấy hàng xong trước khi tới điểm giao hoặc báo giao hàng.',
      );
    }
  }

  private assertStopStatusTransition(
    previousStatus: string,
    nextStatus: string,
    stopType?: string,
  ): void {
    // Hoàn tất (POD) chỉ từ ARRIVED: bỏ qua ARRIVED là bỏ qua luôn geofence.
    const allowedTransitions: Record<string, string[]> = {
      PENDING: [StopStatus.IN_PROGRESS, StopStatus.FAILED, StopStatus.CANCELED],
      IN_PROGRESS: [StopStatus.ARRIVED, StopStatus.FAILED, StopStatus.CANCELED],
      ARRIVED: [StopStatus.SUCCESS, StopStatus.COMPLETED, StopStatus.FAILED, StopStatus.CANCELED],
    };
    const terminalStatuses: readonly string[] = TERMINAL_STOP_STATUSES;

    if (previousStatus === nextStatus) {
      return;
    }
    if (terminalStatuses.includes(previousStatus)) {
      throw new ConflictException(
        `Stop in ${previousStatus} status cannot be changed.`,
      );
    }
    if (
      (nextStatus === StopStatus.COMPLETED || nextStatus === StopStatus.SUCCESS) &&
      previousStatus !== StopStatus.ARRIVED
    ) {
      throw new ConflictException(
        `A ${stopType ?? 'manifest'} stop must be ARRIVED before it can be COMPLETED.`,
      );
    }
    if (!allowedTransitions[previousStatus]?.includes(nextStatus)) {
      throw new ConflictException(
        `Invalid stop status transition: ${previousStatus} -> ${nextStatus}.`,
      );
    }
  }

  async createArrivalExceptionRequest(
    stopId: string,
    driverId: string,
    reasonCode: string,
    reasonNote?: string,
  ): Promise<ArrivalExceptionRequest> {
    const stop = await this.stopRepo.findOne({ where: { id: stopId } });
    if (!stop) throw new NotFoundException('Stop not found.');
    if (stop.status !== StopStatus.IN_PROGRESS && stop.status !== StopStatus.ARRIVED) {
      throw new ConflictException(
        'Stop must be IN_PROGRESS or ARRIVED to request an exception.',
      );
    }
    const manifest = await this.manifestRepo.findOne({
      where: { id: stop.manifestId },
    });
    if (!manifest || manifest.driverId !== driverId) {
      throw new ForbiddenException('You do not own this manifest.');
    }

    const { latitude, longitude, distanceMeters, allowedRadiusMeters } =
      await this.arrivalGeofenceService.getCurrentDistanceInfo(stop, driverId);

    if (distanceMeters <= allowedRadiusMeters) {
      throw new ConflictException(
        'You are already within the normal geofence radius. No exception needed.',
      );
    }
    if (distanceMeters > this.arrivalGeofenceService.exceptionMaxDistance) {
      throw new ConflictException(
        `You are too far away even for an exception (Max: ${this.arrivalGeofenceService.exceptionMaxDistance}m).`,
      );
    }

    const existingPending = await this.arrivalExceptionRepo.findOne({
      where: { stopId, driverId, status: 'PENDING' }, // status-literal-ok: miền yêu cầu ngoại lệ vị trí
    });
    if (existingPending) {
      if (
        existingPending.reasonCode === reasonCode &&
        existingPending.reasonNote === reasonNote
      ) {
        return existingPending; // Idempotent replay
      }
      throw new ConflictException(
        'An exception request is already pending for this stop.',
      );
    }

    const request = this.arrivalExceptionRepo.create({
      manifestId: stop.manifestId,
      stopId: stop.id,
      driverId,
      reasonCode,
      reasonNote,
      requestLatitude: latitude,
      requestLongitude: longitude,
      requestDistanceMeters: distanceMeters,
      requestedAt: new Date(),
      status: 'PENDING', // status-literal-ok: miền yêu cầu ngoại lệ vị trí
    });
    return this.arrivalExceptionRepo.save(request);
  }

  async decideArrivalException(
    requestId: string,
    decision: 'APPROVED' | 'REJECTED',
    decidedBy: string,
    decisionNote?: string,
  ): Promise<ArrivalExceptionRequest> {
    const request = await this.arrivalExceptionRepo.findOne({
      where: { id: requestId },
    });
    if (!request) throw new NotFoundException('Exception request not found.');
    if (request.status !== 'PENDING') { // status-literal-ok: miền yêu cầu ngoại lệ vị trí
      if (request.status === decision) {
        return request; // Idempotent
      }
      throw new ConflictException(`Request is already ${request.status}.`);
    }

    request.status = decision;
    request.decisionBy = decidedBy;
    request.decisionAt = new Date();
    request.decisionNote = decisionNote ?? null;
    return this.arrivalExceptionRepo.save(request);
  }

  async listArrivalExceptions(
    status?: 'PENDING' | 'APPROVED' | 'REJECTED', // status-literal-ok: miền yêu cầu ngoại lệ vị trí
  ): Promise<ArrivalExceptionRequest[]> {
    const where: any = {};
    if (status) {
      where.status = status;
    }
    return this.arrivalExceptionRepo.find({
      where,
      order: { createdAt: 'DESC' },
    });
  }

  async getActiveArrivalException(
    stopId: string,
    driverId: string,
  ): Promise<ArrivalExceptionRequest | null> {
    const request = await this.arrivalExceptionRepo.findOne({
      where: {
        stopId,
        driverId,
      },
      order: { createdAt: 'DESC' },
    });
    return request;
  }
}
