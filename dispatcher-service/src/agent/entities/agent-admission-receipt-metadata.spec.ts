import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import { AgentAdmissionReceipt } from './agent-admission-receipt.entity';

class OfflineAdmissionSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('AgentAdmissionReceipt offline metadata', () => {
  let source: OfflineAdmissionSource;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineAdmissionSource({
      type: 'postgres',
      entities: [AgentCase, AgentRun, AgentAdmissionReceipt],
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
  it('builds metadata without database initialization, migration or subscribers', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });
  it('maps a named UUID primary key without generation or VersionColumn', () => {
    const meta = source.getMetadata(AgentAdmissionReceipt);
    expect(meta.tableName).toBe('agent_admission_receipts');
    expect(meta.primaryColumns).toHaveLength(1);
    expect(meta.primaryColumns[0]).toMatchObject({
      type: 'uuid',
      primaryKeyConstraintName: 'pk_agent_admission_receipts',
      isGenerated: false,
    });
    expect(meta.versionColumn).toBeUndefined();
  });
  it('uniquely scopes request identity by operation/scope/key without fingerprint', () => {
    const meta = source.getMetadata(AgentAdmissionReceipt);
    expect(meta.uniques).toHaveLength(1);
    expect(meta.uniques[0].name).toBe('uq_agent_admission_receipts_request');
    expect(
      meta.uniques[0].columns.map((column) => column.databaseName),
    ).toEqual(['operation', 'scope_hash', 'key_hash']);
  });
  it('uses two restrictive FKs and an exact existing referenced composite UNIQUE', () => {
    const meta = source.getMetadata(AgentAdmissionReceipt);
    expect(meta.foreignKeys).toHaveLength(2);
    const run = source.getMetadata(AgentRun);
    const fk = meta.foreignKeys.find(
      (key) => key.name === 'fk_agent_admission_receipts_case_run',
    )!;
    expect(fk.onDelete).toBe('RESTRICT');
    expect(fk.referencedEntityMetadata).toBe(run);
    // TypeORM normalizes join-column order against referenced metadata.
    // Verify positional source/target pairs, not decorator array order.
    expect(
      fk.columns
        .map((column, index) => [
          column.databaseName,
          fk.referencedColumns[index].databaseName,
        ])
        .sort(),
    ).toEqual([
      ['admitted_generation', 'generation'],
      ['case_id', 'case_id'],
      ['run_id', 'id'],
    ]);
    expect(
      run.uniques
        .find((key) => key.name === 'uq_agent_runs_case_id_generation')
        ?.columns.map((column) => column.databaseName),
    ).toEqual(['case_id', 'id', 'generation']);
    expect(
      meta.foreignKeys.find(
        (key) => key.name === 'fk_agent_admission_receipts_case',
      ),
    ).toMatchObject({
      onDelete: 'RESTRICT',
      referencedEntityMetadata: source.getMetadata(AgentCase),
    });
    expect(
      meta.columns.filter((column) => column.databaseName === 'case_id'),
    ).toHaveLength(1);
  });
  it('binds all three positional pairs and detects independently reordered targets', () => {
    const fk = source
      .getMetadata(AgentAdmissionReceipt)
      .foreignKeys.find(
        (key) => key.name === 'fk_agent_admission_receipts_case_run',
      )!;
    const expectedTarget: Record<string, string> = {
      case_id: 'case_id',
      run_id: 'id',
      admitted_generation: 'generation',
    };
    const matchesBinding = (targets: string[]) =>
      targets.length === 3 &&
      fk.columns.length === 3 &&
      fk.columns.every(
        (column, index) =>
          targets[index] === expectedTarget[column.databaseName],
      );
    const targets = fk.referencedColumns.map((column) => column.databaseName);
    expect(matchesBinding(targets)).toBe(true);
    expect(matchesBinding([...targets].reverse())).toBe(false);
    expect(matchesBinding(targets.slice(0, 2))).toBe(false);
    expect(fk.columns.map((column) => column.databaseName).sort()).toEqual([
      'admitted_generation',
      'case_id',
      'run_id',
    ]);
  });
  it('reuses the declared nonnull bigint generation column without coercion or defaults', () => {
    const meta = source.getMetadata(AgentAdmissionReceipt);
    const fk = meta.foreignKeys.find(
      (key) => key.name === 'fk_agent_admission_receipts_case_run',
    )!;
    const column = meta.findColumnWithPropertyName('admittedGeneration')!;
    expect(fk.columns).toContain(column);
    expect(
      meta.columns.filter(
        (candidate) => candidate.databaseName === 'admitted_generation',
      ),
    ).toEqual([column]);
    expect(column).toMatchObject({
      type: 'bigint',
      isNullable: false,
      isGenerated: false,
      isUpdate: false,
    });
    expect(column.transformer).toBeUndefined();
    expect(column.default).toBeUndefined();
  });
  it('has no nullable FK component or cascade/eager relationship', () => {
    const meta = source.getMetadata(AgentAdmissionReceipt);
    for (const fk of meta.foreignKeys)
      for (const column of fk.columns) expect(column.isNullable).toBe(false);
    for (const relation of meta.relations)
      expect(relation).toMatchObject({
        isNullable: false,
        isEager: false,
        isCascadeInsert: false,
        isCascadeUpdate: false,
        isCascadeRemove: false,
      });
  });
  it('declares five named checks with fixed operation/version and fixed-hour guarantee', () => {
    const checks = source.getMetadata(AgentAdmissionReceipt).checks;
    expect(checks.map((check) => check.name).sort()).toEqual(
      [
        'ck_agent_admission_receipts_version',
        'ck_agent_admission_receipts_operation',
        'ck_agent_admission_receipts_hashes',
        'ck_agent_admission_receipts_generation',
        'ck_agent_admission_receipts_clock',
      ].sort(),
    );
    expect(
      checks.find((check) => check.name.endsWith('_operation'))?.expression,
    ).toBe(`"operation" IN ('ADMIT_RUN')`);
    expect(
      checks.find((check) => check.name.endsWith('_clock'))?.expression,
    ).toContain("interval '2160 hours'");
  });
  it('keeps all constrained columns NOT NULL and immutable without hooks/defaults', () => {
    const meta = source.getMetadata(AgentAdmissionReceipt);
    expect(meta.listeners).toEqual([]);
    for (const column of meta.columns) {
      expect(column.isNullable).toBe(false);
      expect(column.isUpdate).toBe(false);
      expect(column.default).toBeUndefined();
    }
  });
  it.each(['scopeHash', 'keyHash', 'requestFingerprint'])(
    'stores %s as bounded digest only',
    (name) => {
      expect(
        source
          .getMetadata(AgentAdmissionReceipt)
          .findColumnWithPropertyName(name),
      ).toMatchObject({ type: 'varchar', length: '64' });
    },
  );
  it('maps admitted generation as bigint without a lossy transformer', () => {
    const column = source
      .getMetadata(AgentAdmissionReceipt)
      .findColumnWithPropertyName('admittedGeneration');
    expect(column?.type).toBe('bigint');
    expect(column?.transformer).toBeUndefined();
  });
  it.each(['admittedAt', 'createdAt', 'guaranteeUntil'])(
    'maps %s at millisecond timestamp precision',
    (name) => {
      expect(
        source
          .getMetadata(AgentAdmissionReceipt)
          .findColumnWithPropertyName(name),
      ).toMatchObject({ type: 'timestamptz', precision: 3 });
    },
  );
  it('indexes run references and guarantee cleanup eligibility', () => {
    const meta = source.getMetadata(AgentAdmissionReceipt);
    expect(
      meta.indices
        .map((index) => [
          index.name,
          index.columns.map((column) => column.databaseName),
        ])
        .sort(),
    ).toEqual([
      ['idx_agent_admission_receipts_guarantee', ['guarantee_until']],
      ['idx_agent_admission_receipts_run', ['run_id']],
    ]);
  });
  it('stores only compact identity/version/clocks, no raw request or payload columns', () => {
    expect(
      source
        .getMetadata(AgentAdmissionReceipt)
        .columns.map((column) => column.databaseName)
        .sort(),
    ).toEqual(
      [
        'id',
        'schema_version',
        'hash_version',
        'operation',
        'scope_hash',
        'key_hash',
        'request_fingerprint',
        'case_id',
        'run_id',
        'admitted_generation',
        'admitted_at',
        'created_at',
        'guarantee_until',
      ].sort(),
    );
  });
});
