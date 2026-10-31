import { DataSource, type DataSourceOptions } from 'typeorm';

/**
 * TypeORM runs `migrationsRun` before `synchronize`, but our migrations
 * reference entity tables (e.g. `manifests`) that only synchronize creates.
 * Initialise without either, then synchronize first and migrate second so an
 * empty database boots without manual steps.
 */
export async function bootstrapDataSource(
  options: DataSourceOptions,
  synchronizeSchema: boolean,
  createDataSource: (opts: DataSourceOptions) => DataSource = (opts) =>
    new DataSource(opts),
): Promise<DataSource> {
  const dataSource = createDataSource({
    ...options,
    synchronize: false,
    migrationsRun: false,
  });
  await dataSource.initialize();
  try {
    if (synchronizeSchema) await dataSource.synchronize();
    await dataSource.runMigrations();
    return dataSource;
  } catch (error) {
    await dataSource.destroy().catch(() => undefined);
    throw error;
  }
}
