import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import {
  AGENT_AUDIT_DETAIL_KEYS,
  AgentAuditLog,
} from './agent-audit-log.entity';

class OfflineAuditSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('AgentAuditLog offline metadata', () => {
  let source: OfflineAuditSource;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineAuditSource({
      type: 'postgres',
      entities: [AgentCase, AgentRun, AgentAuditLog],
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
  it('never connects, initializes, runs migrations or subscribers', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });
  it('has a named UUID PK without auto generation or VersionColumn', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.tableName).toBe('agent_audit_log');
    expect(meta.primaryColumns).toHaveLength(1);
    expect(meta.primaryColumns[0]).toMatchObject({
      type: 'uuid',
      primaryKeyConstraintName: 'pk_agent_audit_log',
      isGenerated: false,
    });
    expect(meta.versionColumn).toBeUndefined();
  });
  it('uses required Case and optional composite Run FKs with RESTRICT', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.foreignKeys).toHaveLength(2);
    expect(meta.findColumnWithPropertyName('caseId')?.isNullable).toBe(false);
    expect(meta.findColumnWithPropertyName('runId')?.isNullable).toBe(true);
    expect(
      meta.foreignKeys.find((key) => key.name === 'fk_agent_audit_log_case'),
    ).toMatchObject({
      onDelete: 'RESTRICT',
      referencedEntityMetadata: source.getMetadata(AgentCase),
    });
    const fk = meta.foreignKeys.find(
      (key) => key.name === 'fk_agent_audit_log_case_run',
    )!;
    expect(fk.onDelete).toBe('RESTRICT');
    expect(fk.referencedEntityMetadata).toBe(source.getMetadata(AgentRun));
    expect(
      fk.columns
        .map((column, index) => [
          column.databaseName,
          fk.referencedColumns[index].databaseName,
        ])
        .sort(),
    ).toEqual([
      ['case_id', 'case_id'],
      ['run_id', 'id'],
    ]);
    expect(
      source
        .getMetadata(AgentRun)
        .uniques.find((unique) => unique.name === 'uq_agent_runs_case_id')
        ?.columns.map((column) => column.databaseName),
    ).toEqual(['case_id', 'id']);
    expect(
      meta.columns.filter((column) => column.databaseName === 'case_id'),
    ).toHaveLength(1);
    for (const relation of meta.relations)
      expect(relation).toMatchObject({
        isEager: false,
        isCascadeInsert: false,
        isCascadeUpdate: false,
        isCascadeRemove: false,
      });
  });
  it('has seven named checks and guards JSONB UNKNOWN explicitly', () => {
    const checks = source.getMetadata(AgentAuditLog).checks;
    expect(checks.map((check) => check.name).sort()).toEqual(
      [
        'ck_agent_audit_log_version',
        'ck_agent_audit_log_event',
        'ck_agent_audit_log_actor',
        'ck_agent_audit_log_clock',
        'ck_agent_audit_log_details',
        'ck_agent_audit_log_details_bytes',
        'ck_agent_audit_log_run_scope',
      ].sort(),
    );
    expect(
      checks.find((check) => check.name.endsWith('_details'))?.expression,
    ).toContain('IS TRUE');
    expect(
      checks.find((check) => check.name.endsWith('_clock'))?.expression,
    ).toContain(`"occurred_at" + interval '2160 hours'`);
    expect(
      checks.find((check) => check.name.endsWith('_details_bytes'))?.expression,
    ).toContain('convert_to("details"::text, \'UTF8\')');
  });
  it.each(Object.keys(AGENT_AUDIT_DETAIL_KEYS))(
    'declares exact detail key whitelist for %s',
    (code) => {
      const checks = source.getMetadata(AgentAuditLog).checks;
      const shape = checks.find((check) =>
        check.name.endsWith('_details'),
      )!.expression;
      expect(shape).toContain(`"event_code" = '${code}'`);
      for (const key of AGENT_AUDIT_DETAIL_KEYS[
        code as keyof typeof AGENT_AUDIT_DETAIL_KEYS
      ])
        expect(shape).toContain(`'${key}'`);
      expect(shape).toContain("= '{}'::jsonb");
    },
  );
  it('declares explicit case-only events and nullable run semantics', () => {
    const expression = source
      .getMetadata(AgentAuditLog)
      .checks.find((check) => check.name.endsWith('_run_scope'))!.expression;
    expect(expression).toContain('"run_id" IS NULL');
    expect(expression).toContain('"run_id" IS NOT NULL');
    expect(expression).toContain("'ADMISSION_REPLAY'");
  });
  it('keeps bounded pseudonym and explicitly selected JSONB details', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.findColumnWithPropertyName('actorRef')).toMatchObject({
      type: 'varchar',
      length: '70',
      isNullable: false,
    });
    expect(meta.findColumnWithPropertyName('details')).toMatchObject({
      type: 'jsonb',
      isSelect: false,
      isNullable: false,
    });
  });
  it.each(['occurredAt', 'createdAt', 'historyExpiresAt'])(
    'maps %s as immutable timestamptz(3)',
    (name) => {
      expect(
        source.getMetadata(AgentAuditLog).findColumnWithPropertyName(name),
      ).toMatchObject({ type: 'timestamptz', precision: 3, isUpdate: false });
    },
  );
  it('declares case/event/time, partial run/time and expiry lookup indexes', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(
      meta.indices
        .map((index) => [
          index.name,
          index.columns.map((column) => column.databaseName),
        ])
        .sort(),
    ).toEqual([
      [
        'idx_agent_audit_log_case_event',
        ['case_id', 'event_code', 'occurred_at'],
      ],
      ['idx_agent_audit_log_history', ['history_expires_at']],
      ['idx_agent_audit_log_run', ['run_id', 'occurred_at']],
    ]);
    expect(
      meta.indices.find((index) => index.name.endsWith('_run'))?.where,
    ).toBe('"run_id" IS NOT NULL');
  });
  it('has no write hooks, defaults or mutable columns, without claiming SQL immutability', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.listeners).toEqual([]);
    for (const column of meta.columns) {
      expect(column.default).toBeUndefined();
      expect(column.isUpdate).toBe(false);
    }
    expect(meta.columns.map((column) => column.databaseName).sort()).toEqual(
      [
        'id',
        'schema_version',
        'case_id',
        'run_id',
        'event_code',
        'actor_ref',
        'details',
        'occurred_at',
        'created_at',
        'history_expires_at',
      ].sort(),
    );
  });
});
