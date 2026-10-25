import type { DataSource, DataSourceOptions } from 'typeorm';
import { bootstrapDataSource } from './fresh-db-bootstrap';

describe('bootstrapDataSource (fresh-db-bootstrap)', () => {
  const options = { type: 'postgres' } as DataSourceOptions;

  function fakeDataSource(
    runMigrations: () => Promise<unknown> = () => Promise.resolve([]),
  ) {
    const calls: string[] = [];
    const record = (name: string) => () => {
      calls.push(name);
      return Promise.resolve();
    };
    const ds = {
      initialize: jest.fn(record('initialize')),
      synchronize: jest.fn(record('synchronize')),
      runMigrations: jest.fn(() => {
        calls.push('runMigrations');
        return runMigrations();
      }),
      destroy: jest.fn().mockResolvedValue(undefined),
    };
    return { ds: ds as unknown as DataSource, raw: ds, calls };
  }

  it('synchronizes before running migrations and disables built-in ordering', async () => {
    const { ds, calls } = fakeDataSource();
    const factory = jest.fn().mockReturnValue(ds);
    await bootstrapDataSource(options, true, factory);
    expect(calls).toEqual(['initialize', 'synchronize', 'runMigrations']);
    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({ synchronize: false, migrationsRun: false }),
    );
  });

  it('skips synchronize when disabled', async () => {
    const { ds, calls } = fakeDataSource();
    await bootstrapDataSource(options, false, () => ds);
    expect(calls).toEqual(['initialize', 'runMigrations']);
  });

  it('destroys the data source and rethrows when migrations fail', async () => {
    const failure = new Error('relation "manifests" does not exist');
    const { ds, raw } = fakeDataSource(() => Promise.reject(failure));
    await expect(bootstrapDataSource(options, true, () => ds)).rejects.toBe(
      failure,
    );
    expect(raw.destroy).toHaveBeenCalled();
  });
});
