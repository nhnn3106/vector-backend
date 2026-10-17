import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AgentCase } from './agent-case.entity';
import { AgentRun } from './agent-run.entity';
import {
  AGENT_AUDIT_DETAIL_KEYS,
  AGENT_AUDIT_SCALAR_CHECKS,
  AgentAuditLog,
} from './agent-audit-log.entity';

class OfflineAuditSource extends DataSource {
  async buildOffline(): Promise<void> {
    await this.buildMetadatas();
  }
}
describe('AgentAuditLog offline metadata', () => {
  let source: OfflineAuditSource;
  let connect: jest.SpyInstance;
  beforeAll(async () => {
    source = new OfflineAuditSource({
      type: 'postgres',
      entities: [AgentCase, AgentRun, AgentAuditLog],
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
  it('never connects, initializes, runs migrations or subscribers', () => {
    expect(source.isInitialized).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(source.migrations).toEqual([]);
    expect(source.subscribers).toEqual([]);
  });
  it('has a named UUID PK without auto generation or VersionColumn', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.tableName).toBe('agent_audit_log');
    expect(meta.primaryColumns).toHaveLength(1);
    expect(meta.primaryColumns[0]).toMatchObject({
      type: 'uuid',
      primaryKeyConstraintName: 'pk_agent_audit_log',
      isGenerated: false,
    });
    expect(meta.versionColumn).toBeUndefined();
  });
  it('uses required Case and optional composite Run FKs with RESTRICT', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.foreignKeys).toHaveLength(2);
    expect(meta.findColumnWithPropertyName('caseId')?.isNullable).toBe(false);
    expect(meta.findColumnWithPropertyName('runId')?.isNullable).toBe(true);
    expect(
      meta.foreignKeys.find((key) => key.name === 'fk_agent_audit_log_case'),
    ).toMatchObject({
      onDelete: 'RESTRICT',
      referencedEntityMetadata: source.getMetadata(AgentCase),
    });
    const fk = meta.foreignKeys.find(
      (key) => key.name === 'fk_agent_audit_log_case_run',
    )!;
    expect(fk.onDelete).toBe('RESTRICT');
    expect(fk.referencedEntityMetadata).toBe(source.getMetadata(AgentRun));
    expect(
      fk.columns
        .map((column, index) => [
          column.databaseName,
          fk.referencedColumns[index].databaseName,
        ])
        .sort(),
    ).toEqual([
      ['case_id', 'case_id'],
      ['run_id', 'id'],
    ]);
    expect(
      source
        .getMetadata(AgentRun)
        .uniques.find((unique) => unique.name === 'uq_agent_runs_case_id')
        ?.columns.map((column) => column.databaseName),
    ).toEqual(['case_id', 'id']);
    expect(
      meta.columns.filter((column) => column.databaseName === 'case_id'),
    ).toHaveLength(1);
    for (const relation of meta.relations)
      expect(relation).toMatchObject({
        isEager: false,
        isCascadeInsert: false,
        isCascadeUpdate: false,
        isCascadeRemove: false,
      });
  });
  it('has fifteen named checks and guards JSONB UNKNOWN explicitly', () => {
    const checks = source.getMetadata(AgentAuditLog).checks;
    expect(checks.map((check) => check.name).sort()).toEqual(
      [
        'ck_agent_audit_log_version',
        'ck_agent_audit_log_event',
        'ck_agent_audit_log_actor',
        'ck_agent_audit_log_clock',
        'ck_agent_audit_log_details',
        'ck_agent_audit_log_details_bytes',
        'ck_agent_audit_log_run_scope',
        ...Object.keys(AGENT_AUDIT_SCALAR_CHECKS),
      ].sort(),
    );
    expect(
      checks.find((check) => check.name === 'ck_agent_audit_log_details')
        ?.expression,
    ).toContain('IS TRUE');
    expect(
      checks.find((check) => check.name.endsWith('_clock'))?.expression,
    ).toContain(`"occurred_at" + interval '2160 hours'`);
    expect(
      checks.find((check) => check.name.endsWith('_details_bytes'))?.expression,
    ).toContain('convert_to("details"::text, \'UTF8\')');
  });
  it.each(Object.keys(AGENT_AUDIT_DETAIL_KEYS))(
    'declares exact detail key whitelist for %s',
    (code) => {
      const checks = source.getMetadata(AgentAuditLog).checks;
      const shape = checks.find(
        (check) => check.name === 'ck_agent_audit_log_details',
      )!.expression;
      expect(shape).toContain(`"event_code" = '${code}'`);
      for (const key of AGENT_AUDIT_DETAIL_KEYS[
        code as keyof typeof AGENT_AUDIT_DETAIL_KEYS
      ])
        expect(shape).toContain(`'${key}'`);
      expect(shape).toContain("= '{}'::jsonb");
    },
  );
  const eventChecks = [
    ['ck_agent_audit_log_retention_details', 'RETENTION_ACTION'],
    ['ck_agent_audit_log_case_details', 'CASE_REGISTERED'],
    ['ck_agent_audit_log_admission_details', 'RUN_ADMITTED'],
    ['ck_agent_audit_log_state_details', 'RUN_STATE_CHANGED'],
    ['ck_agent_audit_log_budget_details', 'BUDGET_RESERVED'],
    ['ck_agent_audit_log_model_details', 'MODEL_ATTEMPT_RECORDED'],
    ['ck_agent_audit_log_hold_details', 'RETENTION_HOLD_CHANGED'],
    ['ck_agent_audit_log_replay_details', 'ADMISSION_REPLAY'],
  ] as const;
  it.each(eventChecks)(
    '%s has explicit event bypass and fail-closed mandatory shape',
    (name, event) => {
      const expression = source
        .getMetadata(AgentAuditLog)
        .checks.find((check) => check.name === name)!.expression;
      expect(expression).toBe(AGENT_AUDIT_SCALAR_CHECKS[name]);
      expect(
        expression.startsWith(
          `(CASE WHEN "event_code" <> '${event}' THEN TRUE ELSE`,
        ),
      ).toBe(true);
      expect(expression.endsWith('IS TRUE ELSE FALSE END END) IS TRUE')).toBe(
        true,
      );
      expect(expression).toContain(
        'CASE WHEN jsonb_typeof("details") = \'object\' THEN',
      );
      expect(expression).toContain('"details" ?& ARRAY[');
      expect(expression).toContain("= '{}'::jsonb");
      for (const key of AGENT_AUDIT_DETAIL_KEYS[event])
        expect(expression).toContain(`'${key}'`);
      expect(expression).not.toMatch(/::(int|integer|bigint|uuid|date)\b/);
    },
  );
  it('numeric conversions are CASE-guarded and successful usage remains optional', () => {
    const expression =
      AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_model_details;
    const casts = [
      ...expression.matchAll(/\("details" ->> '([^']+)'\)::numeric/g),
    ];
    expect(casts.length).toBeGreaterThan(0);
    for (const [, key] of casts) {
      const safeCast = `(CASE WHEN jsonb_typeof(("details" -> '${key}')) = 'number' THEN ("details" ->> '${key}')::numeric ELSE NULL END)`;
      expect(
        expression.split(`("details" ->> '${key}')::numeric`).length - 1,
      ).toBe(expression.split(safeCast).length - 1);
    }
    for (const key of [
      'inputTokens',
      'outputTokens',
      'totalTokens',
      'actualModel',
      'actualProvider',
      'costUsd',
    ])
      expect(expression).toContain(`("details" -> '${key}') = 'null'::jsonb`);
    expect(expression).toContain('trunc(');
    expect(expression).toContain('BETWEEN 0 AND 2000000');
    expect(expression).toContain('COST_POLICY_VIOLATION');
    expect(expression).not.toContain('RETENTION_ACTION');
  });
  it.each([
    ['generation', '0', true],
    ['generation', '9007199254740991', true],
    ['generation', '01', false],
    ['generation', '-1', false],
    ['generation', '1.0', false],
    ['utcDay', '2000-02-29', true],
    ['utcDay', '0000-02-29', true],
    ['utcDay', '1900-02-29', false],
    ['utcDay', '2026-02-29', false],
    ['utcDay', '2026-04-31', false],
    ['utcDay', '2026-1-01', false],
    ['receiptId', 'ffffffff-ffff-ffff-ffff-ffffffffffff', true],
    ['receiptId', '00000000-0000-0000-0000-000000000000', true],
    ['receiptId', '11111111-1111-4111-8111-111111111111', true],
    ['receiptId', '11111111111141118111111111111111', false],
    ['receiptId', '11111111-1111-9111-8111-111111111111', false],
    ['costUsd', '99999999.999999999999', true],
    ['costUsd', '100000000', false],
    ['costUsd', '0.0000000000001', false],
    ['costUsd', '1e-12', false],
  ])(
    'offline lexical guard for %s=%s is %s; not PostgreSQL execution',
    (key, input, valid) => {
      const expression = Object.values(AGENT_AUDIT_SCALAR_CHECKS).join('\n');
      const pattern = new RegExp(
        `\\("details" ->> '${key}'\\) ~ '([^']+)'`,
      ).exec(expression)![1];
      expect(new RegExp(pattern).test(input)).toBe(valid);
      expect(expression).toContain(
        `jsonb_typeof(("details" -> '${key}')) = 'string'`,
      );
    },
  );
  it('guards bounded generation conversion inside lexical CASE, not an AND cast', () => {
    const expression =
      AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_admission_details;
    expect(expression).toMatch(/CASE WHEN .*generation.*THEN/s);
    expect(expression).toContain(
      'THEN ("details" ->> \'generation\')::numeric <= 9007199254740991 ELSE FALSE END',
    );
    expect(expression.match(/::numeric/g)).toHaveLength(1);
    expect(Object.keys(AGENT_AUDIT_DETAIL_KEYS)).toHaveLength(8);
    expect(Object.keys(AGENT_AUDIT_SCALAR_CHECKS)).toHaveLength(8);
  });
  it('declares explicit case-only events and nullable run semantics', () => {
    const expression = source
      .getMetadata(AgentAuditLog)
      .checks.find((check) => check.name.endsWith('_run_scope'))!.expression;
    expect(expression).toContain('"run_id" IS NULL');
    expect(expression).toContain('"run_id" IS NOT NULL');
    expect(expression).toContain("'ADMISSION_REPLAY'");
  });
  it('keeps bounded pseudonym and explicitly selected JSONB details', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.findColumnWithPropertyName('actorRef')).toMatchObject({
      type: 'varchar',
      length: '70',
      isNullable: false,
    });
    expect(meta.findColumnWithPropertyName('details')).toMatchObject({
      type: 'jsonb',
      isSelect: false,
      isNullable: false,
    });
  });
  it.each(['occurredAt', 'createdAt', 'historyExpiresAt'])(
    'maps %s as immutable timestamptz(3)',
    (name) => {
      expect(
        source.getMetadata(AgentAuditLog).findColumnWithPropertyName(name),
      ).toMatchObject({ type: 'timestamptz', precision: 3, isUpdate: false });
    },
  );
  it('declares case/event/time, partial run/time and expiry lookup indexes', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(
      meta.indices
        .map((index) => [
          index.name,
          index.columns.map((column) => column.databaseName),
        ])
        .sort(),
    ).toEqual([
      [
        'idx_agent_audit_log_case_event',
        ['case_id', 'event_code', 'occurred_at'],
      ],
      ['idx_agent_audit_log_history', ['history_expires_at']],
      ['idx_agent_audit_log_run', ['run_id', 'occurred_at']],
    ]);
    expect(
      meta.indices.find((index) => index.name.endsWith('_run'))?.where,
    ).toBe('"run_id" IS NOT NULL');
  });
  it('has no write hooks, defaults or mutable columns, without claiming SQL immutability', () => {
    const meta = source.getMetadata(AgentAuditLog);
    expect(meta.listeners).toEqual([]);
    for (const column of meta.columns) {
      expect(column.default).toBeUndefined();
      expect(column.isUpdate).toBe(false);
    }
    expect(meta.columns.map((column) => column.databaseName).sort()).toEqual(
      [
        'id',
        'schema_version',
        'case_id',
        'run_id',
        'event_code',
        'actor_ref',
        'details',
        'occurred_at',
        'created_at',
        'history_expires_at',
      ].sort(),
    );
  });
});

