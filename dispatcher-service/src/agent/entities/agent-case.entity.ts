import { Check, Column, Entity, Index, PrimaryColumn, Unique } from 'typeorm';

export type AgentCaseKind =
  | 'REDISPATCH_EXHAUSTED'
  | 'SYNTHETIC'
  | 'CASCADING_REJECTION'
  | 'MULTI_VEHICLE_SPLIT';
export type AgentCaseState = 'OPEN' | 'TOMBSTONED';

@Entity('agent_cases')
@Unique('uq_agent_cases_episode_key', ['episodeKey'])
@Index('uq_agent_cases_exhausted_manifest', ['sourceManifestId'], {
  unique: true,
  where: '"case_kind" = \'REDISPATCH_EXHAUSTED\'',
})
@Index('uq_agent_cases_cascading_warning', ['sourceWarningId'], {
  unique: true,
  where: '"case_kind" = \'CASCADING_REJECTION\'',
})
@Index('uq_agent_cases_split_order', ['sourceOrderId'], {
  unique: true,
  where: '"case_kind" = \'MULTI_VEHICLE_SPLIT\'',
})
@Index('idx_agent_cases_cooldown', ['cooldownUntil'], {
  where: '"cooldown_until" IS NOT NULL',
})
@Check(
  'ck_agent_cases_kind',
  "\"case_kind\" IN ('REDISPATCH_EXHAUSTED', 'SYNTHETIC', 'CASCADING_REJECTION', 'MULTI_VEHICLE_SPLIT')",
)
@Check('ck_agent_cases_state', "\"state\" IN ('OPEN', 'TOMBSTONED')")
@Check(
  'ck_agent_cases_source_identity',
  `("case_kind" = 'REDISPATCH_EXHAUSTED'
      AND "source_manifest_id" IS NOT NULL
      AND "source_shipment_unit_ids" IS NULL
      AND "source_warning_id" IS NULL
      AND "episode_key" = 'redispatch-exhausted:' || "source_manifest_id"::text)
    OR ("case_kind" = 'MULTI_VEHICLE_SPLIT'
      AND "source_order_id" IS NOT NULL
      AND "source_warning_id" IS NULL
      AND "source_shipment_unit_ids" IS NOT NULL
      AND cardinality("source_shipment_unit_ids") BETWEEN 2 AND 100
      AND "episode_key" = 'multi-vehicle-split:' || "source_order_id"::text)
    OR ("case_kind" = 'SYNTHETIC'
      AND "source_manifest_id" IS NULL
      AND "source_warning_id" IS NULL
      AND "source_shipment_unit_ids" IS NULL
      AND "episode_key" = 'synthetic:' || "id"::text)
    OR ("case_kind" = 'CASCADING_REJECTION'
      AND "source_manifest_id" IS NOT NULL
      AND "source_warning_id" IS NOT NULL
      AND "source_shipment_unit_ids" IS NULL
      AND "episode_key" = 'cascading-rejection:' || "source_warning_id"::text)`,
)
@Check(
  'ck_agent_cases_generation_cursor',
  '"next_generation" BETWEEN 0 AND 9007199254740992',
)
@Check(
  'ck_agent_cases_timestamps',
  `"updated_at" >= "created_at"
    AND ("last_completed_at" IS NULL OR "last_completed_at" >= "created_at")
    AND ("cooldown_until" IS NULL OR
      ("last_completed_at" IS NOT NULL AND "cooldown_until" >= "last_completed_at"))`,
)
@Check(
  'ck_agent_cases_tombstone',
  `("state" = 'OPEN' AND "tombstoned_at" IS NULL)
    OR ("state" = 'TOMBSTONED'
      AND "tombstoned_at" IS NOT NULL
      AND "tombstoned_at" >= "created_at"
      AND "updated_at" >= "tombstoned_at"
      AND "last_completed_at" IS NULL
      AND "cooldown_until" IS NULL)`,
)
/** Mapping only: never register in application startup until the schema-safety gate passes. */
export class AgentCase {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_agent_cases' })
  id: string;

  @Column({ name: 'case_kind', type: 'varchar', length: 32 })
  caseKind: AgentCaseKind;

  // An internal reference, deliberately without a business-table foreign key.
  @Column({ name: 'source_manifest_id', type: 'uuid', nullable: true })
  sourceManifestId: string | null;

  // The dispatcher rejection warning; required only for CASCADING_REJECTION.
  @Column({ name: 'source_warning_id', type: 'uuid', nullable: true })
  sourceWarningId: string | null;

  @Column({ name: 'source_order_id', type: 'uuid', nullable: true })
  sourceOrderId: string | null;

  // Units named by the attested producer event; the worker never re-reads the producer outbox.
  @Column({
    name: 'source_shipment_unit_ids',
    type: 'uuid',
    array: true,
    nullable: true,
  })
  sourceShipmentUnitIds: string[] | null;

  @Column({ name: 'episode_key', type: 'varchar', length: 80 })
  episodeKey: string;

  @Column({ type: 'varchar', length: 16 })
  state: AgentCaseState;

  // PostgreSQL int8 remains a decimal string. The terminal cursor MAX_SAFE_INTEGER + 1
  // means allocation is exhausted; a repository must never wrap or derive MAX(run).
  @Column({ name: 'next_generation', type: 'bigint' })
  nextGeneration: string;

  @Column({
    name: 'last_completed_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  lastCompletedAt: Date | null;

  @Column({
    name: 'cooldown_until',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  cooldownUntil: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz', precision: 3 })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', precision: 3 })
  updatedAt: Date;

  @Column({
    name: 'tombstoned_at',
    type: 'timestamptz',
    precision: 3,
    nullable: true,
  })
  tombstonedAt: Date | null;
}
