import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AgentConfigSchema, type AgentConfig } from '../agent-config';
import {
  RedispatchExhaustedEventSchema,
  redispatchEpisodeKey,
} from '../contracts/agent-events';
import { UuidSchema } from '../contracts/agent.schemas';
import { AgentCase } from '../entities/agent-case.entity';
import { AgentRun } from '../entities/agent-run.entity';
import { AgentAuditLog } from '../entities/agent-audit-log.entity';
import { AgentAdmissionReceipt } from '../entities/agent-admission-receipt.entity';
import {
  agentRunFromSnapshot,
  agentRunToSnapshot,
} from './agent-persistence-mappers';
import {
  agentAuditLogFromSnapshot,
  pseudonymousAgentAuditActor,
} from './agent-audit-log.mapper';
import {
  agentAdmissionReceiptFromSnapshot,
  hashAgentAdmissionIdentity,
} from './agent-admission-receipt.mapper';

const systemId = '00000000-0000-4000-8000-000000000001';
const historyMs = 90 * 86400000;
export class AgentRunRepository {
  get readTimeoutMs(): number {
    return this.configuration.readTimeoutMs;
  }
  constructor(
    private readonly source: DataSource,
    private readonly configuration: AgentConfig,
  ) {
    AgentConfigSchema.parse(configuration);
    if (
      source.options.type !== 'postgres' ||
      source.options.synchronize !== false ||
      source.options.migrationsRun !== false ||
      source.options.dropSchema !== false ||
      source.options.installExtensions !== false
    )
      throw new Error('AGENT_RUNTIME_DATASOURCE_UNSAFE');
  }
  async readCase(caseIdInput: string) {
    const caseId = UuidSchema.parse(caseIdInput).toLowerCase();
    const agentCase = await this.source
      .getRepository(AgentCase)
      .findOneBy({ id: caseId });
    if (!agentCase) return null;
    const runs = await this.source
      .getRepository(AgentRun)
      .createQueryBuilder('run')
      .addSelect('run.configSnapshot')
      .where('run.caseId=:caseId', { caseId })
      .orderBy('run.generation', 'DESC')
      .take(10)
      .getMany();
    return {
      caseId: agentCase.id,
      caseKind: agentCase.caseKind,
      sourceManifestId: agentCase.sourceManifestId,
      state: agentCase.state,
      runs: runs.map(agentRunToSnapshot),
    };
  }
  private async now(manager: EntityManager): Promise<Date> {
    const rows = await manager.query<{ now: Date }[]>(
      'SELECT clock_timestamp()::timestamptz(3) AS now',
    );
    return rows[0].now;
  }
  private async audit(
    manager: EntityManager,
    caseId: string,
    runId: string | null,
    now: Date,
    eventCode: 'CASE_REGISTERED' | 'RUN_ADMITTED' | 'RUN_STATE_CHANGED',
    details: unknown,
  ) {
    await manager.getRepository(AgentAuditLog).save(
      agentAuditLogFromSnapshot(
        {
          id: randomUUID(),
          schemaVersion: 1,
          caseId,
          runId,
          eventCode,
          details,
          actorRef: pseudonymousAgentAuditActor({
            kind: 'SYSTEM',
            principalId: systemId,
          }),
          occurredAt: now.toISOString(),
          createdAt: now.toISOString(),
          historyExpiresAt: new Date(now.getTime() + historyMs).toISOString(),
        },
        runId ? { id: runId, caseId } : undefined,
      ),
    );
  }
  /** Input must first be attested against the trusted retained producer event. */
  async admit(input: unknown) {
    const event = RedispatchExhaustedEventSchema.parse(input);
    if (!this.configuration.enabled) throw new Error('AGENT_DISABLED');
    return this.source.transaction(async (manager) => {
      let now = await this.now(manager);
      const episode = redispatchEpisodeKey(event.manifestId.toLowerCase());
      const inserted = await manager.query<{ id: string }[]>(
        `INSERT INTO public.agent_cases
        (id,case_kind,source_manifest_id,episode_key,state,next_generation,created_at,updated_at)
        VALUES ($1,'REDISPATCH_EXHAUSTED',$2,$3,'OPEN',0,$4,$4) ON CONFLICT (episode_key) DO NOTHING RETURNING id`,
        [randomUUID(), event.manifestId, episode, now],
      );
      const agentCase = await manager
        .getRepository(AgentCase)
        .createQueryBuilder('c')
        .where('c.episodeKey=:episode', { episode })
        .setLock('pessimistic_write')
        .getOneOrFail();
      now = await this.now(manager);
      if (agentCase.state !== 'OPEN') throw new Error('AGENT_CASE_CLOSED');
      // One initial run per exhausted episode. Cursor survives history retention;
      // a missing retained run must not silently restart the same episode.
      const existing = await manager
        .getRepository(AgentRun)
        .createQueryBuilder('r')
        .addSelect('r.configSnapshot')
        .where('r.caseId=:id', { id: agentCase.id })
        .orderBy('r.generation', 'ASC')
        .getOne();
      if (existing)
        return { replayed: true, run: agentRunToSnapshot(existing) };
      if (agentCase.nextGeneration !== '0')
        throw new Error('AGENT_EPISODE_ALREADY_ADMITTED');
      const config = AgentConfigSchema.parse(this.configuration);
      const run = agentRunFromSnapshot(
        {
          schemaVersion: 1,
          policyVersion: 'retry-exhausted-mvp.v1',
          runId: randomUUID(),
          caseId: agentCase.id,
          generation: 0,
          trigger: 'PROACTIVE',
          status: 'QUEUED',
          phase: null,
          outcome: 'NONE',
          reasoningMode: 'DETERMINISTIC',
          infrastructureAttempts: 0,
          modelHttpAttempts: 0,
          toolExecutions: 0,
          leaseVersion: '0',
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          createdAt: now.toISOString(),
          executionStartedAt: null,
          runDeadlineAt: null,
          nextAttemptAt: null,
          finishedAt: null,
          errorCode: null,
        },
        {
          configSnapshot: config,
          workerFenceVersion: null,
          updatedAt: now.toISOString(),
        },
      );
      await manager.getRepository(AgentRun).insert(run);
      await manager.query(
        'UPDATE public.agent_cases SET next_generation=1,updated_at=$2 WHERE id=$1',
        [agentCase.id, now],
      );
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(config))
        .digest('hex');
      const identity = hashAgentAdmissionIdentity({
        operation: 'ADMIT_RUN',
        scope: { caseId: agentCase.id, principalId: systemId },
        idempotencyKey: episode,
        request: {
          trigger: 'PROACTIVE',
          analysisKind: 'INITIAL',
          policyVersion: run.policyVersion,
          configFingerprint: fingerprint,
        },
      });
      await manager.getRepository(AgentAdmissionReceipt).insert(
        agentAdmissionReceiptFromSnapshot({
          ...identity,
          id: randomUUID(),
          schemaVersion: 1,
          hashVersion: 1,
          caseId: agentCase.id,
          runId: run.id,
          admittedGeneration: '0',
          admittedAt: now.toISOString(),
          createdAt: now.toISOString(),
          guaranteeUntil: new Date(now.getTime() + historyMs).toISOString(),
        }),
      );
      if (inserted.length)
        await this.audit(manager, agentCase.id, null, now, 'CASE_REGISTERED', {
          caseKind: 'REDISPATCH_EXHAUSTED',
        });
      await this.audit(manager, agentCase.id, run.id, now, 'RUN_ADMITTED', {
        generation: '0',
        trigger: 'PROACTIVE',
      });
      return { replayed: false, run: agentRunToSnapshot(run) };
    });
  }
  async claimNext(ownerInput: string) {
    const owner = UuidSchema.parse(ownerInput).toLowerCase();
    if (!this.configuration.enabled) return null;
    return this.source.transaction(async (manager) => {
      // A singleton fence preserves C1's single worker policy across processes.
      let now = await this.now(manager);
      await manager.query(
        `INSERT INTO public.agent_worker_control (slot_id,fence_version,created_at,updated_at,attempts_per_minute)
        VALUES ('model-worker-v1',0,$1,$1,$2) ON CONFLICT (slot_id) DO NOTHING`,
        [now, this.configuration.attemptsPerMinute],
      );
      const slots = await manager.query<
        {
          active_run_id: string | null;
          lease_expires_at: Date | null;
          fence_version: string;
        }[]
      >(
        "SELECT * FROM public.agent_worker_control WHERE slot_id='model-worker-v1' FOR UPDATE",
      );
      const slot = slots[0];
      now = await this.now(manager);
      if (
        slot.active_run_id &&
        slot.lease_expires_at &&
        slot.lease_expires_at > now
      )
        return null;
      if (slot.active_run_id) {
        const expired = await manager
          .getRepository(AgentRun)
          .createQueryBuilder('r')
          .addSelect('r.configSnapshot')
          .where('r.id=:id', { id: slot.active_run_id })
          .setLock('pessimistic_write')
          .getOneOrFail();
        if (expired.status === 'RUNNING') {
          // Lease is longer than the run deadline. Recovery records timeout;
          // it never creates another dispatch offer or resets the same run clock.
          if (!expired.runDeadlineAt || expired.runDeadlineAt > now)
            throw new Error('AGENT_RECOVERY_CLOCK_CONFLICT');
          await manager.query(
            `UPDATE public.agent_runs SET status='TIMED_OUT',outcome='NONE',phase=NULL,error_code='WORKER_LEASE_EXPIRED',lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,heartbeat_at=NULL,next_attempt_at=NULL,finished_at=$2,updated_at=$2,history_expires_at=$2::timestamptz+interval '2160 hours' WHERE id=$1`,
            [expired.id, now],
          );
          await this.audit(
            manager,
            expired.caseId,
            expired.id,
            now,
            'RUN_STATE_CHANGED',
            { fromStatus: 'RUNNING', toStatus: 'TIMED_OUT' },
          );
        }
      }
      await manager.query(
        "UPDATE public.agent_worker_control SET lease_owner=NULL,active_run_id=NULL,lease_expires_at=NULL,heartbeat_at=NULL,updated_at=$1 WHERE slot_id='model-worker-v1'",
        [now],
      );
      const run = await manager
        .getRepository(AgentRun)
        .createQueryBuilder('r')
        .addSelect('r.configSnapshot')
        .where("r.status='QUEUED'")
        .orderBy('r.createdAt', 'ASC')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getOne();
      if (!run) return null;
      now = await this.now(manager);
      const config = AgentConfigSchema.parse(run.configSnapshot);
      const fence = (BigInt(slot.fence_version) + 1n).toString();
      const deadline = new Date(now.getTime() + config.runTimeoutMs),
        lease = new Date(now.getTime() + config.leaseMs);
      await manager.query(
        `UPDATE public.agent_runs SET status='RUNNING',phase='INVESTIGATING',infrastructure_attempts=1,lease_version=1,lease_token=1,lease_owner=$2,worker_fence_version=$3,execution_started_at=$4,run_deadline_at=$5,heartbeat_at=$4,lease_expires_at=$6,updated_at=$4 WHERE id=$1`,
        [run.id, owner, fence, now, deadline, lease],
      );
      await manager.query(
        "UPDATE public.agent_worker_control SET fence_version=$1,lease_owner=$2,active_run_id=$3,heartbeat_at=$4,lease_expires_at=$5,updated_at=$4 WHERE slot_id='model-worker-v1'",
        [fence, owner, run.id, now, lease],
      );
      await this.audit(manager, run.caseId, run.id, now, 'RUN_STATE_CHANGED', {
        fromStatus: 'QUEUED',
        toStatus: 'RUNNING',
      });
      Object.assign(run, {
        status: 'RUNNING',
        phase: 'INVESTIGATING',
        infrastructureAttempts: 1,
        leaseVersion: '1',
        leaseToken: '1',
        leaseOwner: owner,
        workerFenceVersion: fence,
        executionStartedAt: now,
        runDeadlineAt: deadline,
        heartbeatAt: now,
        leaseExpiresAt: lease,
        updatedAt: now,
      });
      const agentCase = await manager
        .getRepository(AgentCase)
        .findOneByOrFail({ id: run.caseId });
      return {
        run: agentRunToSnapshot(run),
        manifestId: agentCase.sourceManifestId!,
        readTimeoutMs: config.readTimeoutMs,
      };
    });
  }
  async failClaim(runId: string, owner: string, leaseToken: string) {
    UuidSchema.parse(runId);
    UuidSchema.parse(owner);
    return this.source.transaction(async (manager) => {
      await manager.query(
        "SELECT slot_id FROM public.agent_worker_control WHERE slot_id='model-worker-v1' FOR UPDATE",
      );
      const run = await manager
        .getRepository(AgentRun)
        .createQueryBuilder('r')
        .addSelect('r.configSnapshot')
        .where('r.id=:id', { id: runId })
        .setLock('pessimistic_write')
        .getOneOrFail();
      if (
        run.status !== 'RUNNING' ||
        run.leaseOwner !== owner ||
        run.leaseToken !== leaseToken
      )
        throw new Error('AGENT_FAILURE_LEASE_LOST');
      const now = await this.now(manager),
        status =
          run.runDeadlineAt && now >= run.runDeadlineAt
            ? 'TIMED_OUT'
            : 'FAILED';
      await manager.query(
        `UPDATE public.agent_runs SET status=$2,outcome='NONE',phase=NULL,error_code='INVESTIGATION_FAILED',lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,heartbeat_at=NULL,next_attempt_at=NULL,finished_at=$3,updated_at=$3,history_expires_at=$3::timestamptz+interval '2160 hours' WHERE id=$1`,
        [run.id, status, now],
      );
      await manager.query(
        "UPDATE public.agent_worker_control SET lease_owner=NULL,active_run_id=NULL,lease_expires_at=NULL,heartbeat_at=NULL,updated_at=$1 WHERE slot_id='model-worker-v1' AND active_run_id=$2 AND lease_owner=$3 AND fence_version=$4",
        [now, run.id, owner, run.workerFenceVersion],
      );
      await this.audit(manager, run.caseId, run.id, now, 'RUN_STATE_CHANGED', {
        fromStatus: 'RUNNING',
        toStatus: status,
      });
    });
  }
}
