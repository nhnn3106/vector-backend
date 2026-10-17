import 'reflect-metadata';
import { DataSource, type EntityMetadata } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import { AgentEvidence } from './agent-evidence.entity';

class OfflineEvidenceSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('AgentEvidence offline metadata declarations', () => {
  let source: OfflineEvidenceSource;
  let metadata: EntityMetadata;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineEvidenceSource({
      type: 'postgres',
      entities: [AgentCase, AgentRun, AgentEvidence],
      subscribers: [],
      migrations: [],
      synchronize: false,
      migrationsRun: false,
    });
    connect = jest.spyOn(source.driver, 'connect').mockImplementation(() => {
      throw new Error('No database connections allowed');
    });
    await source.buildOffline();
    metadata = source.getMetadata(AgentEvidence);
  });
  afterAll(() => connect.mockRestore());
  it('builds metadata without initialization, subscribers, migrations or connection', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
    expect(metadata.tableName).toBe('agent_evidence');
  });
  it('uses named nongenerated UUID PK and restrictive run FK', () => {
    expect(metadata.primaryColumns[0]).toMatchObject({
      type: 'uuid',
      primaryKeyConstraintName: 'pk_agent_evidence',
      isGenerated: false,
    });
    expect(metadata.foreignKeys).toHaveLength(1);
    expect(metadata.foreignKeys[0]).toMatchObject({
      name: 'fk_agent_evidence_run',
      onDelete: 'RESTRICT',
      referencedEntityMetadata: { tableName: 'agent_runs' },
    });
    expect(metadata.foreignKeys[0].columns.map((c) => c.databaseName)).toEqual([
      'run_id',
    ]);
    expect(metadata.relations[0]).toMatchObject({
      isEager: false,
      isCascadeInsert: false,
      isCascadeUpdate: false,
      isCascadeRemove: false,
    });
    expect(metadata.versionColumn).toBeUndefined();
  });
  it('names invocation uniqueness and retention lookup indexes', () => {
    expect(
      metadata.uniques.map((u) => [
        u.name,
        u.columns.map((c) => c.databaseName),
      ]),
    ).toEqual([
      ['uq_agent_evidence_run_tool_call', ['run_id', 'tool_call_id']],
    ]);
    expect(metadata.indices.map((i) => i.name).sort()).toEqual([
      'idx_agent_evidence_content_expiry',
      'idx_agent_evidence_history_expiry',
      'idx_agent_evidence_run_observed',
    ]);
    expect(
      metadata.indices.find(
        (i) => i.name === 'idx_agent_evidence_content_expiry',
      )!.where,
    ).toBe('"purged_at" IS NULL');
  });
  it('exposes only content and purge marker as ORM-updateable columns', () => {
    expect(
      metadata.columns
        .filter((c) => c.isUpdate)
        .map((c) => c.databaseName)
        .sort(),
    ).toEqual(['projection_text', 'purged_at']);
    expect(metadata.findColumnWithPropertyName('projectionText')).toMatchObject(
      { type: 'text', isSelect: false, isNullable: true },
    );
    for (const column of metadata.columns)
      expect(column.default).toBeUndefined();
  });
  it.each(['leaseToken', 'durationMs'])(
    'keeps %s bigint without coercion',
    (name) => {
      const column = metadata.findColumnWithPropertyName(name)!;
      expect(column.type).toBe('bigint');
      expect(column.transformer).toBeUndefined();
    },
  );
  it('maps timestamps explicitly and holds only known evidence fields', () => {
    const timestamps = metadata.columns.filter((c) => c.type === 'timestamptz');
    expect(timestamps).toHaveLength(6);
    for (const column of timestamps) expect(column.precision).toBe(3);
    expect(metadata.columns.map((c) => c.databaseName)).toEqual([
      'id',
      'run_id',
      'tool_call_id',
      'tool_name',
      'schema_version',
      'redaction_version',
      'lease_token',
      'observed_at',
      'source_updated_at',
      'input_fingerprint',
      'output_fingerprint',
      'duration_ms',
      'projection_text',
      'created_at',
      'content_expires_at',
      'history_expires_at',
      'purged_at',
    ]);
  });
  it('declares nine named checks without claiming database execution', () => {
    expect(metadata.checks.map((c) => c.name).sort()).toEqual(
      [
        'duration',
        'fingerprints',
        'lease',
        'projection_bytes',
        'projection_identity',
        'purge',
        'retention',
        'tool',
        'versions',
      ]
        .map((n) => `ck_agent_evidence_${n}`)
        .sort(),
    );
  });
  it('rejects SQL UNKNOWN for missing JSON envelope identity in its declaration', () => {
    const check = metadata.checks.find(
      (c) => c.name === 'ck_agent_evidence_projection_identity',
    )!.expression;
    expect(check).toContain(') IS TRUE');
    expect(check).toContain("'{data,toolName}'");
    expect(check).toContain("'ERROR'");
    expect(check).toContain('"tool_call_id"::text');
  });
  it('declares exact UTF-8 text byte checks and guarded content/purge shape', () => {
    expect(
      metadata.checks.find(
        (c) => c.name === 'ck_agent_evidence_projection_bytes',
      )!.expression,
    ).toContain('octet_length("projection_text") <= 8192');
    const check = metadata.checks.find(
      (c) => c.name === 'ck_agent_evidence_purge',
    )!.expression;
    expect(check).toContain('"purged_at" IS NOT NULL');
    expect(check).toContain('"projection_text" IS NOT NULL');
    expect(check).toContain('"purged_at" >= "content_expires_at"');
  });
});
