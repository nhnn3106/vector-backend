import { DataSource } from 'typeorm';
import { z } from 'zod';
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

const targetSchema = z.strictObject({
  host: z.literal('127.0.0.1'),
  port: z.number().int().min(1024).max(65535),
  database: z.string().regex(/^agent_[a-f0-9]{24}$/),
  username: z.string().regex(/^agent_[a-f0-9]{24}$/),
  password: z.string().regex(/^[a-f0-9]{64}$/),
});

/** Tooling-only factory. The target and permit are bound by the owned harness. */
export function createAgentDataSource(
  target: unknown,
  permit: unknown,
): DataSource {
  // Offline tooling only. A production build has no harness module and therefore
  // cannot mint or consume this test-owned connection authority.
  const owner =
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('../../../test/agent-postgres/docker-engine-adapter') as {
      isOwnedAgentDataSourceTarget(target: unknown, permit: unknown): boolean;
    };
  if (!owner.isOwnedAgentDataSourceTarget(target, permit))
    throw new Error('AGENT_DATA_SOURCE_TARGET_UNAUTHORIZED');
  const parsed = targetSchema.parse(target);
  return new DataSource({
    type: 'postgres',
    host: parsed.host,
    port: parsed.port,
    database: parsed.database,
    username: parsed.username,
    password: parsed.password,
    entities: [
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
    ],
    migrations: [
      AgentFoundationSchema1791763200000,
      AgentFoundationIntegrity1791763200001,
    ],
    migrationsTableName: 'agent_migrations',
    subscribers: [],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
    extra: { max: 1, connectionTimeoutMillis: 3000 },
  });
}
