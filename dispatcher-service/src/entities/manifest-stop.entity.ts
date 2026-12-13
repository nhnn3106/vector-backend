import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn } from 'typeorm';
import { Manifest } from './manifest.entity';
import { StopStatus } from './statuses';

@Entity('manifest_stops')
export class ManifestStop {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'manifest_id', type: 'uuid' })
  manifestId: string;

  @ManyToOne(() => Manifest, (manifest) => manifest.stops, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'manifest_id' })
  manifest: Manifest;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  /** Physical unit IDs handled at this route stop. Empty means a legacy order-level stop. */
  @Column({ name: 'shipment_unit_ids', type: 'jsonb', nullable: true })
  shipmentUnitIds: string[] | null;

  @Column({ name: 'order_code', type: 'varchar', nullable: true })
  orderCode: string | null;

  @Column({ name: 'sequence_order', type: 'int' })
  sequenceOrder: number;

  @Column({ name: 'stop_type', type: 'varchar', default: 'PICKUP' }) // PICKUP, DELIVERY
  stopType: string;

  @Column({ type: 'text', nullable: true })
  address: string | null;

  @Column({ type: 'float', nullable: true })
  lat: number | null;

  @Column({ type: 'float', nullable: true })
  lng: number | null;

  @Column({ name: 'weight_kg', type: 'float', default: 0 })
  weightKg: number;

  @Column({ name: 'volume_cbm', type: 'float', default: 0 })
  volumeCbm: number;

  /** Phí ship của đơn — đơn COD thì tài xế thu tiền mặt trực tiếp từ khách cùng lúc với declaredValue. */
  @Column({
    name: 'shipping_fee',
    type: 'numeric',
    precision: 15,
    scale: 2,
    nullable: true,
  })
  shippingFee: number | null;

  /** "COD" hay "PREPAID" — cách doanh nghiệp trả phí ship của đơn này. */
  @Column({ name: 'payment_method', type: 'varchar', nullable: true })
  paymentMethod: string | null;

  /** Tổng giá trị khai báo của kiện hàng — cơ sở ký quỹ, và với đơn COD cũng chính là số tiền cần thu hộ từ người nhận. */
  @Column({
    name: 'declared_value',
    type: 'numeric',
    precision: 15,
    scale: 2,
    nullable: true,
  })
  declaredValue: number | null;

  /**
   * Tiền hàng tài xế thu ở điểm giao = Σ tiền hàng các kiện chưa "Đã thanh
   * toán" (áp cho cả COD lẫn PREPAID; không gồm phí ship). Null = stop cũ hoặc
   * thiếu dữ liệu: app tính như trước (COD ? declaredValue : 0).
   */
  @Column({
    name: 'cod_amount',
    type: 'numeric',
    precision: 15,
    scale: 2,
    nullable: true,
  })
  codAmount: number | null;

  /** Id người dùng IAM của doanh nghiệp đặt đơn. */
  @Column({ name: 'business_user_id', type: 'varchar', nullable: true })
  businessUserId: string | null;

  /** Tên người liên hệ thật tại điểm dừng (order_contacts.sender_name/receiver_name) — không phải alias sổ địa chỉ. */
  @Column({ name: 'customer_name', type: 'varchar', nullable: true })
  customerName: string | null;

  /** SĐT người liên hệ thật tại điểm dừng (order_contacts.sender_phone/receiver_phone). */
  @Column({ name: 'customer_phone', type: 'varchar', nullable: true })
  customerPhone: string | null;

  /**
   * Tên kiện hàng (mỗi phần tử ứng với một kiện trong shipmentUnitIds) để tài
   * xế biết lấy/giao kiện nào ở điểm này. Tự điền lúc insert, xem
   * ManifestStopPackageNamesSubscriber.
   */
  @Column({ name: 'package_names', type: 'jsonb', nullable: true })
  packageNames: string[] | null;

  /** Mã kiện (vd ORD-12-P001) của các kiện ở điểm này, cùng thứ tự shipmentUnitIds. */
  @Column({ name: 'package_codes', type: 'jsonb', nullable: true })
  packageCodes: string[] | null;

  // PENDING -> IN_PROGRESS -> ARRIVED -> SUCCESS is the operational lifecycle.
  // COMPLETED remains readable for records created by older mobile clients.
  @Column({ type: 'varchar', default: 'PENDING' }) // PENDING, IN_PROGRESS, ARRIVED, SUCCESS, FAILED, CANCELED
  status: StopStatus;

  @Column({ name: 'evidence_image_url', type: 'text', nullable: true })
  evidenceImageUrl: string | null;

  @Column({ name: 'completion_notes', type: 'text', nullable: true })
  completionNotes: string | null;

  /** Lý do giao không thành công (DELIVERY_FAILURE_REASONS) khi status = FAILED. */
  @Column({ name: 'failure_reason', type: 'varchar', length: 40, nullable: true })
  failureReason: string | null;

  /**
   * Kiện tài xế KHÔNG tick khi hoàn tất điểm dừng: PICKUP = shop không giao
   * (kiện huỷ, bị gỡ khỏi điểm giao), DELIVERY = thiếu khi giao (mở hồ sơ).
   */
  /** Tiền hàng từng kiện, cùng thứ tự shipmentUnitIds (xem packageCodValuesFor). */
  @Column({ name: 'package_cod_values', type: 'jsonb', nullable: true })
  packageCodValues: number[] | null;

  @Column({ name: 'missing_unit_ids', type: 'jsonb', nullable: true })
  missingUnitIds: string[] | null;

  @Column({ name: 'missing_reason', type: 'varchar', length: 30, nullable: true })
  missingReason: string | null;

  @Column({ name: 'actual_arrival_at', type: 'timestamptz', nullable: true })
  actualArrivalAt: Date | null;

  /**
   * ETA đã hứa, chốt lúc tài xế nhận chuyến (hoặc lúc nhận offer chèn thêm với
   * stop mới). Không đổi về sau — là mốc xét giao đúng hạn khi xếp hạng tài xế.
   */
  @Column({ name: 'planned_eta_at', type: 'timestamptz', nullable: true })
  plannedEtaAt: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
