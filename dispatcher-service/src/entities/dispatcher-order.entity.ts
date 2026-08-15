import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('dispatcher_orders')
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

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
