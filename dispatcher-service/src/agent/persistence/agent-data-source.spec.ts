import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgentDataSource } from './agent-data-source';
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
import { AgentFoundationSchema1791763200000 } from '../migrations/1791763200000-AgentFoundationSchema';
import { AgentFoundationIntegrity1791763200001 } from '../migrations/1791763200001-AgentFoundationIntegrity';

jest.mock('../../../test/agent-postgres/docker-engine-adapter', () => ({
  isOwnedAgentDataSourceTarget: jest.fn(() => false),
}));

const owner = jest.requireMock<{
  isOwnedAgentDataSourceTarget: jest.Mock<boolean, [unknown, unknown]>;
}>('../../../test/agent-postgres/docker-engine-adapter');
const target = Object.freeze({
  host: '127.0.0.1',
  port: 49152,
  database: `agent_${'a'.repeat(24)}`,
  username: `agent_${'b'.repeat(24)}`,
  password: 'c'.repeat(64),
});
const permit = Object.freeze({});

describe('explicit Agent DataSource factory (offline)', () => {
  beforeEach(() => owner.isOwnedAgentDataSourceTarget.mockReturnValue(false));

  it('fails before constructing for a missing or forged target permit', () => {
    expect(() => createAgentDataSource(target, undefined)).toThrow(
      'AGENT_DATA_SOURCE_TARGET_UNAUTHORIZED',
    );
    expect(() => createAgentDataSource({ ...target }, permit)).toThrow(
      'AGENT_DATA_SOURCE_TARGET_UNAUTHORIZED',
    );
  });

  it('uses exactly ten Agent entities, two migrations and disabled initialization flags', () => {
    owner.isOwnedAgentDataSourceTarget.mockReturnValue(true);
    const source = createAgentDataSource(target, permit);
    expect(source.isInitialized).toBe(false);
    expect(source.options).toMatchObject({
      type: 'postgres',
      host: target.host,
      port: target.port,
      database: target.database,
      username: target.username,
      password: target.password,
      migrationsTableName: 'agent_migrations',
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      logging: false,
      subscribers: [],
    });
    expect(source.options.entities).toEqual([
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
    ]);
    expect(source.options.migrations).toEqual([
      AgentFoundationSchema1791763200000,
      AgentFoundationIntegrity1791763200001,
    ]);
  });

  it('rejects unknown fields and unsafe target identities even after a mocked owner approval', () => {
    owner.isOwnedAgentDataSourceTarget.mockReturnValue(true);
    for (const invalid of [
      { ...target, synchronize: true },
      { ...target, host: 'localhost' },
      { ...target, database: 'business' },
      { ...target, port: 80 },
      { ...target, password: 'short' },
    ])
      expect(() => createAgentDataSource(invalid, permit)).toThrow();
  });

  it('imports no AppModule, business DataSource or environment loader', () => {
    const source = readFileSync(
      join(__dirname, 'agent-data-source.ts'),
      'utf8',
    );
    expect(source).not.toMatch(
      /AppModule|app\.module|dotenv|process\.env|DATABASE_URL|autoLoadEntities|\.initialize\(|runMigrations\(/,
    );
  });
});
