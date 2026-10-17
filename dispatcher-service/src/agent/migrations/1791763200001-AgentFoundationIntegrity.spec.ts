import { DataSource } from 'typeorm';
import { AgentFoundationIntegrity1791763200001 } from './1791763200001-AgentFoundationIntegrity';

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
];

function fixture(transactionActive = true) {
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
  const runner = source.createQueryRunner();
  Object.defineProperty(runner, 'isTransactionActive', {
    value: transactionActive,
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
  return { runner, query, connect, initialize };
}

function statements(query: jest.Mock<Promise<unknown>, [string, unknown[]?]>) {
  return query.mock.calls.map(([sql]) => sql);
}

describe('AgentFoundationIntegrity offline DDL', () => {
  const migration = new AgentFoundationIntegrity1791763200001();

  it('requires an active PostgreSQL transaction before any SQL', async () => {
    const { runner, query, connect, initialize } = fixture(false);
    await expect(migration.up(runner)).rejects.toThrow(
      'AGENT_INTEGRITY_TRANSACTION_REQUIRED',
    );
    await expect(migration.down(runner)).rejects.toThrow(
      'AGENT_INTEGRITY_TRANSACTION_REQUIRED',
    );
    expect(query).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
  });

  it('creates only the shared static guard and one UPDATE trigger per Foundation table', async () => {
    const { runner, query, connect, initialize } = fixture();
    await migration.up(runner);
    const sql = statements(query);
    expect(sql.slice(0, 5)).toEqual([
      "SET LOCAL lock_timeout = '2s'",
      "SET LOCAL statement_timeout = '5s'",
      "SET LOCAL TIME ZONE 'UTC'",
      'SET LOCAL search_path = pg_catalog',
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('vector.agent'), pg_catalog.hashtext('foundation.schema.v1'))",
    ]);
    expect(sql[5]).toContain(
      'CREATE FUNCTION public.agent_foundation_update_guard_v1()',
    );
    expect(sql[5]).toContain('SECURITY INVOKER');
    expect(sql[5]).toContain('SET search_path = pg_catalog');
    expect(sql[6]).toBe(
      'REVOKE ALL ON FUNCTION public.agent_foundation_update_guard_v1() FROM PUBLIC',
    );
    expect(sql.slice(7)).toEqual(
      tables.map(
        (table) =>
          `CREATE TRIGGER "trg_agent_foundation_update_guard_v1" BEFORE UPDATE ON public."${table}" FOR EACH ROW EXECUTE FUNCTION public.agent_foundation_update_guard_v1()`,
      ),
    );
    expect(sql.join(' ')).not.toMatch(
      /CREATE TABLE|ALTER TABLE|CREATE ROLE|GRANT |DELETE FROM|DROP TABLE|SECURITY DEFINER/,
    );
    expect(connect).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
  });

  it('guards audit immutability, immutable snapshots and one-way expired content purge', async () => {
    const { runner, query } = fixture();
    await migration.up(runner);
    const guard = statements(query)[5];
    for (const table of tables) expect(guard).toContain(`WHEN '${table}' THEN`);
    expect(guard).toContain("WHEN 'agent_audit_log' THEN");
    expect(guard).toContain('AGENT_AUDIT_IMMUTABLE');
    expect(guard).toContain('AGENT_BUDGET_SNAPSHOT_IMMUTABLE');
    expect(guard).toContain('OLD.run_deadline_at');
    expect(guard).toContain('OLD.execution_started_at');
    expect(guard).toContain('AGENT_RECEIPT_IMMUTABLE');
    expect(guard).toContain("OLD.state = 'RELEASED'");
    expect(guard).toContain('OLD.projection_text IS NOT NULL');
    expect(guard).toContain('NEW.projection_text IS NULL');
    expect(guard).toContain('NEW.purged_at >= OLD.content_expires_at');
    expect(guard).toContain('OLD.input_projection_text IS NOT NULL');
    expect(guard).toContain('NEW.input_projection_text IS NULL');
    expect(guard).toContain(
      'NEW.projection_purged_at >= OLD.projection_expires_at',
    );
    expect(guard).toContain('pg_catalog.statement_timestamp()');
    expect(guard).toContain('AGENT_INTEGRITY_TABLE_DENIED');
  });

  it('does not proceed after a failed DDL statement; transaction rollback belongs to caller', async () => {
    const { runner, query } = fixture();
    query.mockImplementation((sql) => {
      if (sql.includes('CREATE TRIGGER') && sql.includes('agent_runs'))
        throw new Error('DDL failure');
      return Promise.resolve([{ safe: true }]);
    });
    await expect(migration.up(runner)).rejects.toThrow('DDL failure');
    expect(
      statements(query).filter((sql) => sql.includes('CREATE TRIGGER')),
    ).toHaveLength(3);
    expect(statements(query).join(' ')).not.toMatch(/COMMIT|ROLLBACK/);
  });

  it('down locks owned tables, checks catalog identity, and removes only its triggers and function', async () => {
    const { runner, query } = fixture();
    await migration.down(runner);
    const sql = statements(query);
    expect(sql[5]).toContain('LOCK TABLE public."agent_cases"');
    expect(sql[5]).toContain(
      'public."agent_audit_log" IN ACCESS EXCLUSIVE MODE',
    );
    expect(sql[6]).toContain('pg_catalog.pg_trigger');
    expect(sql[6]).toContain('t.tgfoid');
    expect(query.mock.calls[6][1]).toEqual([tables]);
    expect(sql.slice(7, 17)).toEqual(
      [...tables]
        .reverse()
        .map(
          (table) =>
            `DROP TRIGGER "trg_agent_foundation_update_guard_v1" ON public."${table}" RESTRICT`,
        ),
    );
    expect(sql[17]).toBe(
      'DROP FUNCTION public.agent_foundation_update_guard_v1() RESTRICT',
    );
    expect(sql.join(' ')).not.toMatch(/DROP TABLE|CASCADE|COMMIT|ROLLBACK/);
  });

  it.each([
    { response: [] },
    { response: [{ safe: false }] },
    { response: [{ safe: true }, { safe: true }] },
  ])(
    'down fails closed on an invalid catalog guard response',
    async ({ response }) => {
      const { runner, query } = fixture();
      query.mockImplementation((sql) =>
        Promise.resolve(
          sql.includes('pg_catalog.pg_trigger') ? response : [{ safe: true }],
        ),
      );
      await expect(migration.down(runner)).rejects.toThrow(
        'AGENT_INTEGRITY_DOWN_GUARD',
      );
      expect(statements(query)).not.toContain(
        'DROP FUNCTION public.agent_foundation_update_guard_v1() RESTRICT',
      );
      expect(
        statements(query).some((sql) => sql.startsWith('DROP TRIGGER')),
      ).toBe(false);
    },
  );
});
