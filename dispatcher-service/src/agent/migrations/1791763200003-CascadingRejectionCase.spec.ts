import { DataSource } from 'typeorm';
import { AgentAuditLog } from '../entities/agent-audit-log.entity';
import { AgentCase } from '../entities/agent-case.entity';
import { AgentRun } from '../entities/agent-run.entity';
import {
  CASCADING_AUDIT_CASE_CHECK,
  CASCADING_KIND_CHECK,
  CASCADING_SOURCE_IDENTITY_CHECK,
  CascadingRejectionCase1791763200003,
} from './1791763200003-CascadingRejectionCase';
import {
  SPLIT_AUDIT_CASE_CHECK,
  SPLIT_KIND_CHECK,
  SPLIT_SOURCE_IDENTITY_CHECK,
} from './1791763200004-AgentMultiVehicleSplitSchema';

const normalized = (sql: string) => sql.replace(/\s+/g, ' ').trim();

function fixture(transactionActive = true, safe = true) {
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
  });
  const query = jest
    .fn<Promise<unknown>, [string, unknown[]?]>()
    .mockResolvedValue([{ safe }]);
  Object.defineProperty(runner, 'query', { value: query });
  return { runner, query };
}

class OfflineMetadataSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}

describe('CascadingRejectionCase offline DDL (spec T15)', () => {
  const migration = new CascadingRejectionCase1791763200003();

  it('has a consistent migration identity', () => {
    expect(migration.name).toBe('CascadingRejectionCase1791763200003');
    expect(migration.constructor.name).toBe(migration.name);
  });

  it('requires a caller-owned transaction before any SQL', async () => {
    const { runner, query } = fixture(false);
    await expect(migration.up(runner)).rejects.toThrow(
      'AGENT_CASCADING_TRANSACTION_REQUIRED',
    );
    await expect(migration.down(runner)).rejects.toThrow(
      'AGENT_CASCADING_TRANSACTION_REQUIRED',
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('adds a nullable warning reference, widened CHECKs and one partial unique index', async () => {
    const { runner, query } = fixture();
    await migration.up(runner);
    const sql = query.mock.calls.map(([text]) => normalized(text));
    expect(sql).toContain(
      'LOCK TABLE public.agent_cases, public.agent_audit_log IN ACCESS EXCLUSIVE MODE',
    );
    expect(sql).toContain(
      'ALTER TABLE public.agent_cases ADD COLUMN source_warning_id uuid NULL',
    );
    expect(sql).toContain(
      "CREATE UNIQUE INDEX uq_agent_cases_cascading_warning ON public.agent_cases (source_warning_id) WHERE case_kind = 'CASCADING_REJECTION'",
    );
    expect(sql.join('\n')).not.toMatch(/DEFAULT|UPDATE |DELETE |INSERT /);
  });

  // AgentMultiVehicleSplitSchema1791763200004 rewrites these CHECKs again, so the
  // current entity matches its frozen DDL; 0003's own DDL is asserted below.
  it('matches the current AgentCase entity metadata', async () => {
    const source = new OfflineMetadataSource({
      type: 'postgres',
      entities: [AgentCase],
    });
    await source.buildOffline();
    const meta = source.getMetadata(AgentCase);
    const column = meta.columns.find(
      (entry) => entry.databaseName === 'source_warning_id',
    )!;
    expect(column.type).toBe('uuid');
    expect(column.isNullable).toBe(true);
    const checks = new Map(
      meta.checks.map((check) => [check.name, normalized(check.expression)]),
    );
    expect(checks.get('ck_agent_cases_kind')).toBe(
      normalized(SPLIT_KIND_CHECK),
    );
    expect(checks.get('ck_agent_cases_source_identity')).toBe(
      normalized(SPLIT_SOURCE_IDENTITY_CHECK),
    );
    expect(normalized(SPLIT_KIND_CHECK)).toContain("'CASCADING_REJECTION'");
    expect(normalized(CASCADING_KIND_CHECK)).not.toContain(
      "'MULTI_VEHICLE_SPLIT'",
    );
    const index = meta.indices.find(
      (entry) => entry.name === 'uq_agent_cases_cascading_warning',
    )!;
    expect(index.isUnique).toBe(true);
    expect(index.where).toBe('"case_kind" = \'CASCADING_REJECTION\'');
  });

  it('widens the CASE_REGISTERED audit payload CHECK to the new kind', async () => {
    const source = new OfflineMetadataSource({
      type: 'postgres',
      entities: [AgentAuditLog, AgentCase, AgentRun],
    });
    await source.buildOffline();
    const check = source
      .getMetadata(AgentAuditLog)
      .checks.find(
        (entry) => entry.name === 'ck_agent_audit_log_case_details',
      )!;
    expect(normalized(check.expression)).toBe(
      normalized(SPLIT_AUDIT_CASE_CHECK),
    );
    expect(normalized(CASCADING_AUDIT_CASE_CHECK)).toContain(
      "'CASCADING_REJECTION'",
    );
  });

  it('keeps the exhausted and synthetic identity rules exclusive of a warning id', () => {
    const text = normalized(CASCADING_SOURCE_IDENTITY_CHECK);
    expect(text).toContain(
      `"case_kind" = 'REDISPATCH_EXHAUSTED' AND "source_manifest_id" IS NOT NULL AND "source_warning_id" IS NULL`,
    );
    expect(text).toContain(
      `"case_kind" = 'SYNTHETIC' AND "source_manifest_id" IS NULL AND "source_warning_id" IS NULL`,
    );
    expect(text).toContain(
      `"episode_key" = 'cascading-rejection:' || "source_warning_id"::text`,
    );
  });

  it('refuses down while any cascading case remains', async () => {
    const { runner, query } = fixture(true, false);
    await expect(migration.down(runner)).rejects.toThrow(
      'AGENT_CASCADING_DOWN_NONEMPTY',
    );
    expect(query.mock.calls.some(([sql]) => sql.includes('DROP COLUMN'))).toBe(
      false,
    );
  });

  it('restores the legacy constraints on an empty down', async () => {
    const { runner, query } = fixture();
    await migration.down(runner);
    const sql = query.mock.calls.map(([text]) => normalized(text));
    expect(sql.at(-1)).toBe(
      'ALTER TABLE public.agent_cases DROP COLUMN source_warning_id RESTRICT',
    );
    expect(sql.join('\n')).not.toContain('CASCADING_REJECTION\')"');
  });
});
