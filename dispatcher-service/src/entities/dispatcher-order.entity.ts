import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';
import { OrderDispatchStatus } from './statuses';

@Entity('dispatcher_orders')
@Index('idx_dispatcher_orders_created_at', ['createdAt'])
export class DispatcherOrder {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'order_id', type: 'uuid', unique: true })
  orderId: string;

  @Column({ name: 'merchant_id', type: 'uuid' })
  merchantId: string;

  @Column({ name: 'is_3pl', type: 'boolean', default: false })
  is3pl: boolean;

  @Column({ name: 'carrier_name', type: 'varchar', nullable: true })
  carrierName: string | null;

  @Column({ name: 'tracking_code_3pl', type: 'varchar', nullable: true })
  trackingCode3pl: string | null;

  @Column({ name: 'external_pickup_hub_id', type: 'uuid', nullable: true })
  externalPickupHubId: string | null;

  @Column({ name: 'external_delivery_hub_id', type: 'uuid', nullable: true })
  externalDeliveryHubId: string | null;

  /**
   * PENDING until dispatch starts; WAITING_FOR_DRIVER while retryable; CANCELED is terminal.
   * AWAITING_HANDOFF: tài xế gặp tai nạn / hỏng xe khi đang cầm hàng mà không có
   * toạ độ nào (kể cả vị trí cuối) — kiện đã lấy KHÔNG được tự điều lại (điều về
   * điểm lấy gốc là sai, hàng đâu còn ở đó) cho tới khi điều phối viên nhập điểm
   * bàn giao (DispatchService.setHandoffLocation).
   */
  @Column({ name: 'dispatch_status', type: 'varchar', default: 'PENDING' })
  dispatchStatus: OrderDispatchStatus;

  @Column({ name: 'waiting_reason', type: 'varchar', nullable: true })
  waitingReason:
    | 'DEPENDENCY_UNAVAILABLE'
    | 'NO_AVAILABLE_DRIVER'
    | 'NO_FRESH_LOCATION'
    | 'NO_CAPACITY'
    | 'NO_HANDOFF_LOCATION'
    | null;

  @Column({ name: 'dispatch_attempt_count', type: 'int', default: 0 })
  dispatchAttemptCount: number;

  @Column({
    name: 'last_dispatch_attempt_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  lastDispatchAttemptAt: Date | null;

  /** Pickup point captured from order.created; feeds the driver demand heatmap. */
  @Column({ name: 'pickup_lat', type: 'double precision', nullable: true })
  pickupLat: number | null;

  @Column({ name: 'pickup_lng', type: 'double precision', nullable: true })
  pickupLng: number | null;

  /**
   * Set by abortManifestForAccident when this order's unit(s) had already been
   * picked up by the crashed driver: the crash-site pickup point and the
   * crashed driver's own contact, so a LATER retry (the 20s recovery cron
   * picking a DELAYED order back up, not just the original one-shot redispatch
   * attempt) still sends the replacement driver to collect the goods from
   * where they actually are — not back to the original merchant, who no
   * longer has them. gatherCandidateOrders consults these for any shipment
   * unit whose order-service status is not CREATED (i.e. already touched).
   */
  @Column({ name: 'handoff_lat', type: 'double precision', nullable: true })
  handoffLat: number | null;

  @Column({ name: 'handoff_lng', type: 'double precision', nullable: true })
  handoffLng: number | null;

  @Column({ name: 'handoff_contact_name', type: 'varchar', nullable: true })
  handoffContactName: string | null;

  @Column({ name: 'handoff_contact_phone', type: 'varchar', nullable: true })
  handoffContactPhone: string | null;

  /**
   * shipmentUnitId -> tên kiện hàng doanh nghiệp đặt (OrderItem.itemName),
   * chụp từ order.created. ManifestStopPackageNamesSubscriber dùng để gắn
   * packageNames cho mọi stop, bất kể stop được tạo từ đường nào.
   */
  @Column({ name: 'unit_item_names', type: 'jsonb', nullable: true })
  unitItemNames: Record<string, string> | null;

  /**
   * shipmentUnitId -> mã kiện (vd ORD-12-P001), chụp từ order.created. Cùng
   * subscriber trên gắn packageCodes cho stop, để đóng dấu lên ảnh bằng chứng.
   */
  @Column({ name: 'unit_codes', type: 'jsonb', nullable: true })
  unitCodes: Record<string, string> | null;

  /**
   * shipmentUnitId -> tiền hàng tài xế thu của kiện (0 nếu doanh nghiệp đánh
   * dấu "Đã thanh toán"), từ order.created và order.goods-paid.changed.
   * ManifestStopCodAmountSubscriber tính cod_amount cho stop giao từ đây.
   */
  @Column({ name: 'unit_cod_values', type: 'jsonb', nullable: true })
  unitCodValues: Record<string, number> | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
