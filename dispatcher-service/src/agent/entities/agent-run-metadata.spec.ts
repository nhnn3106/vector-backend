import 'reflect-metadata';
import { DataSource, type EntityMetadata } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';

class OfflineRunSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}

describe('AgentRun offline metadata declarations', () => {
  let source: OfflineRunSource;
  let metadata: EntityMetadata;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineRunSource({
      type: 'postgres',
      entities: [AgentCase, AgentRun],
      subscribers: [],
      migrations: [],
      synchronize: false,
      migrationsRun: false,
    });
    connect = jest.spyOn(source.driver, 'connect').mockImplementation(() => {
      throw new Error('No database connections allowed');
    });
    await source.buildOffline();
    metadata = source.getMetadata(AgentRun);
  });
  afterAll(() => connect.mockRestore());

  it('builds both entities without initialization, migration or connection', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
    expect(metadata.tableName).toBe('agent_runs');
  });
  it('uses a named, nongenerated UUID PK and no automatic version column', () => {
    expect(metadata.primaryColumns).toHaveLength(1);
    expect(metadata.primaryColumns[0]).toMatchObject({
      type: 'uuid',
      primaryKeyConstraintName: 'pk_agent_runs',
      isGenerated: false,
    });
    expect(metadata.versionColumn).toBeUndefined();
  });
  it('defines a named restrictive FK without cascade or eager loading', () => {
    expect(metadata.foreignKeys).toHaveLength(1);
    expect(metadata.foreignKeys[0]).toMatchObject({
      name: 'fk_agent_runs_case',
      onDelete: 'RESTRICT',
      referencedEntityMetadata: { tableName: 'agent_cases' },
    });
    expect(metadata.foreignKeys[0].columns.map((c) => c.databaseName)).toEqual([
      'case_id',
    ]);
    expect(
      metadata.foreignKeys[0].referencedColumns.map((c) => c.databaseName),
    ).toEqual(['id']);
    expect(metadata.relations[0]).toMatchObject({
      isEager: false,
      isCascadeInsert: false,
      isCascadeUpdate: false,
      isCascadeRemove: false,
    });
  });
  it('declares generation and composite case/run uniqueness', () => {
    expect(
      metadata.uniques
        .map((u) => [u.name, u.columns.map((c) => c.databaseName)])
        .sort(),
    ).toEqual([
      ['uq_agent_runs_case_generation', ['case_id', 'generation']],
      ['uq_agent_runs_case_id', ['case_id', 'id']],
      ['uq_agent_runs_case_id_generation', ['case_id', 'id', 'generation']],
    ]);
  });
  it('keeps the complete named receipt target unique with required bigint generation', () => {
    const key = metadata.uniques.find(
      (unique) => unique.name === 'uq_agent_runs_case_id_generation',
    )!;
    expect(key.columns.map((column) => column.databaseName)).toEqual([
      'case_id',
      'id',
      'generation',
    ]);
    for (const column of key.columns) {
      expect(column.isNullable).toBe(false);
      expect(column.isGenerated).toBe(false);
      expect(column.default).toBeUndefined();
      expect(column.transformer).toBeUndefined();
    }
    expect(key.columns[2].type).toBe('bigint');
  });
  it('keeps retry-wait active and excludes terminal runs from active uniqueness', () => {
    expect(
      metadata.indices.find((i) => i.name === 'uq_agent_runs_active_case'),
    ).toMatchObject({
      isUnique: true,
      where: "\"status\" IN ('QUEUED', 'RUNNING', 'RETRY_WAIT')",
    });
    expect(metadata.indices.map((i) => i.name).sort()).toEqual([
      'idx_agent_runs_deadline',
      'idx_agent_runs_history_expiry',
      'idx_agent_runs_queue',
      'idx_agent_runs_retry',
      'uq_agent_runs_active_case',
    ]);
  });
  it.each(['generation', 'leaseVersion', 'leaseToken', 'workerFenceVersion'])(
    'maps %s as bigint without number coercion',
    (name) => {
      const column = metadata.findColumnWithPropertyName(name)!;
      expect(column.type).toBe('bigint');
      expect(column.transformer).toBeUndefined();
    },
  );
  it('maps all dates with millisecond precision', () => {
    const columns = metadata.columns.filter((c) => c.type === 'timestamptz');
    expect(columns).toHaveLength(9);
    for (const column of columns) expect(column.precision).toBe(3);
  });
  it('does not select configuration implicitly or generate database defaults', () => {
    expect(metadata.findColumnWithPropertyName('configSnapshot')).toMatchObject(
      { type: 'jsonb', isSelect: false, isNullable: false },
    );
    for (const column of metadata.columns)
      expect(column.default).toBeUndefined();
  });
  it('declares the complete named CHECK inventory', () => {
    expect(metadata.checks.map((c) => c.name).sort()).toEqual(
      [
        'config',
        'counters',
        'enums',
        'execution_clock',
        'fences',
        'finished_clock',
        'generation',
        'history',
        'lease_clock',
        'lease_shape',
        'outcome',
        'queued',
        'retry_wait',
        'running',
        'success',
        'terminal',
        'timeout',
        'versions',
      ]
        .map((name) => `ck_agent_runs_${name}`)
        .sort(),
    );
  });
  it.each([
    ['running', '"phase" IS NOT NULL'],
    ['running', '"lease_owner" IS NOT NULL'],
    ['execution_clock', '"run_deadline_at" IS NOT NULL'],
    ['lease_clock', '"heartbeat_at" IS NOT NULL'],
    ['retry_wait', '"next_attempt_at" IS NOT NULL'],
    ['retry_wait', '"error_code" IS NOT NULL'],
    ['success', '"finished_at" IS NOT NULL'],
    ['timeout', '"finished_at" IS NOT NULL'],
    ['terminal', '"finished_at" IS NULL'],
    ['history', '"history_expires_at" IS NOT NULL'],
  ])('guards nullable operands in %s CHECK: %s', (name, guard) => {
    expect(
      metadata.checks.find((c) => c.name === `ck_agent_runs_${name}`)!
        .expression,
    ).toContain(guard);
  });
});
