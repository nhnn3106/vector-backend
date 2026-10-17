import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { AgentRun } from './agent-run.entity';

export const AGENT_RETENTION_HOLDER_TYPES = [
  'WORKFLOW',
  'ADMISSION_RECEIPT',
  'RECOVERY',
] as const;
export type AgentRetentionHolderType =
  (typeof AGENT_RETENTION_HOLDER_TYPES)[number];

/** One lifecycle per server-issued holder identity. Review deadlines never release holds. */
@Entity('agent_retention_holds')
@Unique('uq_agent_retention_holds_owner', ['runId', 'holderType', 'holderId'])
@Index('idx_agent_retention_holds_active_run', ['runId'], {
  where: '"state" = \'ACTIVE\'',
})
@Index('idx_agent_retention_holds_review', ['reviewDeadline'], {
  where: '"state" = \'ACTIVE\' AND "review_deadline" IS NOT NULL',
})
@Index('idx_agent_retention_holds_history', ['historyExpiresAt'], {
  where: '"state" = \'RELEASED\'',
})
@Check('ck_agent_retention_holds_version', '"schema_version" = 1')
@Check(
  'ck_agent_retention_holds_holder',
  `"holder_type" IN ('WORKFLOW','ADMISSION_RECEIPT','RECOVERY')`,
)
@Check('ck_agent_retention_holds_state', `"state" IN ('ACTIVE','RELEASED')`)
@Check(
  'ck_agent_retention_holds_review',
  '"review_deadline" IS NULL OR "review_deadline" >= "created_at"',
)
@Check(
  'ck_agent_retention_holds_lifecycle',
  `("state" = 'ACTIVE' AND "released_at" IS NULL AND "history_expires_at" IS NULL)
 OR ("state" = 'RELEASED' AND "released_at" IS NOT NULL AND "history_expires_at" IS NOT NULL
 AND (("released_at" >= "created_at" AND "history_expires_at" = "released_at" + interval '2160 hours') IS TRUE))`,
)
export class AgentRetentionHold {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_agent_retention_holds',
    update: false,
  })
  id!: string;
  @Column({ name: 'schema_version', type: 'smallint', update: false })
  schemaVersion!: 1;
  @Column({ name: 'run_id', type: 'uuid', update: false })
  runId!: string;
  @ManyToOne(() => AgentRun, {
    nullable: false,
    onDelete: 'RESTRICT',
    cascade: false,
    eager: false,
  })
  @JoinColumn({
    name: 'run_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_agent_retention_holds_run',
  })
  run?: AgentRun;
  @Column({ name: 'holder_type', type: 'varchar', length: 32, update: false })
  holderType!: AgentRetentionHolderType;
  @Column({ name: 'holder_id', type: 'uuid', update: false })
  holderId!: string;
  @Column({ type: 'varchar', length: 16 })
  state!: 'ACTIVE' | 'RELEASED';
  @Column({
    name: 'created_at',
    type: 'timestamptz',
    precision: 3,
    update: false,
  })
  createdAt!: Date;
  @Column({
    name: 'released_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  releasedAt!: Date | null;
  @Column({
    name: 'review_deadline',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
    update: false,
  })
  reviewDeadline!: Date | null;
  @Column({
    name: 'history_expires_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  historyExpiresAt!: Date | null;
}
