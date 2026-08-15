import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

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

  @Column({ type: 'varchar', default: 'DRAFT' }) // DRAFT, ASSIGNED, PICKING_UP, DELIVERING, COMPLETED, CANCELED
  status: string;

  @Column({ name: 'total_weight', type: 'float', default: 0 })
  totalWeight: number;

  @Column({ name: 'total_volume', type: 'float', default: 0 })
  totalVolume: number;

  @Column({ name: 'total_orders', type: 'int', default: 0 })
  totalOrders: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
