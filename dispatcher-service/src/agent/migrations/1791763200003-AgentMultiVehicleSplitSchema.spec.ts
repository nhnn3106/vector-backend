import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AgentMultiVehicleSplitSchema1791763200003 } from './1791763200003-AgentMultiVehicleSplitSchema';
import { AgentCase } from '../entities/agent-case.entity';

const normalized = (sql: string) =>
  sql
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();

class OfflineMetadataSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}

function runner(rows: unknown = [{ safe: true }]) {
  const source = new DataSource({
    type: 'postgres',
    entities: [],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
  });
  const queryRunner = source.createQueryRunner();
  Object.defineProperty(queryRunner, 'isTransactionActive', { value: true });
  const query = jest
    .fn<Promise<unknown>, [string, unknown[]?]>()
    .mockResolvedValue(rows);
  Object.defineProperty(queryRunner, 'query', { value: query });
  return { queryRunner, query };
}

describe('AgentMultiVehicleSplitSchema offline DDL parity', () => {
  const migration = new AgentMultiVehicleSplitSchema1791763200003();
  let meta: ReturnType<OfflineMetadataSource['getMetadata']>;
  let queries: string[];

  beforeAll(async () => {
    const source = new OfflineMetadataSource({
      type: 'postgres',
      entities: [AgentCase],
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
    });
    jest
      .spyOn(source.driver, 'connect')
      .mockRejectedValue(new Error('Offline only'));
    await source.buildOffline();
    meta = source.getMetadata(AgentCase);
    const f = runner();
    await migration.up(f.queryRunner);
    queries = f.query.mock.calls.map(([sql]) => normalized(sql));
  });

  it('adds source_order_id as nullable uuid', () => {
    const column = meta.findColumnWithPropertyName('sourceOrderId')!;
    expect(column).toMatchObject({ type: 'uuid', isNullable: true });
    expect(queries).toContain(
      'ALTER TABLE public.agent_cases ADD COLUMN source_order_id uuid',
    );
  });

  it('adds source_shipment_unit_ids as a nullable uuid array', () => {
    const column = meta.findColumnWithPropertyName('sourceShipmentUnitIds')!;
    expect(column).toMatchObject({ type: 'uuid', isArray: true, isNullable: true });
    expect(queries).toContain(
      'ALTER TABLE public.agent_cases ADD COLUMN source_shipment_unit_ids uuid[]',
    );
  });

  it('is registered with the Agent storage migrations', () => {
    const { createAgentHostDataSource } = jest.requireActual(
      '../host/agent-host.data-source',
    );
    const source = createAgentHostDataSource(
      { host: 'h', port: 5432, database: 'd', username: 'u', password: 'p', ssl: false },
      'storage',
    );
    expect(
      (source.options.migrations as Function[]).map((m) => m.name),
    ).toContain('AgentMultiVehicleSplitSchema1791763200003');
  });

  it.each(['ck_agent_cases_kind', 'ck_agent_cases_source_identity'])(
    'rewrites %s to match the entity expression',
    (name) => {
      const check = meta.checks.find((c) => c.name === name)!;
      expect(queries).toContain(
        normalized(
          `ALTER TABLE public.agent_cases ADD CONSTRAINT ${name} CHECK (${check.expression})`,
        ),
      );
    },
  );

  it('creates the partial unique split-order index from the entity', () => {
    const index = meta.indices.find(
      (i) => i.name === 'uq_agent_cases_split_order',
    )!;
    expect(index.isUnique).toBe(true);
    expect(queries).toContain(
      normalized(
        `CREATE UNIQUE INDEX uq_agent_cases_split_order ON public.agent_cases(source_order_id) WHERE ${index.where}`,
      ),
    );
  });

  it('refuses down while MULTI_VEHICLE_SPLIT cases exist', async () => {
    const f = runner([{ safe: false }]);
    await expect(migration.down(f.queryRunner)).rejects.toThrow(
      'AGENT_MULTI_VEHICLE_SPLIT_DOWN_NONEMPTY',
    );
  });
});
