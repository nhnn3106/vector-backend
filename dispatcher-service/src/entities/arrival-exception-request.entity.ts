import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('arrival_exception_requests')
export class ArrivalExceptionRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'manifest_id', type: 'uuid' })
  manifestId: string;

  @Column({ name: 'stop_id', type: 'uuid' })
  stopId: string;

  @Column({ name: 'driver_id', type: 'uuid' })
  driverId: string;

  @Column({ name: 'reason_code', type: 'varchar' })
  reasonCode: string;

  @Column({ name: 'reason_note', type: 'text', nullable: true })
  reasonNote: string | null;

  @Column({ name: 'request_latitude', type: 'double precision' })
  requestLatitude: number;

  @Column({ name: 'request_longitude', type: 'double precision' })
  requestLongitude: number;

  @Column({ name: 'request_distance_meters', type: 'double precision' })
  requestDistanceMeters: number;

  @Column({ name: 'requested_at', type: 'timestamp with time zone' })
  requestedAt: Date;

  @Column({ name: 'status', type: 'varchar', default: 'PENDING' })
  status: 'PENDING' | 'APPROVED' | 'REJECTED';

  @Column({ name: 'decision_by', type: 'varchar', nullable: true })
  decisionBy: string | null;

  @Column({
    name: 'decision_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  decisionAt: Date | null;

  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp with time zone' })
  updatedAt: Date;
}
