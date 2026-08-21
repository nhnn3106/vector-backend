import { Entity, Column, PrimaryColumn } from 'typeorm';

@Entity('merchants')
export class Merchant {
  @PrimaryColumn('uuid')
  id: string; // Tham chiếu Enterprises.id (IAM)

  @Column({ name: 'merchant_name', type: 'varchar' })
  merchantName: string;

  @Column({ name: 'phone_number', type: 'varchar' })
  phoneNumber: string;

  @Column({ type: 'text', nullable: true })
  address: string | null;

  @Column({ type: 'float', nullable: true })
  lat: number | null;

  @Column({ type: 'float', nullable: true })
  lng: number | null;

  @Column({ type: 'varchar', default: 'ACTIVE' }) // ACTIVE, INACTIVE, SUSPENDED
  status: string;
}
