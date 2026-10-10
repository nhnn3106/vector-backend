import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { DataSource } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import { AgentEvidence } from './agent-evidence.entity';
import {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
} from './agent-budget.entity';
import { AgentWorkerControl } from './agent-worker-control.entity';
import { AgentAdmissionReceipt } from './agent-admission-receipt.entity';
import { AgentRetentionHold } from './agent-retention-hold.entity';
import { AgentAuditLog } from './agent-audit-log.entity';

class OfflineC2Source extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('C2 final offline readiness assessment', () => {
  let source: OfflineC2Source;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineC2Source({
      type: 'postgres',
      entities: [
        AgentCase,
        AgentRun,
        AgentEvidence,
        AgentBudgetDay,
        AgentBudgetReservation,
        AgentModelAttempt,
        AgentWorkerControl,
        AgentAdmissionReceipt,
        AgentRetentionHold,
        AgentAuditLog,
      ],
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
  it('builds the complete ten-table graph without network initialization', () => {
    expect(source.entityMetadatas.map((meta) => meta.tableName).sort()).toEqual(
      [
        'agent_cases',
        'agent_runs',
        'agent_evidence',
        'agent_budget_days',
        'agent_budget_reservations',
        'agent_model_attempts',
        'agent_worker_control',
        'agent_admission_receipts',
        'agent_retention_holds',
        'agent_audit_log',
      ].sort(),
    );
    expect(connect).not.toHaveBeenCalled();
    expect(source.isInitialized).toBe(false);
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });
  it('declares ten named PKs, twelve FKs, seventy-three checks and twenty-seven indexes', () => {
    const metas = source.entityMetadatas;
    expect(metas.flatMap((meta) => meta.primaryColumns)).toHaveLength(10);
    expect(metas.flatMap((meta) => meta.foreignKeys)).toHaveLength(12);
    expect(metas.flatMap((meta) => meta.checks)).toHaveLength(73);
    expect(metas.flatMap((meta) => meta.indices)).toHaveLength(27);
  });
  it('all FK targets exist and are backed by a complete nonpartial primary/unique key', () => {
    for (const meta of source.entityMetadatas)
      for (const fk of meta.foreignKeys) {
        expect(source.entityMetadatas).toContain(fk.referencedEntityMetadata);
        expect(fk.onDelete).toBe('RESTRICT');
        expect(fk.columns.length).toBe(fk.referencedColumns.length);
        const target = fk.referencedEntityMetadata;
        const referenced = fk.referencedColumns
          .map((column) => column.databaseName)
          .sort();
        const keys = [
          target.primaryColumns,
          ...target.uniques.map((unique) => unique.columns),
          ...target.indices
            .filter((index) => index.isUnique && !index.where)
            .map((index) => index.columns),
        ];
        expect(
          keys.some(
            (key) =>
              JSON.stringify(
                key.map((column) => column.databaseName).sort(),
              ) === JSON.stringify(referenced),
          ),
        ).toBe(true);
      }
  });
  it('all identifiers are named, collision-free and within PostgreSQL 63-byte limit', () => {
    const names = source.entityMetadatas.flatMap((meta) => [
      ...meta.primaryColumns.map((column) => column.primaryKeyConstraintName),
      ...meta.foreignKeys.map((key) => key.name),
      ...meta.uniques.map((key) => key.name),
      ...meta.checks.map((check) => check.name),
      ...meta.indices.map((index) => index.name),
    ]);
    for (const name of names) {
      expect(name).toMatch(/^(pk|fk|uq|ck|idx)_agent_/);
      expect(Buffer.byteLength(name!, 'utf8')).toBeLessThanOrEqual(63);
    }
    expect(new Set(names).size).toBe(names.length);
  });
  it('keeps explicit PostgreSQL types, unique column names and no version/generated hooks', () => {
    for (const meta of source.entityMetadatas) {
      expect(
        new Set(meta.columns.map((column) => column.databaseName)).size,
      ).toBe(meta.columns.length);
      expect(meta.versionColumn).toBeUndefined();
      expect(meta.listeners).toEqual([]);
      for (const column of meta.columns) {
        expect(column.isGenerated).toBe(false);
        expect(column.default).toBeUndefined();
        if (column.type === 'bigint')
          expect(column.transformer).toBeUndefined();
        if (column.type === 'timestamptz') expect(column.precision).toBe(3);
      }
    }
  });
  it('limits nullable FK components to current worker and case-scoped optional audit run', () => {
    for (const meta of source.entityMetadatas)
      for (const fk of meta.foreignKeys)
        for (const column of fk.columns) {
          if (column.isNullable)
            expect([
              'agent_worker_control:active_run_id',
              'agent_audit_log:run_id',
            ]).toContain(`${meta.tableName}:${column.databaseName}`);
        }
    expect(
      source.getMetadata(AgentAuditLog).findColumnWithPropertyName('caseId')
        ?.isNullable,
    ).toBe(false);
  });
  it('keeps singleton control and case tombstones outside history cleanup', () => {
    for (const entity of [AgentCase, AgentWorkerControl])
      expect(
        source
          .getMetadata(entity)
          .columns.some(
            (column) => column.databaseName === 'history_expires_at',
          ),
      ).toBe(false);
    expect(
      source
        .getMetadata(AgentRetentionHold)
        .findColumnWithPropertyName('historyExpiresAt')?.isNullable,
    ).toBe(true);
  });
  it('all relationships disable cascading writes/removal and eager loads', () => {
    for (const meta of source.entityMetadatas)
      for (const relation of meta.relations)
        expect(relation).toMatchObject({
          isEager: false,
          isCascadeInsert: false,
          isCascadeUpdate: false,
          isCascadeRemove: false,
        });
  });
  it('AppModule source has explicit business-only entity/migration registration; does not import it', () => {
    const file = join(__dirname, '../../app.module.ts');
    const ast = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const modules: ts.CallExpression[] = [];
    const walk = (node: ts.Node) => {
      if (ts.isImportDeclaration(node))
        expect(node.moduleSpecifier.getText(ast)).not.toMatch(/\/agent\//);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText(ast) === 'TypeOrmModule'
      )
        modules.push(node);
      ts.forEachChild(node, walk);
    };
    walk(ast);
    const root = modules.find(
      (node) =>
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'forRoot',
    )!;
    expect(ts.isObjectLiteralExpression(root.arguments[0])).toBe(true);
    const options = root.arguments[0] as ts.ObjectLiteralExpression;
    const property = (name: string) =>
      options.properties.find(
        (node): node is ts.PropertyAssignment =>
          ts.isPropertyAssignment(node) && node.name.getText(ast) === name,
      );
    const entities = property('entities')!.initializer;
    const migrations = property('migrations')!.initializer;
    expect(ts.isArrayLiteralExpression(entities)).toBe(true);
    expect(ts.isArrayLiteralExpression(migrations)).toBe(true);
    expect(entities.getText(ast)).not.toMatch(/Agent|\.\.\./);
    expect(migrations.getText(ast)).not.toMatch(/Agent|\.\.\./);
    expect(property('autoLoadEntities')).toBeUndefined();
    for (const module of modules.filter(
      (node) =>
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'forFeature',
    )) {
      expect(ts.isArrayLiteralExpression(module.arguments[0])).toBe(true);
      expect(module.arguments[0].getText(ast)).not.toMatch(/Agent|\.\.\./);
    }
    expect(property('migrationsRun')?.initializer.getText(ast)).toBe('true');
    expect(property('synchronize')?.initializer.getText(ast)).toBe(
      'synchronizeSchema',
    );
    // This is current static isolation evidence, not the C6 startup safety gate.
  });
});
