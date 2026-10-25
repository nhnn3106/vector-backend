import { assertExecutionAuthority } from '../contracts/agent-context';
import {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
  type AgentModelId,
  type AgentProviderId,
} from '../entities/agent-budget.entity';
import {
  agentBudgetDayFromConfig,
  agentBudgetDayToSnapshot,
  agentBudgetReservationFromSnapshot,
  agentModelAttemptFromSnapshot,
  agentModelAttemptToSnapshot,
} from './agent-budget.mapper';
import { AgentModelInputSchema } from '../contracts/agent.schemas';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AgentConfigSchema, type AgentConfig } from '../agent-config';
import {
  CascadingRejectionEventSchema,
  RedispatchExhaustedEventSchema,
  cascadingRejectionEpisodeKey,
  redispatchEpisodeKey,
  NoSingleVehicleCapacityEventSchema,
  multiVehicleSplitEpisodeKey,
  type NoSingleVehicleCapacityEvent,
} from '../contracts/agent-events';
import { CASCADING_REJECTION_POLICY_VERSION } from '../contracts/cascading-rejection-advisory.schemas';
import type { AgentCaseKind } from '../entities/agent-case.entity';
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
  get cascadingRejectionEnabled(): boolean {
    return (
      this.configuration.enabled && this.configuration.cascadingRejectionEnabled
    );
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
      sourceOrderId: agentCase.sourceOrderId,
      sourceWarningId: agentCase.sourceWarningId,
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
    eventCode:
      | 'CASE_REGISTERED'
      | 'RUN_ADMITTED'
      | 'RUN_STATE_CHANGED'
      | 'BUDGET_RESERVED'
      | 'MODEL_ATTEMPT_RECORDED',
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
    return this.admitEpisode({
      caseKind: 'REDISPATCH_EXHAUSTED',
      sourceManifestId: event.manifestId,
      sourceWarningId: null,
      episode: redispatchEpisodeKey(event.manifestId.toLowerCase()),
      policyVersion: 'retry-exhausted-mvp.v1',
    });
  }
  /** Same quota, lease, fencing and deadline rules as the exhausted case; the
   * input must first be attested against the retained warning and ledger. */
  async admitCascading(input: unknown) {
    const event = CascadingRejectionEventSchema.parse(input);
    if (!this.cascadingRejectionEnabled) throw new Error('AGENT_DISABLED');
    return this.admitEpisode({
      caseKind: 'CASCADING_REJECTION',
      sourceManifestId: event.manifestId.toLowerCase(),
      sourceWarningId: event.warningId.toLowerCase(),
      episode: cascadingRejectionEpisodeKey(event.warningId),
      policyVersion: CASCADING_REJECTION_POLICY_VERSION,
    });
  }
  private async admitEpisode(input: {
    caseKind: Exclude<AgentCaseKind, 'SYNTHETIC'>;
    sourceManifestId: string;
    sourceWarningId: string | null;
    episode: string;
    policyVersion: string;
  }) {
    const { episode } = input;
    return this.source.transaction(async (manager) => {
      let now = await this.now(manager);
      const inserted = await manager.query<{ id: string }[]>(
        `INSERT INTO public.agent_cases
        (id,case_kind,source_manifest_id,source_warning_id,episode_key,state,next_generation,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,'OPEN',0,$6,$6) ON CONFLICT (episode_key) DO NOTHING RETURNING id`,
        [
          randomUUID(),
          input.caseKind,
          input.sourceManifestId,
          input.sourceWarningId,
          episode,
          now,
        ],
      );
      const agentCase = await manager
        .getRepository(AgentCase)
        .createQueryBuilder('c')
        .where('c.episodeKey=:episode', { episode })
        .setLock('pessimistic_write')
        .getOneOrFail();
      now = await this.now(manager);
      if (agentCase.state !== 'OPEN') throw new Error('AGENT_CASE_CLOSED');
      if (agentCase.caseKind !== input.caseKind)
        throw new Error('AGENT_CASE_KIND_CONFLICT');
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
          policyVersion: input.policyVersion,
          runId: randomUUID(),
          caseId: agentCase.id,
          generation: 0,
          trigger: 'PROACTIVE',
          status: 'QUEUED',
          phase: null,
          outcome: 'NONE',
          reasoningMode: this.configuration.llmEnabled
            ? 'LLM'
            : 'DETERMINISTIC',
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
          caseKind: input.caseKind,
        });
      await this.audit(manager, agentCase.id, run.id, now, 'RUN_ADMITTED', {
        generation: '0',
        trigger: 'PROACTIVE',
      });
      return { replayed: false, run: agentRunToSnapshot(run) };
    });
  }
  async admitMultiVehicleSplit(input: NoSingleVehicleCapacityEvent) {
    const event = NoSingleVehicleCapacityEventSchema.parse(input);
    if (
      !this.configuration.enabled ||
      !this.configuration.multiVehicleSplitEnabled
    )
      throw new Error('AGENT_MULTI_VEHICLE_SPLIT_DISABLED');
    return this.source.transaction(async (manager) => {
      let now = await this.now(manager);
      const episode = multiVehicleSplitEpisodeKey(event.orderId.toLowerCase());
      await manager.query(
        `INSERT INTO public.agent_cases
        (id,case_kind,source_order_id,source_shipment_unit_ids,episode_key,state,next_generation,created_at,updated_at)
        VALUES ($1,'MULTI_VEHICLE_SPLIT',$2,$3::uuid[],$4,'OPEN',0,$5,$5) ON CONFLICT (episode_key) DO NOTHING`,
        [
          randomUUID(),
          event.orderId,
          [...event.shipmentUnitIds].map((u) => u.toLowerCase()).sort(),
          episode,
          now,
        ],
      );
      const agentCase = await manager
        .getRepository(AgentCase)
        .createQueryBuilder('c')
        .where('c.episodeKey=:episode', { episode })
        .setLock('pessimistic_write')
        .getOneOrFail();
      now = await this.now(manager);
      if (agentCase.state !== 'OPEN') throw new Error('AGENT_CASE_CLOSED');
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
          policyVersion: 'multi-vehicle-split-mvp.v1',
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
      await this.audit(manager, agentCase.id, null, now, 'CASE_REGISTERED', {
        caseKind: 'MULTI_VEHICLE_SPLIT',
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
          const unknownAttempts = await manager.query<
            { attempt_no: number; model_id: string; provider_id: string }[]
          >(
            "UPDATE public.agent_model_attempts SET status='OUTCOME_UNKNOWN',finished_at=$2,error_code='OUTCOME_UNKNOWN' WHERE run_id=$1 AND status='ADMITTED' RETURNING attempt_no,model_id,provider_id",
            [expired.id, now],
          );
          for (const attempt of unknownAttempts)
            await this.audit(
              manager,
              expired.caseId,
              expired.id,
              now,
              'MODEL_ATTEMPT_RECORDED',
              {
                attemptNo: attempt.attempt_no,
                outcome: 'OUTCOME_UNKNOWN',
                model: attempt.model_id,
                provider: attempt.provider_id,
                actualModel: null,
                actualProvider: null,
                reason: 'OUTCOME_UNKNOWN',
                inputTokens: null,
                outputTokens: null,
                totalTokens: null,
                costUsd: null,
              },
            );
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
      if (agentCase.caseKind === 'MULTI_VEHICLE_SPLIT') {
        if (
          !agentCase.sourceOrderId ||
          !agentCase.sourceShipmentUnitIds ||
          agentCase.sourceShipmentUnitIds.length < 2
        )
          throw new Error('AGENT_SPLIT_CASE_INCOMPLETE');
        return {
          run: agentRunToSnapshot(run),
          manifestId: agentCase.sourceManifestId ?? null,
          caseKind: 'MULTI_VEHICLE_SPLIT' as const,
          orderId: agentCase.sourceOrderId,
          shipmentUnitIds: [...agentCase.sourceShipmentUnitIds],
          readTimeoutMs: config.readTimeoutMs,
        };
      }
      return {
        run: agentRunToSnapshot(run),
        caseKind: agentCase.caseKind,
        manifestId: agentCase.sourceManifestId!,
        sourceWarningId: agentCase.sourceWarningId,
        readTimeoutMs: config.readTimeoutMs,
      };
    });
  }
  /** Budget and attempt admission commit before HTTP. Unknown outcomes remain consumed. */
  async admitModelAttempt(
    context: import('../contracts/agent-context').AgentExecutionContext,
    model: AgentModelId,
    provider: AgentProviderId,
    fingerprint: string,
    projectionInput: unknown,
  ) {
    const projection = AgentModelInputSchema.parse(projectionInput);
    if (
      projection.caseRef !== context.references.caseRef ||
      projection.options.some(
        (o) =>
          !context.references.feasibleOptionRefs.includes(o.optionRef) ||
          !context.references.candidateRefs.includes(o.candidateRef),
      )
    )
      throw new Error('MODEL_INPUT_SCOPE_INVALID');
    return this.source.transaction(async (manager) => {
      const slots = await manager.query(
        "SELECT * FROM public.agent_worker_control WHERE slot_id='model-worker-v1' FOR UPDATE",
      );
      const run = await manager
        .getRepository(AgentRun)
        .createQueryBuilder('run')
        .addSelect('run.configSnapshot')
        .where('run.id=:id', { id: context.run.runId })
        .setLock('pessimistic_write')
        .getOneOrFail();
      const now = await this.now(manager),
        slot = slots[0];
      const config = AgentConfigSchema.parse(run.configSnapshot);
      assertExecutionAuthority(context, now.toISOString());
      if (
        !config.enabled ||
        !config.llmEnabled ||
        config.liveInferenceGate !== 'OPERATOR_APPROVED'
      )
        throw new Error('LIVE_INFERENCE_NOT_APPROVED');
      if (
        run.status !== 'RUNNING' ||
        run.caseId !== context.run.caseId ||
        run.leaseOwner !== context.run.leaseOwner ||
        run.leaseToken !== context.run.leaseToken ||
        !run.runDeadlineAt ||
        run.runDeadlineAt <= now ||
        !run.leaseExpiresAt ||
        run.leaseExpiresAt <= now ||
        !slot ||
        slot.active_run_id !== run.id ||
        slot.lease_owner !== run.leaseOwner ||
        slot.fence_version !== run.workerFenceVersion ||
        !slot.lease_expires_at ||
        new Date(slot.lease_expires_at) <= now
      )
        throw new Error('MODEL_LEASE_LOST');
      if (run.modelHttpAttempts >= config.maxModelAttempts)
        throw new Error('MODEL_ATTEMPT_LIMIT');
      if (
        slot.next_model_admission_at &&
        new Date(slot.next_model_admission_at) > now
      )
        throw new Error('MODEL_RATE_LIMIT');
      const attempts = manager.getRepository(AgentModelAttempt);
      if (await attempts.findOneBy({ runId: run.id, status: 'ADMITTED' }))
        throw new Error('MODEL_OUTCOME_UNKNOWN');
      const previousAttempt = await attempts.findOne({
        where: { runId: run.id, requestFingerprint: fingerprint },
        order: { attemptNo: 'DESC' },
      });
      if (
        previousAttempt &&
        (previousAttempt.status === 'COMPLETED' ||
          previousAttempt.status === 'OUTCOME_UNKNOWN' ||
          !['MODEL_TIMEOUT', 'PROVIDER_UNAVAILABLE'].includes(
            previousAttempt.errorCode ?? '',
          ))
      )
        throw new Error('MODEL_REQUEST_REPLAY_BLOCKED');
      if (previousAttempt && previousAttempt.attemptNo >= 2)
        throw new Error('MODEL_ATTEMPT_LIMIT');
      const dayId = now.toISOString().slice(0, 10);
      const newDay = agentBudgetDayFromConfig(dayId, now.toISOString(), config);
      await manager
        .getRepository(AgentBudgetDay)
        .createQueryBuilder()
        .insert()
        .values(newDay)
        .orIgnore()
        .execute();
      const day = await manager
        .getRepository(AgentBudgetDay)
        .createQueryBuilder('day')
        .where('day.day=:day', { day: dayId })
        .setLock('pessimistic_write')
        .getOneOrFail();
      agentBudgetDayToSnapshot(day);
      const pool = run.trigger === 'REACTIVE' ? 'REACTIVE' : 'PROACTIVE';
      const consumed =
        pool === 'REACTIVE' ? day.reactiveConsumed : day.proactiveConsumed;
      const reserved =
        pool === 'REACTIVE' ? day.reactiveReserved : day.proactiveReserved;
      const limit = Math.min(
        pool === 'REACTIVE' ? day.reactiveLimit : day.proactiveLimit,
        pool === 'REACTIVE' ? config.reactiveQuota : config.proactiveQuota,
      );
      const grant = config.initialModelReservation;
      if (
        consumed + reserved + grant > limit ||
        day.proactiveConsumed +
          day.proactiveReserved +
          day.reactiveConsumed +
          day.reactiveReserved +
          grant >
          Math.min(day.globalLimit, config.dailyQuota)
      )
        throw new Error('MODEL_BUDGET_EXCEEDED');
      const reservation = agentBudgetReservationFromSnapshot({
        id: randomUUID(),
        runId: run.id,
        budgetDay: dayId,
        pool,
        reservationRequestId: randomUUID(),
        leaseVersion: run.leaseVersion,
        grantedCalls: grant,
        consumedCalls: 1,
        releasedCalls: grant - 1,
        createdAt: now.toISOString(),
        closedAt: now.toISOString(),
        historyExpiresAt: new Date(now.getTime() + 90 * 86400000).toISOString(),
      });
      await manager.getRepository(AgentBudgetReservation).insert(reservation);
      const attempt = agentModelAttemptFromSnapshot({
        id: randomUUID(),
        runId: run.id,
        reservationId: reservation.id,
        pool,
        budgetDay: dayId,
        leaseVersion: run.leaseVersion,
        leaseOwner: run.leaseOwner,
        workerFenceVersion: run.workerFenceVersion,
        attemptNo: run.modelHttpAttempts + 1,
        modelId: model,
        providerId: provider,
        requestFingerprint: fingerprint,
        status: 'ADMITTED',
        admittedAt: now.toISOString(),
        finishedAt: null,
        errorCode: null,
        httpStatus: null,
        latencyMs: null,
        actualModelId: null,
        actualProviderId: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        costUsd: null,
        inputProjection: projection,
        projectionExpiresAt: new Date(
          now.getTime() + 30 * 86400000,
        ).toISOString(),
        projectionPurgedAt: null,
        historyExpiresAt: new Date(now.getTime() + 90 * 86400000).toISOString(),
      });
      await attempts.insert(attempt);
      if (pool === 'REACTIVE') day.reactiveConsumed++;
      else day.proactiveConsumed++;
      await manager.getRepository(AgentBudgetDay).save(day);
      await manager.query(
        'UPDATE public.agent_runs SET model_http_attempts=model_http_attempts+1,updated_at=$2 WHERE id=$1',
        [run.id, now],
      );
      const interval = Math.ceil(
        60000 / Math.min(config.attemptsPerMinute, slot.attempts_per_minute),
      );
      await manager.query(
        "UPDATE public.agent_worker_control SET last_model_admitted_at=$1,next_model_admission_at=$2,updated_at=$1 WHERE slot_id='model-worker-v1'",
        [now, new Date(now.getTime() + interval)],
      );
      await this.audit(manager, run.caseId, run.id, now, 'BUDGET_RESERVED', {
        reservationId: reservation.id,
        pool,
        utcDay: dayId,
        grantedCalls: grant,
      });
      return {
        attemptId: attempt.id,
        attemptNo: attempt.attemptNo,
        retryAfterMs: interval,
      };
    });
  }
  async finishModelAttempt(
    attemptId: string,
    outcome: {
      status: 'COMPLETED' | 'TIMED_OUT' | 'PROVIDER_ERROR';
      code: string | null;
      httpStatus: number | null;
      latencyMs: number | null;
    },
  ) {
    return this.source.transaction(async (manager) => {
      const repository = manager.getRepository(AgentModelAttempt);
      const row = await repository
        .createQueryBuilder('attempt')
        .addSelect('attempt.inputProjectionText')
        .where('attempt.id=:id', { id: UuidSchema.parse(attemptId) })
        .setLock('pessimistic_write')
        .getOneOrFail();
      if (row.status !== 'ADMITTED') return { replayed: true };
      const now = await this.now(manager);
      const snapshot = agentModelAttemptToSnapshot(row);
      const next = agentModelAttemptFromSnapshot({
        ...snapshot,
        status: outcome.status,
        finishedAt: now.toISOString(),
        errorCode: outcome.code,
        httpStatus: outcome.status === 'TIMED_OUT' ? null : outcome.httpStatus,
        latencyMs:
          outcome.latencyMs === null
            ? null
            : Math.min(90000, Math.max(0, outcome.latencyMs)),
      });
      await repository.save(next);
      const run = await manager
        .getRepository(AgentRun)
        .findOneByOrFail({ id: row.runId });
      await this.audit(
        manager,
        run.caseId,
        run.id,
        now,
        'MODEL_ATTEMPT_RECORDED',
        {
          attemptNo: row.attemptNo,
          outcome: next.status,
          model: row.modelId,
          provider: row.providerId,
          actualModel: null,
          actualProvider: null,
          reason:
            next.status === 'COMPLETED'
              ? null
              : next.status === 'TIMED_OUT'
                ? 'MODEL_TIMEOUT'
                : next.errorCode === 'COST_POLICY_VIOLATION'
                  ? 'COST_POLICY_VIOLATION'
                  : 'PROVIDER_ERROR',
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          costUsd: null,
        },
      );
      return { replayed: false };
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
