import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';

@Entity('external_hubs')
export class ExternalHub {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'partner_name', type: 'varchar' })
  partnerName: string;

  @Column({ name: 'hub_name', type: 'varchar' })
  hubName: string;

  @Column({ type: 'text' })
  address: string;

  @Column({ type: 'float' })
  lat: number;

  @Column({ type: 'float' })
  lng: number;

  @Column({ name: 'contact_phone', type: 'varchar' })
  contactPhone: string;

  @Column({ type: 'varchar', default: 'ACTIVE' }) // ACTIVE, INACTIVE
  status: string;
}
