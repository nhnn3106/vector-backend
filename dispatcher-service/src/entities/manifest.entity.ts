import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  VersionColumn,
  Index,
} from 'typeorm';
import { ManifestStop } from './manifest-stop.entity';
import type { TemperatureRequirement } from '../dispatch/cargo-requirements';

@Index('uq_active_manifest_driver', ['driverId'], {
  unique: true,
  where:
    "\"driver_id\" IS NOT NULL AND \"status\" IN ('OFFERED', 'ASSIGNED', 'IN_PROGRESS')",
})
@Index('uq_active_manifest_vehicle', ['vehicleId'], {
  unique: true,
  where:
    "\"vehicle_id\" IS NOT NULL AND \"status\" IN ('OFFERED', 'ASSIGNED', 'IN_PROGRESS')",
})
@Index('idx_manifest_terminal_status_driver', ['status', 'driverId'])
@Entity('manifests')
export class Manifest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'manifest_code', type: 'varchar', unique: true })
  manifestCode: string;

  @Column({ name: 'driver_id', type: 'uuid', nullable: true })
  driverId: string | null;

  @Column({ name: 'vehicle_id', type: 'uuid', nullable: true })
  vehicleId: string | null;

  @Column({ name: 'zone_id', type: 'varchar', nullable: true })
  zoneId: string | null;

  @Column({ type: 'varchar', default: 'ASSIGNED' }) // OFFERED, ASSIGNED, IN_PROGRESS, COMPLETED, REJECTED, CANCELED
  status: string;

  /**
   * EXPRESS là chuyến riêng: chỉ chở một đơn hỏa tốc, không bao giờ nhận thêm
   * đơn khác (không add-on tự động, không chèn tay). Lưu trên manifest vì luồng
   * dispatch lại sau tai nạn dựng đơn từ stop snapshot, không hỏi order-service.
   */
  @Column({ name: 'service_type', type: 'varchar', default: 'STANDARD' })
  serviceType: 'STANDARD' | 'EXPRESS';

  // Xe lạnh chỉ có một vùng nhiệt: mọi kiện trên một chuyến cùng một mức.
  // Ghép đơn (add-on) chỉ nhận kiện cùng mức. Xem PLAN_XeChuyenDung_HangDacThu.md.
  @Column({ name: 'temperature_mode', type: 'varchar', default: 'AMBIENT' })
  temperatureMode: TemperatureRequirement;

  /** Deadline for a driver to accept an initial manifest offer. */
  @Column({
    name: 'offer_expires_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  offerExpiresAt: Date | null;

  /** One-based number of this offer in its automatic re-dispatch chain. */
  @Column({ name: 'offer_attempt', type: 'int', default: 1 })
  offerAttempt: number;

  /** Fleet vehicles excluded after a reject or a timeout in this retry chain. */
  @Column({
    name: 'excluded_vehicle_ids',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  excludedVehicleIds: string[];

  /** Fleet drivers excluded after a reject or a timeout in this retry chain. */
  @Column({
    name: 'excluded_driver_ids',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  excludedDriverIds: string[];

  /** Why the offer was closed; RETRY_EXHAUSTED keeps the order out of periodic auto-recovery. */
  @Column({ name: 'offer_resolution', type: 'varchar', nullable: true })
  offerResolution:
    'DRIVER_REJECTED' | 'OFFER_TIMEOUT' | 'RETRY_EXHAUSTED' | null;

  @Column({ name: 'total_weight', type: 'float', default: 0 })
  totalWeight: number;

  @Column({ name: 'total_volume', type: 'float', default: 0 })
  totalVolume: number;

  @Column({ name: 'total_orders', type: 'int', default: 0 })
  totalOrders: number;

  @Column({ name: 'total_distance_km', type: 'float', default: 0 })
  totalDistanceKm: number;

  @Column({ name: 'estimated_duration_minutes', type: 'float', default: 0 })
  estimatedDurationMinutes: number;

  @Column({ name: 'weight_utilization_percent', type: 'float', default: 0 })
  weightUtilizationPercent: number;

  @Column({ name: 'volume_utilization_percent', type: 'float', default: 0 })
  volumeUtilizationPercent: number;

  @OneToMany(() => ManifestStop, (stop) => stop.manifest, { cascade: true })
  stops: ManifestStop[];

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @VersionColumn({ name: 'version', default: 1 })
  version: number;
}
