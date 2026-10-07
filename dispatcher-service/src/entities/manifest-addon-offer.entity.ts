import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { OrderInputDto } from '../dispatch/dto/dispatch.dto';

export type ManifestAddonOfferStatus =
  'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'SUPERSEDED';

export interface AddonOfferStopSnapshot {
  /** Existing ManifestStop id; absent for stops of the newly added orders. */
  stopId?: string;
  status?: string;
  /** Minutes from now, and how much later than before (existing delivery stops). */
  etaMin?: number;
  delayMin?: number;
  isNew?: boolean;
  orderId: string;
  shipmentUnitIds?: string[];
  orderCode?: string;
  sequence: number;
  /** RETURN chỉ có ở stop mới của chặng hoàn hàng (OrderInputDto.returnLeg). */
  type: 'PICKUP' | 'DELIVERY' | 'RETURN';
  address?: string;
  lat: number;
  lng: number;
  weightKg?: number;
  volumeCbm?: number;
  shippingFee?: number;
  paymentMethod?: string;
  declaredValue?: number;
  businessUserId?: string;
  customerName?: string;
  customerPhone?: string;
}

export interface AddonOfferMetrics {
  totalOrders: number;
  totalWeightKg: number;
  totalVolumeCbm: number;
  totalDistanceKm: number;
  estimatedMinutes: number;
  weightUtilizationPercent?: number;
  volumeUtilizationPercent?: number;
  additionalDistanceKm: number;
  additionalMinutes: number;
  /** Set when the offer re-sequences existing stops (insertion router). */
  reordered?: boolean;
  firstStopChanged?: boolean;
  previousTargetStopId?: string | null;
  newTargetStopId?: string | null;
  maxOldDeliveryDelayMin?: number;
}

/**
 * A proposed change to an active manifest. The active route remains untouched
 * until the driver accepts this offer.
 */
@Entity('manifest_addon_offers')
@Index(['manifestId', 'status'])
@Index(['driverId', 'status', 'expiresAt'])
@Index('UQ_manifest_addon_offer_pending_manifest', ['manifestId'], {
  unique: true,
  where: `"status" = 'PENDING'`,
})
export class ManifestAddonOffer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'manifest_id', type: 'uuid' })
  manifestId: string;

  @Column({ name: 'driver_id', type: 'uuid' })
  driverId: string;

  @Column({ name: 'vehicle_id', type: 'uuid' })
  vehicleId: string;

  @Column({ name: 'base_manifest_version', type: 'int' })
  baseManifestVersion: number;

  @Column({ name: 'new_order_ids', type: 'jsonb' })
  newOrderIds: string[];

  @Column({ name: 'new_order_snapshots', type: 'jsonb' })
  newOrderSnapshots: OrderInputDto[];

  @Column({ name: 'proposed_stops', type: 'jsonb' })
  proposedStops: AddonOfferStopSnapshot[];

  @Column({ name: 'proposed_metrics', type: 'jsonb' })
  proposedMetrics: AddonOfferMetrics;

  @Column({ type: 'varchar', default: 'PENDING' })
  status: ManifestAddonOfferStatus;

  @Column({ name: 'expires_at', type: 'timestamp with time zone' })
  expiresAt: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
