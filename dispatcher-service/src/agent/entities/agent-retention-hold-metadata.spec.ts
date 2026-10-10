import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import { AgentRetentionHold } from './agent-retention-hold.entity';

class OfflineHoldSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('AgentRetentionHold offline metadata', () => {
  let source: OfflineHoldSource;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineHoldSource({
      type: 'postgres',
      entities: [AgentCase, AgentRun, AgentRetentionHold],
      synchronize: false,
      migrationsRun: false,
      migrations: [],
      subscribers: [],
    });
    connect = jest.spyOn(source.driver, 'connect').mockImplementation(() => {
      throw new Error('Offline only');
    });
    await source.buildOffline();
  });
  afterAll(() => connect.mockRestore());
  it('never initializes, connects, runs migrations or subscribers', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });
  it('declares a named UUID primary key without generation/version column', () => {
    const meta = source.getMetadata(AgentRetentionHold);
    expect(meta.tableName).toBe('agent_retention_holds');
    expect(meta.primaryColumns).toHaveLength(1);
    expect(meta.primaryColumns[0]).toMatchObject({
      type: 'uuid',
      primaryKeyConstraintName: 'pk_agent_retention_holds',
      isGenerated: false,
    });
    expect(meta.versionColumn).toBeUndefined();
  });
  it('has a nonnullable named RESTRICT FK to AgentRun without cascade/eager loading', () => {
    const meta = source.getMetadata(AgentRetentionHold);
    expect(meta.foreignKeys).toHaveLength(1);
    expect(meta.foreignKeys[0]).toMatchObject({
      name: 'fk_agent_retention_holds_run',
      onDelete: 'RESTRICT',
      referencedEntityMetadata: source.getMetadata(AgentRun),
    });
    expect(
      meta.foreignKeys[0].columns.map((column) => column.databaseName),
    ).toEqual(['run_id']);
    expect(
      meta.foreignKeys[0].referencedColumns.map(
        (column) => column.databaseName,
      ),
    ).toEqual(['id']);
    expect(meta.findColumnWithPropertyName('runId')?.isNullable).toBe(false);
    expect(meta.relations[0]).toMatchObject({
      isNullable: false,
      isEager: false,
      isCascadeInsert: false,
      isCascadeUpdate: false,
      isCascadeRemove: false,
    });
  });
  it('has unconditional owner uniqueness across ACTIVE and RELEASED', () => {
    const meta = source.getMetadata(AgentRetentionHold);
    expect(meta.uniques).toHaveLength(1);
    expect(meta.uniques[0].name).toBe('uq_agent_retention_holds_owner');
    expect(
      meta.uniques[0].columns.map((column) => column.databaseName),
    ).toEqual(['run_id', 'holder_type', 'holder_id']);
    for (const column of meta.uniques[0].columns)
      expect(column.isNullable).toBe(false);
  });
  it('requires UUID holder identity and strict allowlisted holder/state CHECKs', () => {
    const meta = source.getMetadata(AgentRetentionHold);
    expect(meta.findColumnWithPropertyName('holderId')).toMatchObject({
      type: 'uuid',
      isNullable: false,
    });
    expect(
      meta.checks.find((check) => check.name.endsWith('_holder'))?.expression,
    ).toBe(`"holder_type" IN ('WORKFLOW','ADMISSION_RECEIPT','RECOVERY')`);
    expect(
      meta.checks.find((check) => check.name.endsWith('_state'))?.expression,
    ).toBe(`"state" IN ('ACTIVE','RELEASED')`);
  });
  it('declares all named checks and explicitly guards nullable released fields', () => {
    const checks = source.getMetadata(AgentRetentionHold).checks;
    expect(checks.map((check) => check.name).sort()).toEqual(
      [
        'ck_agent_retention_holds_version',
        'ck_agent_retention_holds_holder',
        'ck_agent_retention_holds_state',
        'ck_agent_retention_holds_review',
        'ck_agent_retention_holds_lifecycle',
      ].sort(),
    );
    const lifecycle = checks.find((check) =>
      check.name.endsWith('_lifecycle'),
    )!.expression;
    expect(lifecycle).toContain('"released_at" IS NOT NULL');
    expect(lifecycle).toContain('"history_expires_at" IS NOT NULL');
    expect(lifecycle).toContain('IS TRUE');
    expect(lifecycle).not.toContain('review_deadline');
    expect(lifecycle).toContain("interval '2160 hours'");
  });
  it.each(['createdAt', 'releasedAt', 'reviewDeadline', 'historyExpiresAt'])(
    'maps %s as timestamptz(3)',
    (name) => {
      expect(
        source.getMetadata(AgentRetentionHold).findColumnWithPropertyName(name),
      ).toMatchObject({ type: 'timestamptz', precision: 3 });
    },
  );
  it.each(['releasedAt', 'reviewDeadline', 'historyExpiresAt'])(
    'keeps %s explicitly nullable',
    (name) => {
      expect(
        source.getMetadata(AgentRetentionHold).findColumnWithPropertyName(name)
          ?.isNullable,
      ).toBe(true);
    },
  );
  it.each([
    'id',
    'schemaVersion',
    'runId',
    'holderType',
    'holderId',
    'createdAt',
    'reviewDeadline',
  ])('keeps %s immutable in ORM mapping', (name) => {
    expect(
      source.getMetadata(AgentRetentionHold).findColumnWithPropertyName(name)
        ?.isUpdate,
    ).toBe(false);
  });
  it.each(['state', 'releasedAt', 'historyExpiresAt'])(
    'permits controlled lifecycle writes to %s',
    (name) => {
      expect(
        source.getMetadata(AgentRetentionHold).findColumnWithPropertyName(name)
          ?.isUpdate,
      ).toBe(true);
    },
  );
  it('indexes active protection, reviews and released cleanup separately', () => {
    const indices = source.getMetadata(AgentRetentionHold).indices;
    expect(indices.map((index) => index.name).sort()).toEqual([
      'idx_agent_retention_holds_active_run',
      'idx_agent_retention_holds_history',
      'idx_agent_retention_holds_review',
    ]);
    expect(
      indices.find((index) => index.name.endsWith('_active_run')),
    ).toMatchObject({ where: '"state" = \'ACTIVE\'' });
    expect(
      indices.find((index) => index.name.endsWith('_history')),
    ).toMatchObject({ where: '"state" = \'RELEASED\'' });
    expect(
      indices.find((index) => index.name.endsWith('_review'))?.where,
    ).toContain('"review_deadline" IS NOT NULL');
  });
  it('has no defaults/hooks or arbitrary payload storage', () => {
    const meta = source.getMetadata(AgentRetentionHold);
    expect(meta.listeners).toEqual([]);
    for (const column of meta.columns) expect(column.default).toBeUndefined();
    expect(meta.columns.map((column) => column.databaseName).sort()).toEqual(
      [
        'id',
        'schema_version',
        'run_id',
        'holder_type',
        'holder_id',
        'state',
        'created_at',
        'released_at',
        'review_deadline',
        'history_expires_at',
      ].sort(),
    );
  });
});