describe('G3 retention SQL declarations (offline, not SQL execution)', () => {
  const expression =
    AGENT_AUDIT_SCALAR_CHECKS.ck_agent_audit_log_retention_details;
  it('binds operation identity to the case-only audit UUID without target FKs', () => {
    expect(expression).toContain(
      'lower(("details" ->> \'operationId\')) = "id"::text',
    );
    expect(expression).toContain('"case_id" IS NOT NULL AND "run_id" IS NULL');
    expect(expression).not.toMatch(/::uuid/);
    expect(AGENT_AUDIT_DETAIL_KEYS.RETENTION_ACTION).toEqual([
      'operationId',
      'action',
      'target',
      'evidenceCount',
      'attemptCount',
      'deletedRowCount',
    ]);
  });
  it.each(['evidenceCount', 'attemptCount', 'deletedRowCount'])(
    'guards every %s cast and declares integer bounds',
    (key) => {
      const cast = `("details" ->> '${key}')::numeric`;
      const guarded = `(CASE WHEN jsonb_typeof(("details" -> '${key}')) = 'number' THEN ${cast} ELSE NULL END)`;
      expect(expression.split(cast).length - 1).toBe(
        expression.split(guarded).length - 1,
      );
      expect(expression).toContain(`${guarded} BETWEEN 0 AND 1000`);
      expect(expression).toContain(`trunc(${guarded})`);
      expect(expression).toContain(`${guarded} > 0`);
      expect(expression).toContain(`${guarded} = 0`);
    },
  );
  it('declares only the approved three action/target branches', () => {
    for (const value of [
      'CONTENT_PURGE',
      'HISTORY_DELETE',
      'EVIDENCE',
      'MODEL_INPUT',
      'RUN_HISTORY',
    ])
      expect(expression).toContain(`'${value}'`);
    expect(expression).toContain(
      `("details" ->> 'action') = 'HISTORY_DELETE' AND ("details" ->> 'target') = 'RUN_HISTORY'`,
    );
    expect(expression).toContain(`("details" ->> 'target') = 'EVIDENCE'`);
    expect(expression).toContain(`("details" ->> 'target') = 'MODEL_INPUT'`);
  });
});
