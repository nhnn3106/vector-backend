import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, type EntityMetadata } from 'typeorm';
import ts from 'typescript';
import { AgentFoundationSchema1791763200000 } from './1791763200000-AgentFoundationSchema';
import { AgentCase } from '../entities/agent-case.entity';
import { AgentRun } from '../entities/agent-run.entity';
import { AgentEvidence } from '../entities/agent-evidence.entity';
import {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
} from '../entities/agent-budget.entity';
import { AgentWorkerControl } from '../entities/agent-worker-control.entity';
import { AgentAdmissionReceipt } from '../entities/agent-admission-receipt.entity';
import { AgentRetentionHold } from '../entities/agent-retention-hold.entity';
import { AgentAuditLog } from '../entities/agent-audit-log.entity';

const tables = [
  'agent_cases',
  'agent_budget_days',
  'agent_runs',
  'agent_evidence',
  'agent_budget_reservations',
  'agent_model_attempts',
  'agent_worker_control',
  'agent_admission_receipts',
  'agent_retention_holds',
  'agent_audit_log',
] as const;
const entities = [
  AgentCase,
  AgentBudgetDay,
  AgentRun,
  AgentEvidence,
  AgentBudgetReservation,
  AgentModelAttempt,
  AgentWorkerControl,
  AgentAdmissionReceipt,
  AgentRetentionHold,
  AgentAuditLog,
];
const migration = new AgentFoundationSchema1791763200000();
const quoteColumns = (names: string[]) =>
  names.map((name) => `"${name}"`).join(', ');
const normalized = (sql: string) => sql.replace(/\s+/g, ' ').trim();
// Objects added or redefined by CascadingRejectionCase1791763200003 and
// AgentMultiVehicleSplitSchema1791763200004; their specs own parity with the entity.
const LATER_COLUMNS = new Set([
  'source_warning_id',
  'source_order_id',
  'source_shipment_unit_ids',
]);
const LATER_INDEXES = new Set([
  'uq_agent_cases_cascading_warning',
  'uq_agent_cases_split_order',
]);
const LATER_CHECKS = new Set([
  'ck_agent_cases_kind',
  'ck_agent_cases_source_identity',
  'ck_agent_audit_log_case_details',
]);
const frozenColumns = (meta: EntityMetadata) =>
  meta.columns.filter((column) => !LATER_COLUMNS.has(column.databaseName));

class OfflineMetadataSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}

function fixture() {
  const source = new DataSource({
    type: 'postgres',
    entities: [],
    migrations: [],
    subscribers: [],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
  });
  // Construction allocates a QueryRunner object only. Every query is mocked.
  const runner = source.createQueryRunner();
  Object.defineProperty(runner, 'isTransactionActive', {
    value: true,
    configurable: true,
  });
  const connect = jest
    .spyOn(runner, 'connect')
    .mockRejectedValue(new Error('Offline only'));
  const initialize = jest
    .spyOn(source, 'initialize')
    .mockRejectedValue(new Error('Offline only'));
  const query = jest
    .fn<Promise<unknown>, [string, unknown[]?]>()
    .mockResolvedValue([{ safe: true }]);
  Object.defineProperty(runner, 'query', { value: query });
  return { source, runner, query, connect, initialize };
}

function columnType(column: EntityMetadata['columns'][number]): string {
  if (typeof column.type !== 'string')
    throw new Error('Unexpected Agent column type');
  if (column.length) return `${column.type}(${column.length})`;
  if (column.precision !== undefined) {
    return column.scale !== undefined
      ? `${column.type}(${column.precision},${column.scale})`
      : `${column.type}(${column.precision})`;
  }
  return column.type;
}

