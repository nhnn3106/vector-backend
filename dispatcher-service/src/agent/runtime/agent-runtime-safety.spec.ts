/* eslint-disable @typescript-eslint/require-await -- Offline query doubles. */
import type { DataSource } from 'typeorm';
import {
  createAgentBusinessRead,
  createAgentStorageSafetyCheck,
} from './agent-runtime-safety';
const flags = {
  type: 'postgres',
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
};
function fixture() {
  const identity = { database: 'fixture', username: 'reader' };
  const response = { ...identity, sessionUsername: 'reader', superuser: false };
  let writable = false;
  const query = jest.fn(async (sql: string): Promise<unknown> => {
    if (sql.includes('pg_roles')) return [response];
    if (sql.includes('has_table_privilege')) return [{ writable }];
    if (sql.includes('bool_and')) return [{ ready: true }];
    if (sql.includes('relkind')) return [{ ready: true }];
    return [];
  });
  const source = {
    options: flags,
    query,
    transaction: jest.fn(
      (operation: (manager: { query: typeof query }) => Promise<unknown>) =>
        operation({ query }),
    ),
  };
  return {
    identity,
    response,
    query,
    source: source as unknown as DataSource,
    setWritable: () => {
      writable = true;
    },
  };
}
describe('runtime safety offline', () => {
  it('rejects missing immutable decision guards before host activation', async () => {
    const f = fixture();
    const base = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql) =>
      sql.includes('relkind') ? [{ ready: false }] : base(sql),
    );
    await expect(
      createAgentStorageSafetyCheck(f.source, f.identity)(),
    ).rejects.toThrow('AGENT_STORAGE_GUARDS_MISSING');
  });
  it('does no IO during construction and bounds producer SELECT in a read-only transaction', async () => {
    const f = fixture();
    const read = createAgentBusinessRead(f.source, f.identity, 100);
    expect(f.query).not.toHaveBeenCalled();
    await read(
      'SELECT payload FROM public.stop_status_event_outbox WHERE aggregate_id=$1',
      ['fixture'],
    );
    expect(f.query.mock.calls[0][0]).toBe('SET TRANSACTION READ ONLY');
    expect(f.query.mock.calls.map(([sql]) => sql)).toContain(
      "SET LOCAL statement_timeout = '100ms'",
    );
  });
  it.each(['username', 'sessionUsername', 'database'] as const)(
    'rejects identity mismatch in %s before data read',
    async (field) => {
      const f = fixture();
      f.response[field] = 'other';
      await expect(
        createAgentBusinessRead(
          f.source,
          f.identity,
          100,
        )('SELECT payload', []),
      ).rejects.toThrow('AGENT_RUNTIME_IDENTITY_UNSAFE');
      expect(f.query.mock.calls.map(([sql]) => sql)).not.toContain(
        'SELECT payload',
      );
    },
  );
  it('rejects a writable producer role before data read', async () => {
    const f = fixture();
    f.setWritable();
    await expect(
      createAgentBusinessRead(f.source, f.identity, 100)('SELECT payload', []),
    ).rejects.toThrow('AGENT_PRODUCER_ROLE_WRITABLE');
  });
  it('rejects a superuser storage identity', async () => {
    const f = fixture();
    f.response.superuser = true;
    await expect(
      createAgentStorageSafetyCheck(f.source, f.identity)(),
    ).rejects.toThrow('AGENT_RUNTIME_IDENTITY_UNSAFE');
  });
  it('rejects unsafe DataSource and non-SELECT requests without IO', async () => {
    const f = fixture();
    expect(() =>
      createAgentStorageSafetyCheck(
        { options: { ...flags, synchronize: true } } as unknown as DataSource,
        f.identity,
      ),
    ).toThrow('AGENT_RUNTIME_DATASOURCE_UNSAFE');
    await expect(
      createAgentBusinessRead(
        f.source,
        f.identity,
        100,
      )('DELETE FROM manifests', []),
    ).rejects.toThrow('AGENT_READ_SQL_INVALID');
    expect(f.query).not.toHaveBeenCalled();
  });
});
