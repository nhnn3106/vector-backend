import 'reflect-metadata';
import { DataSource, type EntityMetadata } from 'typeorm';
import { AgentCase } from './agent-case.entity';

class OfflineMetadataSource extends DataSource {
  async buildOfflineMetadata(): Promise<void> {
    await this.buildMetadatas();
  }
}

describe('AgentCase offline entity metadata', () => {
  let source: OfflineMetadataSource;
  let metadata: EntityMetadata;
  let connect: jest.SpyInstance;

  beforeAll(async () => {
    source = new OfflineMetadataSource({
      type: 'postgres',
      entities: [AgentCase],
      subscribers: [],
      migrations: [],
      synchronize: false,
      migrationsRun: false,
    });
    connect = jest.spyOn(source.driver, 'connect').mockImplementation(() => {
      throw new Error('Offline metadata test must not connect');
    });
    await source.buildOfflineMetadata();
    metadata = source.getMetadata(AgentCase);
  });

  afterAll(() => connect.mockRestore());

  it('builds metadata without initializing or connecting a data source', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });

  it('uses a named server-issued UUID primary key without generation', () => {
    expect(metadata.tableName).toBe('agent_cases');
    expect(metadata.primaryColumns).toHaveLength(1);
    expect(metadata.primaryColumns[0]).toMatchObject({
      databaseName: 'id',
      type: 'uuid',
      primaryKeyConstraintName: 'pk_agent_cases',
      isGenerated: false,
    });
  });

  it('maps only the approved identity, cursor and lifecycle fields', () => {
    expect(metadata.columns.map((column) => column.databaseName)).toEqual([
      'id',
      'case_kind',
      'source_manifest_id',
      'source_warning_id',
      'source_order_id',
      'source_shipment_unit_ids',
      'episode_key',
      'state',
      'next_generation',
      'last_completed_at',
      'cooldown_until',
      'created_at',
      'updated_at',
      'tombstoned_at',
    ]);
    expect(metadata.foreignKeys).toEqual([]);
    expect(metadata.relations).toEqual([]);
    expect(metadata.versionColumn).toBeUndefined();
  });

  it('keeps generation as bigint without a number transformer', () => {
    const column = metadata.findColumnWithPropertyName('nextGeneration')!;
    expect(column.type).toBe('bigint');
    expect(column.transformer).toBeUndefined();
    expect(column.isNullable).toBe(false);
    const caseRow = Object.assign(new AgentCase(), {
      nextGeneration: '9007199254740992',
    });
    expect(JSON.parse(JSON.stringify(caseRow))).toEqual({
      nextGeneration: '9007199254740992',
    });
  });

  it.each([
    ['createdAt', false],
    ['updatedAt', false],
    ['lastCompletedAt', true],
    ['cooldownUntil', true],
    ['tombstonedAt', true],
  ])(
    'maps %s with explicit timestamp precision and nullability',
    (name, nullable) => {
      expect(metadata.findColumnWithPropertyName(name)).toMatchObject({
        type: 'timestamptz',
        precision: 3,
        isNullable: nullable,
      });
    },
  );

  it('names episode uniqueness and the partial exhausted-source index', () => {
    expect(metadata.uniques).toHaveLength(1);
    expect(metadata.uniques[0].name).toBe('uq_agent_cases_episode_key');
    expect(
      metadata.uniques[0].columns.map((column) => column.databaseName),
    ).toEqual(['episode_key']);
    const index = metadata.indices.find(
      (entry) => entry.name === 'uq_agent_cases_exhausted_manifest',
    )!;
    expect(index.isUnique).toBe(true);
    expect(index.where).toBe('"case_kind" = \'REDISPATCH_EXHAUSTED\'');
    expect(index.columns.map((column) => column.databaseName)).toEqual([
      'source_manifest_id',
    ]);
    expect(
      metadata.indices.find(
        (entry) => entry.name === 'idx_agent_cases_cooldown',
      ),
    ).toMatchObject({ where: '"cooldown_until" IS NOT NULL' });
  });

  it('declares all named checks, without claiming PostgreSQL execution', () => {
    expect(metadata.checks.map((check) => check.name).sort()).toEqual([
      'ck_agent_cases_generation_cursor',
      'ck_agent_cases_kind',
      'ck_agent_cases_source_identity',
      'ck_agent_cases_state',
      'ck_agent_cases_timestamps',
      'ck_agent_cases_tombstone',
    ]);
  });

  it('explicitly guards nullable source/cooldown/tombstone operands', () => {
    const expression = (name: string) =>
      metadata.checks.find((check) => check.name === name)!.expression;
    expect(expression('ck_agent_cases_source_identity')).toContain(
      '"source_manifest_id" IS NOT NULL',
    );
    expect(expression('ck_agent_cases_source_identity')).toContain(
      '"source_manifest_id" IS NULL',
    );
    expect(expression('ck_agent_cases_timestamps')).toContain(
      '"last_completed_at" IS NOT NULL',
    );
    expect(expression('ck_agent_cases_tombstone')).toContain(
      '"tombstoned_at" IS NOT NULL',
    );
    expect(expression('ck_agent_cases_tombstone')).toContain(
      '"last_completed_at" IS NULL',
    );
    expect(expression('ck_agent_cases_tombstone')).toContain(
      '"cooldown_until" IS NULL',
    );
  });
});
