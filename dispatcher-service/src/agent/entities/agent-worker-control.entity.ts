import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { AgentRun } from './agent-run.entity';

export const AGENT_WORKER_SLOT = 'model-worker-v1' as const;

/** Current control state; never a history-retention cleanup target. */
@Entity('agent_worker_control')
@Index('uq_agent_worker_control_active_run', ['activeRunId'], {
  unique: true,
  where: '"active_run_id" IS NOT NULL',
})
@Check('ck_agent_worker_control_singleton', `"slot_id" = 'model-worker-v1'`)
@Check('ck_agent_worker_control_fence', '"fence_version" >= 0')
@Check(
  'ck_agent_worker_control_ownership',
  `("lease_owner" IS NULL AND "active_run_id" IS NULL AND "lease_expires_at" IS NULL AND "heartbeat_at" IS NULL)
 OR ("lease_owner" IS NOT NULL AND "active_run_id" IS NOT NULL AND "lease_expires_at" IS NOT NULL AND "heartbeat_at" IS NOT NULL AND "fence_version" > 0)`,
)
@Check('ck_agent_worker_control_clock', '"updated_at" >= "created_at"')
@Check(
  'ck_agent_worker_control_lease_clock',
  `"lease_owner" IS NULL OR (("heartbeat_at" >= "created_at" AND "heartbeat_at" <= "updated_at"
 AND "lease_expires_at" > "heartbeat_at" AND "lease_expires_at" <= "heartbeat_at" + interval '120 seconds') IS TRUE)`,
)
@Check('ck_agent_worker_control_rate', '"attempts_per_minute" BETWEEN 1 AND 10')
@Check(
  'ck_agent_worker_control_admission_clock',
  `("last_model_admitted_at" IS NULL AND "next_model_admission_at" IS NULL)
 OR ("last_model_admitted_at" IS NOT NULL AND "next_model_admission_at" IS NOT NULL
 AND (("last_model_admitted_at" >= "created_at" AND "last_model_admitted_at" <= "updated_at"
 AND "next_model_admission_at" >= "last_model_admitted_at" + interval '1 millisecond' * ceil(60000.0 / "attempts_per_minute")) IS TRUE))`,
)
export class AgentWorkerControl {
  @PrimaryColumn({
    name: 'slot_id',
    type: 'varchar',
    length: 32,
    primaryKeyConstraintName: 'pk_agent_worker_control',
    update: false,
  })
  slotId!: typeof AGENT_WORKER_SLOT;

  @Column({ name: 'fence_version', type: 'bigint' })
  fenceVersion!: string;

  @Column({ name: 'lease_owner', type: 'uuid', nullable: true })
  leaseOwner!: string | null;

  @Column({ name: 'active_run_id', type: 'uuid', nullable: true })
  activeRunId!: string | null;

  @ManyToOne(() => AgentRun, {
    nullable: true,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn({
    name: 'active_run_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_agent_worker_control_active_run',
  })
  activeRun?: AgentRun | null;

  @Column({
    name: 'lease_expires_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  leaseExpiresAt!: Date | null;

  @Column({
    name: 'heartbeat_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  heartbeatAt!: Date | null;

  @Column({
    name: 'created_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', precision: 3 })
  updatedAt!: Date;

  @Column({ name: 'attempts_per_minute', type: 'smallint' })
  attemptsPerMinute!: number;

  @Column({
    name: 'last_model_admitted_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  lastModelAdmittedAt!: Date | null;

  @Column({
    name: 'next_model_admission_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  nextModelAdmissionAt!: Date | null;
}
