import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn } from 'typeorm';
import { Manifest } from './manifest.entity';

@Entity('manifest_stops')
export class ManifestStop {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'manifest_id', type: 'uuid' })
  manifestId: string;

  @ManyToOne(() => Manifest, (manifest) => manifest.stops, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'manifest_id' })
  manifest: Manifest;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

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

  @Column({ type: 'varchar', default: 'PENDING' }) // PENDING, IN_PROGRESS, COMPLETED, FAILED
  status: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
