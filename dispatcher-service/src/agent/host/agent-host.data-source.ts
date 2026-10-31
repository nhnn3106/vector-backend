import { DataSource } from 'typeorm';
import type { AgentConnection } from './agent-host.config';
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
import { AgentDecision } from '../entities/agent-decision.entity';
import { AgentFoundationSchema1791763200000 } from '../migrations/1791763200000-AgentFoundationSchema';
import { AgentFoundationIntegrity1791763200001 } from '../migrations/1791763200001-AgentFoundationIntegrity';
import { AgentDecisionStorage1791763200002 } from '../migrations/1791763200002-AgentDecisionStorage';
import { CascadingRejectionCase1791763200003 } from '../migrations/1791763200003-CascadingRejectionCase';
import { AgentMultiVehicleSplitSchema1791763200004 } from '../migrations/1791763200004-AgentMultiVehicleSplitSchema';

/** Runtime-only connection factory; constructing never initializes or migrates. */
export function createAgentHostDataSource(
  target: AgentConnection,
  kind: 'storage' | 'producer',
) {
  return new DataSource({
    type: 'postgres',
    host: target.host,
    port: target.port,
    database: target.database,
    username: target.username,
    password: target.password,
    ssl: target.ssl ? { rejectUnauthorized: true } : false,
    entities:
      kind === 'storage'
        ? [
            AgentCase,
            AgentRun,
            AgentEvidence,
            AgentBudgetDay,
            AgentBudgetReservation,
            AgentModelAttempt,
            AgentWorkerControl,
            AgentAdmissionReceipt,
            AgentRetentionHold,
            AgentAuditLog,
            AgentDecision,
          ]
        : [],
    migrations:
      kind === 'storage'
        ? [
            AgentFoundationSchema1791763200000,
            AgentFoundationIntegrity1791763200001,
            AgentDecisionStorage1791763200002,
            CascadingRejectionCase1791763200003,
            AgentMultiVehicleSplitSchema1791763200004,
          ]
        : [],
    migrationsTableName: 'agent_migrations',
    subscribers: [],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
    connectTimeoutMS: 3000,
    extra: {
      max: kind === 'storage' ? 3 : 4,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 30000,
      statement_timeout: 3000,
      lock_timeout: 3000,
      application_name: `dispatcher-agent-${kind}`,
      options:
        kind === 'producer' ? '-c default_transaction_read_only=on' : undefined,
    },
  });
}
