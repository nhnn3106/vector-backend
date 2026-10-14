import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export type EscrowHold = {
  orderId: string;
  orderCode?: string | null;
  amount: number;
  holdKey: string;
};
export type EscrowReceipt = {
  operationId: string;
  reservations: {
    holdKey: string;
    reservationId: number;
    ownerOperationId: string | null;
  }[];
};

@Entity('escrow_acceptance_operations')
@Index('uq_escrow_active_manifest', ['manifestId'], {
  unique: true,
  where: "\"state\" IN ('HOLDING', 'COMPENSATING')",
})
@Index('uq_escrow_completed_offer', ['kind', 'offerId'], {
  unique: true,
  where: '"state" = \'COMPLETED\'',
})
@Index('idx_escrow_recovery', ['state', 'leaseUntil'])
export class EscrowAcceptanceOperation {
  @PrimaryColumn('uuid') id: string;
  @Column({ name: 'manifest_id', type: 'uuid' }) manifestId: string;
  @Column({ name: 'offer_id', type: 'uuid' }) offerId: string;
  @Column({ type: 'varchar' }) kind: 'INITIAL' | 'ADDON';
  @Column({ name: 'driver_id', type: 'uuid' }) driverId: string;
  @Column({ type: 'varchar' }) state:
    'HOLDING' | 'COMPENSATING' | 'COMPLETED' | 'CANCELLED';
  @Column({ type: 'jsonb' }) holds: EscrowHold[];
  @Column({ type: 'jsonb', nullable: true }) receipt: EscrowReceipt | null;
  @Column({ name: 'lease_until', type: 'timestamptz' }) leaseUntil: Date;
  @Column({ name: 'last_error', type: 'text', nullable: true }) lastError:
    string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
