import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
} from './agent-budget.entity';
import { AgentWorkerControl } from './agent-worker-control.entity';

class OfflineWorkerSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('AgentWorkerControl offline metadata', () => {
  let source: OfflineWorkerSource;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineWorkerSource({
      type: 'postgres',
      entities: [
        AgentCase,
        AgentRun,
        AgentBudgetDay,
        AgentBudgetReservation,
        AgentModelAttempt,
        AgentWorkerControl,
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
  it('builds metadata without connection, initialization or migration', () => {
    expect(connect).not.toHaveBeenCalled();
    expect(source.isInitialized).toBe(false);
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });
  it('has a named immutable singleton PK without generated/version columns', () => {
    const meta = source.getMetadata(AgentWorkerControl);
    expect(meta.tableName).toBe('agent_worker_control');
    expect(meta.primaryColumns).toHaveLength(1);
    expect(meta.primaryColumns[0]).toMatchObject({
      databaseName: 'slot_id',
      primaryKeyConstraintName: 'pk_agent_worker_control',
      isUpdate: false,
      isGenerated: false,
    });
    expect(meta.versionColumn).toBeUndefined();
    expect(
      meta.checks.find(
        (check) => check.name === 'ck_agent_worker_control_singleton',
      )?.expression,
    ).toBe(`"slot_id" = 'model-worker-v1'`);
  });
  it('maps bigint without a numeric transformer and explicit nullable UUID ownership', () => {
    const meta = source.getMetadata(AgentWorkerControl);
    const fence = meta.findColumnWithPropertyName('fenceVersion');
    expect(fence?.type).toBe('bigint');
    expect(fence?.transformer).toBeUndefined();
    for (const name of ['leaseOwner', 'activeRunId'])
      expect(meta.findColumnWithPropertyName(name)).toMatchObject({
        type: 'uuid',
        isNullable: true,
      });
  });
  it('restricts run deletion and never cascades or eagerly loads it', () => {
    const meta = source.getMetadata(AgentWorkerControl);
    expect(meta.foreignKeys).toHaveLength(1);
    expect(meta.foreignKeys[0]).toMatchObject({
      name: 'fk_agent_worker_control_active_run',
      onDelete: 'RESTRICT',
      referencedEntityMetadata: source.getMetadata(AgentRun),
    });
    expect(
      meta.foreignKeys[0].columns.map((column) => column.databaseName),
    ).toEqual(['active_run_id']);
    expect(
      meta.foreignKeys[0].referencedColumns.map(
        (column) => column.databaseName,
      ),
    ).toEqual(['id']);
    expect(meta.relations[0]).toMatchObject({
      isEager: false,
      isCascadeInsert: false,
      isCascadeUpdate: false,
      isCascadeRemove: false,
    });
  });
  it.each([
    'leaseExpiresAt',
    'heartbeatAt',
    'createdAt',
    'updatedAt',
    'lastModelAdmittedAt',
    'nextModelAdmissionAt',
  ])('maps %s at explicit UTC millisecond precision', (name) => {
    expect(
      source.getMetadata(AgentWorkerControl).findColumnWithPropertyName(name),
    ).toMatchObject({ type: 'timestamptz', precision: 3 });
  });
  it('declares all named checks, complete ownership and NULL-safe lease/rate checks', () => {
    const checks = source.getMetadata(AgentWorkerControl).checks;
    expect(checks.map((check) => check.name).sort()).toEqual(
      [
        'ck_agent_worker_control_singleton',
        'ck_agent_worker_control_fence',
        'ck_agent_worker_control_ownership',
        'ck_agent_worker_control_clock',
        'ck_agent_worker_control_lease_clock',
        'ck_agent_worker_control_rate',
        'ck_agent_worker_control_admission_clock',
      ].sort(),
    );
    expect(
      checks.find((check) => check.name.endsWith('_ownership'))?.expression,
    ).toContain('"active_run_id" IS NOT NULL');
    expect(
      checks.find((check) => check.name.endsWith('_lease_clock'))?.expression,
    ).toContain('IS TRUE');
    expect(
      checks.find((check) => check.name.endsWith('_admission_clock'))
        ?.expression,
    ).toContain('IS TRUE');
  });
  it('has a named partial unique active-run index', () => {
    expect(source.getMetadata(AgentWorkerControl).indices).toEqual([
      expect.objectContaining({
        name: 'uq_agent_worker_control_active_run',
        isUnique: true,
        where: '"active_run_id" IS NOT NULL',
      }),
    ]);
  });
  it('keeps current control state outside history retention with no automatic defaults/hooks', () => {
    const meta = source.getMetadata(AgentWorkerControl);
    expect(
      meta.columns.some((column) =>
        /history|purged|deleted|retention/i.test(column.propertyName),
      ),
    ).toBe(false);
    expect(meta.listeners).toEqual([]);
    for (const column of meta.columns) expect(column.default).toBeUndefined();
  });
  it('rechecks Budget composite FK against the exact referenced UNIQUE', () => {
    const attempt = source.getMetadata(AgentModelAttempt);
    const reservation = source.getMetadata(AgentBudgetReservation);
    const fk = attempt.foreignKeys.find(
      (key) => key.name === 'fk_agent_model_attempts_reservation_binding',
    )!;
    expect(fk.referencedEntityMetadata).toBe(reservation);
    const referenced = fk.referencedColumns.map(
      (column) => column.databaseName,
    );
    expect(referenced).toEqual([
      'id',
      'run_id',
      'pool',
      'budget_day',
      'lease_version',
    ]);
    expect(
      reservation.uniques.some(
        (unique) =>
          unique.name === 'uq_agent_budget_reservations_binding' &&
          JSON.stringify(
            unique.columns.map((column) => column.databaseName),
          ) === JSON.stringify(referenced),
      ),
    ).toBe(true);
  });
});