describe('AgentFoundationSchema offline DDL parity', () => {
  let source: OfflineMetadataSource;
  let queries: string[];
  let connect: jest.SpyInstance;

  beforeAll(async () => {
    source = new OfflineMetadataSource({
      type: 'postgres',
      entities,
      migrations: [],
      subscribers: [],
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
    });
    connect = jest
      .spyOn(source.driver, 'connect')
      .mockRejectedValue(new Error('Offline only'));
    await source.buildOffline();
    const f = fixture();
    await migration.up(f.runner);
    queries = f.query.mock.calls.map(([sql]) => sql);
    expect(f.initialize).not.toHaveBeenCalled();
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.source.isInitialized).toBe(false);
  });
  afterAll(() => connect.mockRestore());

  it('has a consistent valid migration identity without registering it', () => {
    expect(migration.name).toBe('AgentFoundationSchema1791763200000');
    expect(migration.constructor.name).toBe(migration.name);
    expect(migration.name.slice(-13)).toMatch(/^\d{13}$/);
    expect(source.migrations).toEqual([]);
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('creates exactly the approved ten-table graph in dependency order', () => {
    const create = queries.filter((sql) => sql.startsWith('CREATE TABLE'));
    expect(
      create.map((sql) => /^CREATE TABLE public\."([^"]+)"/.exec(sql)?.[1]),
    ).toEqual(tables);
    expect(queries.filter((sql) => sql.startsWith('ALTER TABLE'))).toHaveLength(
      12,
    );
    expect(
      queries.filter((sql) => /^CREATE (UNIQUE )?INDEX/.test(sql)),
    ).toHaveLength(27);
    const lastTable = Math.max(
      ...queries.map((sql, i) => (sql.startsWith('CREATE TABLE') ? i : -1)),
    );
    const firstFk = queries.findIndex((sql) => sql.startsWith('ALTER TABLE'));
    const lastFk = Math.max(
      ...queries.map((sql, i) => (sql.startsWith('ALTER TABLE') ? i : -1)),
    );
    expect(lastTable).toBeLessThan(firstFk);
    expect(lastFk).toBeLessThan(
      queries.findIndex((sql) => /^CREATE (UNIQUE )?INDEX/.test(sql)),
    );
  });

  it.each(tables)(
    'matches every column/type/nullability and local constraint of %s',
    (table) => {
      const meta = source.entityMetadatas.find(
        (entry) => entry.tableName === table,
      )!;
      const sql = queries.find((entry) =>
        entry.startsWith(`CREATE TABLE public."${table}" (`),
      )!;
      const columnSection = sql.slice(
        sql.indexOf('\n') + 1,
        sql.indexOf('  CONSTRAINT'),
      );
      expect(
        columnSection
          .trim()
          .split('\n')
          .map((line) => line.trim().replace(/,$/, '')),
      ).toEqual(
        frozenColumns(meta).map(
          (column) =>
            `"${column.databaseName}" ${columnType(column)}${column.isNullable ? '' : ' NOT NULL'}`,
        ),
      );
      const names = [...sql.matchAll(/CONSTRAINT "([^"]+)"/g)]
        .map((match) => match[1])
        .sort();
      expect(names).toEqual(
        [
          meta.primaryColumns[0].primaryKeyConstraintName,
          ...meta.uniques.map((key) => key.name),
          ...meta.checks.map((check) => check.name),
        ].sort(),
      );
      expect(sql).toContain(
        `CONSTRAINT "${meta.primaryColumns[0].primaryKeyConstraintName}" PRIMARY KEY (${quoteColumns(meta.primaryColumns.map((column) => column.databaseName))})`,
      );
      for (const key of meta.uniques)
        expect(sql).toContain(
          `CONSTRAINT "${key.name}" UNIQUE (${quoteColumns(key.columns.map((column) => column.databaseName))})`,
        );
      for (const check of meta.checks.filter(
        (entry) => !LATER_CHECKS.has(entry.name),
      ))
        expect(normalized(sql)).toContain(
          normalized(`CONSTRAINT "${check.name}" CHECK (${check.expression})`),
        );
    },
  );

  it('covers 151 columns, ten PKs, ten UNIQUE keys and 81 CHECKs without adding schema objects', () => {
    expect(source.entityMetadatas.flatMap(frozenColumns)).toHaveLength(151);
    const create = queries
      .filter((sql) => sql.startsWith('CREATE TABLE'))
      .join('\n');
    expect([...create.matchAll(/ PRIMARY KEY /g)]).toHaveLength(10);
    expect([...create.matchAll(/ UNIQUE /g)]).toHaveLength(10);
    expect([...create.matchAll(/ CHECK /g)]).toHaveLength(81);
    expect(queries).toHaveLength(5 + 10 + 12 + 27);
    expect(queries.join('\n')).not.toMatch(
      /IF NOT EXISTS|CREATE EXTENSION|CREATE SCHEMA|CREATE ROLE|INSERT INTO|CONCURRENTLY|DEFAULT|GENERATED|SERIAL/,
    );
  });

  it('matches all twelve ordered FK pairs and immediate RESTRICT behavior', () => {
    const actual = queries
      .filter((sql) => sql.startsWith('ALTER TABLE'))
      .map(normalized);
    const expected = entities.flatMap((entity) => {
      const meta = source.getMetadata(entity);
      return meta.foreignKeys.map((key) =>
        normalized(
          `ALTER TABLE public."${meta.tableName}" ADD CONSTRAINT "${key.name}" FOREIGN KEY (${quoteColumns(key.columns.map((column) => column.databaseName))}) REFERENCES public."${key.referencedEntityMetadata.tableName}" (${quoteColumns(key.referencedColumns.map((column) => column.databaseName))}) ON DELETE RESTRICT ON UPDATE NO ACTION NOT DEFERRABLE`,
        ),
      );
    });
    expect(actual).toEqual(expected);
    expect(
      actual.every(
        (sql) => !sql.includes('DEFERRED') && !sql.includes('CASCADE'),
      ),
    ).toBe(true);
  });

  it('preserves G1 receipt generation binding and the five-column reservation binding', () => {
    const all = queries.join('\n');
    expect(all).toContain(
      'CONSTRAINT "uq_agent_runs_case_id_generation" UNIQUE ("case_id", "id", "generation")',
    );
    expect(all).toContain(
      'CONSTRAINT "fk_agent_admission_receipts_case_run" FOREIGN KEY ("run_id", "case_id", "admitted_generation") REFERENCES public."agent_runs" ("id", "case_id", "generation")',
    );
    expect(all).toContain(
      'CONSTRAINT "fk_agent_model_attempts_reservation_binding" FOREIGN KEY ("reservation_id", "run_id", "pool", "budget_day", "lease_version") REFERENCES public."agent_budget_reservations" ("id", "run_id", "pool", "budget_day", "lease_version")',
    );
  });

  it('matches all 27 indexes, including exactly three partial unique indexes', () => {
    const actual = queries
      .filter((sql) => /^CREATE (UNIQUE )?INDEX/.test(sql))
      .map(normalized);
    const expected = entities.flatMap((entity) => {
      const meta = source.getMetadata(entity);
      return meta.indices
        .filter((index) => !LATER_INDEXES.has(index.name))
        .map((index) =>
          normalized(
            `CREATE ${index.isUnique ? 'UNIQUE ' : ''}INDEX "${index.name}" ON public."${meta.tableName}" (${quoteColumns(index.columns.map((column) => column.databaseName))})${index.where ? ` WHERE ${index.where}` : ''}`,
          ),
        );
    });
    expect(actual).toEqual(expected);
    expect(
      actual.filter(
        (sql) =>
          sql.startsWith('CREATE UNIQUE INDEX') && sql.includes(' WHERE '),
      ),
    ).toHaveLength(3);
  });

  it('imports only TypeORM types and does not initialize infrastructure on import', () => {
    const path = join(__dirname, '1791763200000-AgentFoundationSchema.ts');
    const text = readFileSync(path, 'utf8');
    const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const imports = ast.statements.filter(ts.isImportDeclaration);
    expect(imports).toHaveLength(1);
    expect(imports[0].moduleSpecifier.getText(ast)).toBe("'typeorm'");
    expect(imports[0].importClause?.isTypeOnly).toBe(true);
    const compiled = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    expect(compiled).not.toMatch(
      /require\(|process\.env|AppModule|DataSource|\.initialize\(|\.runMigrations\(|\.connect\(/,
    );
  });
});

describe('AgentFoundationSchema offline transaction and down guards', () => {
  it.each(['up', 'down'] as const)(
    'requires a caller-owned transaction before %s issues SQL',
    async (direction) => {
      const f = fixture();
      Object.defineProperty(f.runner, 'isTransactionActive', { value: false });
      await expect(migration[direction](f.runner)).rejects.toThrow(
        'AGENT_FOUNDATION_TRANSACTION_REQUIRED',
      );
      expect(f.query).not.toHaveBeenCalled();
    },
  );

  it.each(['up', 'down'] as const)(
    'rejects a released runner before %s issues SQL',
    async (direction) => {
      const f = fixture();
      Object.defineProperty(f.runner, 'isReleased', { value: true });
      await expect(migration[direction](f.runner)).rejects.toThrow(
        'AGENT_FOUNDATION_TRANSACTION_REQUIRED',
      );
      expect(f.query).not.toHaveBeenCalled();
    },
  );

  it('does not accept a non-PostgreSQL execution context', async () => {
    const f = fixture();
    Object.defineProperty(f.source, 'options', { value: { type: 'sqlite' } });
    await expect(migration.up(f.runner)).rejects.toThrow(
      'AGENT_FOUNDATION_TRANSACTION_REQUIRED',
    );
    expect(f.query).not.toHaveBeenCalled();
  });

  it('uses identical transaction-local settings and migration lock for up/down', async () => {
    const up = fixture();
    const down = fixture();
    await migration.up(up.runner);
    await migration.down(down.runner);
    expect(up.query.mock.calls.slice(0, 5)).toEqual(
      down.query.mock.calls.slice(0, 5),
    );
    expect(up.query.mock.calls.slice(0, 5).map(([sql]) => sql)).toEqual([
      "SET LOCAL lock_timeout = '2s'",
      "SET LOCAL statement_timeout = '5s'",
      "SET LOCAL TIME ZONE 'UTC'",
      'SET LOCAL search_path = pg_catalog',
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('vector.agent'), pg_catalog.hashtext('foundation.schema.v1'))",
    ]);
  });

  it('checks all tables while locked and drops only the empty graph in reverse order', async () => {
    const f = fixture();
    await migration.down(f.runner);
    const sql = f.query.mock.calls.map(([statement]) => statement);
    const lock = sql.findIndex((statement) =>
      statement.startsWith('LOCK TABLE'),
    );
    expect(sql[lock]).toBe(
      `LOCK TABLE ${tables.map((table) => `public."${table}"`).join(', ')} IN ACCESS EXCLUSIVE MODE`,
    );
    expect(sql[lock - 1]).toContain('c.relkind');
    expect(sql[lock + 1]).toBe(sql[lock - 1]);
    expect(sql[lock - 1]).toContain(
      'NOT c.relrowsecurity AND NOT c.relforcerowsecurity',
    );
    expect(sql[lock - 1]).toContain('pg_catalog.pg_inherits');
    const checks = sql.filter((statement) =>
      statement.startsWith('SELECT NOT EXISTS'),
    );
    expect(checks).toEqual(
      tables.map(
        (table) =>
          `SELECT NOT EXISTS (SELECT 1 FROM public."${table}" LIMIT 1) AS safe`,
      ),
    );
    const dependency = sql.findIndex((statement) =>
      statement.startsWith('WITH targets'),
    );
    expect(sql.slice(lock + 2, dependency)).toEqual(checks);
    expect(sql.slice(dependency + 1)).toEqual(
      [...tables]
        .reverse()
        .map((table) => `DROP TABLE public."${table}" RESTRICT`),
    );
    expect(sql.join('\n')).not.toMatch(
      /CASCADE|TRUNCATE|DELETE FROM|DROP SCHEMA|DROP ROLE|DROP EXTENSION|IF EXISTS/,
    );
    expect(f.initialize).not.toHaveBeenCalled();
    expect(f.connect).not.toHaveBeenCalled();
  });

  it.each(tables)(
    'refuses down when %s contains even one row',
    async (table) => {
      const f = fixture();
      f.query.mockImplementation((sql) =>
        Promise.resolve([
          {
            safe: !sql.startsWith(
              `SELECT NOT EXISTS (SELECT 1 FROM public."${table}"`,
            ),
          },
        ]),
      );
      await expect(migration.down(f.runner)).rejects.toThrow(
        'AGENT_FOUNDATION_DOWN_NONEMPTY',
      );
      expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DROP'))).toBe(
        false,
      );
      expect(
        f.query.mock.calls.some(([sql]) => sql.startsWith('WITH targets')),
      ).toBe(false);
    },
  );

  it.each(
    [
      [],
      [{ safe: false }],
      [{ safe: null }],
      [{ safe: 'true' }],
      [{ safe: true }, { safe: true }],
      [{ safe: true, extra: true }],
    ].map((response) => ({ response })),
  )(
    'fails closed on incomplete identity evidence: %j',
    async ({ response }: { response: unknown }) => {
      const f = fixture();
      f.query.mockImplementation((sql) =>
        Promise.resolve(
          sql.startsWith('SELECT (count') ? response : [{ safe: true }],
        ),
      );
      await expect(migration.down(f.runner)).rejects.toThrow(
        'AGENT_FOUNDATION_DOWN_IDENTITY',
      );
      expect(
        f.query.mock.calls.some(
          ([sql]) => sql.startsWith('LOCK') || sql.startsWith('DROP'),
        ),
      ).toBe(false);
    },
  );

  it('rechecks identity under the acquired locks', async () => {
    const f = fixture();
    let checks = 0;
    f.query.mockImplementation((sql) =>
      Promise.resolve([
        { safe: !sql.startsWith('SELECT (count') || ++checks === 1 },
      ]),
    );
    await expect(migration.down(f.runner)).rejects.toThrow(
      'AGENT_FOUNDATION_DOWN_IDENTITY',
    );
    expect(f.query.mock.calls.some(([sql]) => sql.startsWith('LOCK'))).toBe(
      true,
    );
    expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DROP'))).toBe(
      false,
    );
  });

  it.each([false, null, 'false'])(
    'refuses external/unknown dependency evidence: %j',
    async (safe) => {
      const f = fixture();
      f.query.mockImplementation((sql) =>
        Promise.resolve([
          { safe: sql.startsWith('WITH targets') ? safe : true },
        ]),
      );
      await expect(migration.down(f.runner)).rejects.toThrow(
        'AGENT_FOUNDATION_DOWN_DEPENDENCY',
      );
      expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DROP'))).toBe(
        false,
      );
    },
  );

  it('checks catalog dependencies on row types and approved internal objects, not only incoming FKs', async () => {
    const f = fixture();
    await migration.down(f.runner);
    const call = f.query.mock.calls.find(([sql]) =>
      sql.startsWith('WITH targets'),
    )!;
    expect(call[0]).toContain('pg_catalog.pg_depend');
    expect(call[0]).toContain('d.refclassid');
    expect(call[0]).toContain('pg_catalog.pg_type');
    expect(call[0]).toContain('typarray');
    expect(call[0]).toContain('reltoastrelid');
    expect(call[0]).toContain('t.tgisinternal');
    expect(call[0]).toContain("c.contype = 'f' AND c.confrelid NOT IN");
    expect(call[0]).toContain("d.deptype = 'e'");
    expect(call[1]?.[0]).toEqual(tables);
    expect(call[1]?.[1]).toHaveLength(113);
    expect(call[1]?.[2]).toHaveLength(47); // 10 PK + 10 UNIQUE + 27 explicit indexes
  });

  it.each(['CREATE TABLE', 'ALTER TABLE', 'CREATE INDEX'])(
    'propagates %s failure without owning commit/rollback or cleanup',
    async (prefix) => {
      const f = fixture();
      const commit = jest.spyOn(f.runner, 'commitTransaction');
      const rollback = jest.spyOn(f.runner, 'rollbackTransaction');
      f.query.mockImplementation((sql) =>
        sql.startsWith(prefix)
          ? Promise.reject(new Error('mock DDL failure'))
          : Promise.resolve([]),
      );
      await expect(migration.up(f.runner)).rejects.toThrow('mock DDL failure');
      expect(commit).not.toHaveBeenCalled();
      expect(rollback).not.toHaveBeenCalled();
      expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DROP'))).toBe(
        false,
      );
    },
  );

  it('propagates a DROP failure; the executor must roll back the transaction', async () => {
    const f = fixture();
    f.query.mockImplementation((sql) =>
      sql === 'DROP TABLE public."agent_retention_holds" RESTRICT'
        ? Promise.reject(new Error('mock restrict failure'))
        : Promise.resolve([{ safe: true }]),
    );
    await expect(migration.down(f.runner)).rejects.toThrow(
      'mock restrict failure',
    );
    expect(
      f.query.mock.calls
        .filter(([sql]) => sql.startsWith('DROP'))
        .map(([sql]) => sql),
    ).toEqual([
      'DROP TABLE public."agent_audit_log" RESTRICT',
      'DROP TABLE public."agent_retention_holds" RESTRICT',
    ]);
    // Mocks prove propagation/order only, not actual database rollback.
  });
});
