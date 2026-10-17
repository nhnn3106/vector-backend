import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
} from './agent-budget.entity';

class OfflineBudgetSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('AgentBudget offline metadata', () => {
  let source: OfflineBudgetSource;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineBudgetSource({
      type: 'postgres',
      entities: [
        AgentCase,
        AgentRun,
        AgentBudgetDay,
        AgentBudgetReservation,
        AgentModelAttempt,
      ],
      subscribers: [],
      migrations: [],
      synchronize: false,
      migrationsRun: false,
    });
    connect = jest.spyOn(source.driver, 'connect').mockImplementation(() => {
      throw new Error('Offline only');
    });
    await source.buildOffline();
  });
  afterAll(() => connect.mockRestore());
  it('does not initialize, connect or run migrations/subscribers', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });
  it.each([
    [AgentBudgetDay, 'agent_budget_days', 'pk_agent_budget_days'],
    [
      AgentBudgetReservation,
      'agent_budget_reservations',
      'pk_agent_budget_reservations',
    ],
    [AgentModelAttempt, 'agent_model_attempts', 'pk_agent_model_attempts'],
  ] as const)(
    'maps %s with named PK and no generated/version column',
    (entity, table, pk) => {
      const meta = source.getMetadata(entity);
      expect(meta.tableName).toBe(table);
      expect(meta.primaryColumns).toHaveLength(1);
      expect(meta.primaryColumns[0].primaryKeyConstraintName).toBe(pk);
      expect(meta.primaryColumns[0].isGenerated).toBe(false);
      expect(meta.versionColumn).toBeUndefined();
      for (const column of meta.columns) expect(column.default).toBeUndefined();
    },
  );
  it('keeps date strings and immutable daily limit snapshots', () => {
    const meta = source.getMetadata(AgentBudgetDay);
    expect(meta.findColumnWithPropertyName('day')).toMatchObject({
      type: 'date',
      isUpdate: false,
    });
    for (const name of ['globalLimit', 'proactiveLimit', 'reactiveLimit'])
      expect(meta.findColumnWithPropertyName(name)).toMatchObject({
        type: 'smallint',
        isUpdate: false,
      });
    expect(
      meta.columns
        .filter((c) => c.isUpdate)
        .map((c) => c.propertyName)
        .sort(),
    ).toEqual([
      'proactiveConsumed',
      'proactiveReserved',
      'reactiveConsumed',
      'reactiveReserved',
    ]);
  });
  it('declares reservation FK dependencies and stable request identity', () => {
    const meta = source.getMetadata(AgentBudgetReservation);
    expect(
      meta.foreignKeys
        .map((f) => [f.name, f.referencedEntityMetadata.tableName])
        .sort(),
    ).toEqual([
      ['fk_agent_budget_reservations_day', 'agent_budget_days'],
      ['fk_agent_budget_reservations_run', 'agent_runs'],
    ]);
    expect(
      meta.uniques
        .find((u) => u.name === 'uq_agent_budget_reservations_request')!
        .columns.map((c) => c.databaseName),
    ).toEqual(['reservation_request_id']);
    expect(
      meta.uniques
        .find((u) => u.name === 'uq_agent_budget_reservations_binding')!
        .columns.map((c) => c.databaseName),
    ).toEqual(['id', 'run_id', 'pool', 'budget_day', 'lease_version']);
    expect(meta.findColumnWithPropertyName('budgetDay')).toMatchObject({
      type: 'date',
      isUpdate: false,
    });
  });
  it('builds an exact composite reservation FK including run/pool/day/lease', () => {
    const meta = source.getMetadata(AgentModelAttempt);
    const binding = meta.foreignKeys.find(
      (f) => f.name === 'fk_agent_model_attempts_reservation_binding',
    )!;
    expect(binding.columns.map((c) => c.databaseName)).toEqual([
      'reservation_id',
      'run_id',
      'pool',
      'budget_day',
      'lease_version',
    ]);
    expect(binding.referencedColumns.map((c) => c.databaseName)).toEqual([
      'id',
      'run_id',
      'pool',
      'budget_day',
      'lease_version',
    ]);
    expect(binding.referencedEntityMetadata.tableName).toBe(
      'agent_budget_reservations',
    );
    expect(meta.foreignKeys).toHaveLength(2);
    expect(meta.uniques[0].name).toBe('uq_agent_model_attempts_run_number');
    expect(meta.uniques[0].columns.map((c) => c.databaseName)).toEqual([
      'run_id',
      'attempt_no',
    ]);
    expect(
      meta.columns.filter((c) => c.databaseName === 'run_id'),
    ).toHaveLength(1);
  });
  it.each([AgentBudgetReservation, AgentModelAttempt])(
    'has restrictive, non-cascading relations for %s',
    (entity) => {
      for (const fk of source.getMetadata(entity).foreignKeys)
        expect(fk.onDelete).toBe('RESTRICT');
      for (const relation of source.getMetadata(entity).relations)
        expect(relation).toMatchObject({
          isEager: false,
          isCascadeInsert: false,
          isCascadeUpdate: false,
          isCascadeRemove: false,
        });
    },
  );
  it.each([
    [AgentBudgetReservation, 'leaseVersion'],
    [AgentModelAttempt, 'leaseVersion'],
    [AgentModelAttempt, 'workerFenceVersion'],
  ] as const)('preserves bigint %s/%s without transformer', (entity, name) => {
    const column = source.getMetadata(entity).findColumnWithPropertyName(name)!;
    expect(column.type).toBe('bigint');
    expect(column.transformer).toBeUndefined();
    expect(column.isUpdate).toBe(false);
  });
  it('uses exact numeric cost, explicit timestamp precision and private input projection', () => {
    const meta = source.getMetadata(AgentModelAttempt);
    expect(meta.findColumnWithPropertyName('costUsd')).toMatchObject({
      type: 'numeric',
      precision: 20,
      scale: 12,
      isNullable: true,
    });
    expect(
      meta.findColumnWithPropertyName('costUsd')!.transformer,
    ).toBeUndefined();
    expect(
      meta.findColumnWithPropertyName('inputProjectionText'),
    ).toMatchObject({ type: 'text', isSelect: false, isNullable: true });
    for (const entity of [
      AgentBudgetDay,
      AgentBudgetReservation,
      AgentModelAttempt,
    ])
      for (const column of source
        .getMetadata(entity)
        .columns.filter((c) => c.type === 'timestamptz'))
        expect(column.precision).toBe(3);
  });
  it.each([
    [AgentBudgetDay, 'agent_budget_days', ['clock', 'counters', 'limits']],
    [
      AgentBudgetReservation,
      'agent_budget_reservations',
      ['accounting', 'clock', 'closed', 'lease', 'pool'],
    ],
    [
      AgentModelAttempt,
      'agent_model_attempts',
      [
        'actual_provider',
        'clock',
        'identity',
        'metadata',
        'projection',
        'provider',
        'state',
        'usage',
      ],
    ],
  ] as const)('names all %s CHECK declarations', (entity, prefix, names) => {
    expect(
      source
        .getMetadata(entity)
        .checks.map((c) => c.name)
        .sort(),
    ).toEqual(names.map((n) => `ck_${prefix}_${n}`).sort());
  });
  it('guards nullable state, usage, provider and projection operands', () => {
    const checks = source.getMetadata(AgentModelAttempt).checks;
    const expression = (name: string) =>
      checks.find((c) => c.name === `ck_agent_model_attempts_${name}`)!
        .expression;
    expect(expression('state')).toContain('"finished_at" IS NOT NULL');
    expect(expression('state')).toContain('"http_status" IS NOT NULL');
    expect(expression('usage')).toContain('"total_tokens" IS NOT NULL');
    expect(expression('actual_provider')).toContain(
      '"actual_provider_id" IS NOT NULL',
    );
    expect(expression('projection')).toContain(') IS TRUE');
    expect(expression('projection')).toContain(
      '"projection_purged_at" IS NOT NULL',
    );
  });
  it('declares recovery/retention indexes and excludes raw prompt/response fields', () => {
    expect(
      source
        .getMetadata(AgentModelAttempt)
        .indices.map((i) => i.name)
        .sort(),
    ).toEqual([
      'idx_agent_model_attempts_history_expiry',
      'idx_agent_model_attempts_pending',
      'idx_agent_model_attempts_projection_expiry',
      'idx_agent_model_attempts_reservation',
    ]);
    const names = source
      .getMetadata(AgentModelAttempt)
      .columns.map((c) => c.databaseName);
    expect(names).not.toContain('raw_prompt');
    expect(names).not.toContain('raw_response');
    expect(names).not.toContain('api_key');
    expect(
      source
        .getMetadata(AgentBudgetReservation)
        .indices.find(
          (i) => i.name === 'idx_agent_budget_reservations_outstanding',
        )!.where,
    ).toContain('"consumed_calls" + "released_calls" < "granted_calls"');
  });
});
