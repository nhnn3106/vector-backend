import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, OneToMany, VersionColumn } from 'typeorm';
import { ManifestStop } from './manifest-stop.entity';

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

  @Column({ type: 'varchar', default: 'ASSIGNED' }) // DRAFT, ASSIGNED, IN_PROGRESS, COMPLETED, CANCELED
  status: string;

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
