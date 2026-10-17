import { AgentConfigSchema } from '../agent-config';
import { AgentModelAttempt } from '../entities/agent-budget.entity';
import { DispatchReasoningInputSchema } from '../contracts/dispatch-reasoning.schemas';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  assertExecutionAuthority,
  authorizeToolResult,
  authorizeRecommendation,
  type AgentExecutionContext,
} from '../contracts/agent-context';
import { UuidSchema, ToolEvidenceSchema } from '../contracts/agent.schemas';
import { AgentDecision } from '../entities/agent-decision.entity';
import { AgentRun } from '../entities/agent-run.entity';
import { AgentEvidence } from '../entities/agent-evidence.entity';
import { AgentAuditLog } from '../entities/agent-audit-log.entity';
import { agentEvidenceFromContract } from './agent-evidence.mapper';
import { agentRunToSnapshot } from './agent-persistence-mappers';
import {
  agentAuditLogFromSnapshot,
  pseudonymousAgentAuditActor,
} from './agent-audit-log.mapper';
import {
  agentDecisionFromContract,
  agentDecisionToEnvelope,
} from './agent-decision.mapper';

/** Internal server API; no DataSource construction, environment or startup hooks. */
export class AgentDecisionRepository {
  constructor(private readonly source: DataSource) {
    if (
      source.options.type !== 'postgres' ||
      source.options.synchronize !== false ||
      source.options.migrationsRun !== false ||
      source.options.dropSchema !== false ||
      source.options.installExtensions !== false
    )
      throw new Error('AGENT_RUNTIME_DATASOURCE_UNSAFE');
  }

  async readByRun(caseId: string, runId: string) {
    const row = await this.source
      .getRepository(AgentDecision)
      .createQueryBuilder('decision')
      .addSelect('decision.snapshotText')
      .where('decision.caseId = :caseId AND decision.runId = :runId', {
        caseId: UuidSchema.parse(caseId).toLowerCase(),
        runId: UuidSchema.parse(runId).toLowerCase(),
      })
      .getOne();
    return row ? agentDecisionToEnvelope(row) : null;
  }

  /** Serializes writers on the run. A differing replay is rejected, never overwritten.
   * Caller must persist evidence and terminalize the run in the same transaction
   * through completeWithDecision, rather than use this operation separately. */
  async completeWithDecision(
    context: AgentExecutionContext,
    input: unknown,
    evidence: readonly { evidenceRef: string; evidence: unknown }[] = [],
  ) {
    return this.source.transaction(async (manager) => {
      const slots = await manager.query<
        {
          active_run_id: string | null;
          lease_owner: string | null;
          fence_version: string;
          lease_expires_at: Date | null;
        }[]
      >(
        "SELECT * FROM public.agent_worker_control WHERE slot_id='model-worker-v1' FOR UPDATE",
      );
      const repository = manager.getRepository(AgentRun);
      const run = await repository
        .createQueryBuilder('run')
        .addSelect('run.configSnapshot')
        .where('run.id = :id AND run.caseId = :caseId', {
          id: context.run.runId,
          caseId: context.run.caseId,
        })
        .setLock('pessimistic_write')
        .getOne();
      if (!run) throw new Error('DECISION_RUN_NOT_FOUND');
      let [{ now }] = await manager.query<{ now: Date }[]>(
        'SELECT clock_timestamp()::timestamptz(3) AS now',
      );
      const next = agentDecisionFromContract(input, {
        id: randomUUID(),
        caseId: run.caseId,
        runId: run.id,
        caseRef: context.references.caseRef,
        createdAt: now.toISOString(),
      });
      const decisions = manager.getRepository(AgentDecision);
      const previous = await decisions
        .createQueryBuilder('decision')
        .addSelect('decision.snapshotText')
        .where('decision.runId = :id', { id: run.id })
        .getOne();
      if (previous) {
        // No live context is needed for exact terminal replay; it grants no new write.
        if (
          previous.caseId !== run.caseId ||
          previous.caseRef !== next.caseRef ||
          previous.snapshotText !== next.snapshotText
        )
          throw new Error('DECISION_REPLAY_CONFLICT');
        if (!['SUCCEEDED', 'SKIPPED'].includes(run.status))
          throw new Error('DECISION_RUN_STATE_CONFLICT');
        const expectedStatus =
          previous.kind === 'SKIPPED' ? 'SKIPPED' : 'SUCCEEDED';
        const expectedOutcome =
          previous.kind === 'SKIPPED'
            ? 'NONE'
            : previous.kind === 'PROPOSAL_DRAFT'
              ? 'PROPOSAL'
              : 'ADVISORY';
        if (run.status !== expectedStatus || run.outcome !== expectedOutcome)
          throw new Error('DECISION_RUN_STATE_CONFLICT');
        return { replayed: true, decision: agentDecisionToEnvelope(previous) };
      }
      assertExecutionAuthority(context, now.toISOString());
      const slot = slots[0];
      if (
        !slot ||
        slot.active_run_id !== run.id ||
        slot.lease_owner !== run.leaseOwner ||
        slot.fence_version !== run.workerFenceVersion ||
        !slot.lease_expires_at ||
        slot.lease_expires_at <= now
      )
        throw new Error('DECISION_WORKER_FENCE_LOST');
      if (
        run.status !== 'RUNNING' ||
        run.leaseOwner !== context.run.leaseOwner ||
        run.leaseToken !== context.run.leaseToken ||
        run.workerFenceVersion === null ||
        run.leaseExpiresAt === null ||
        run.runDeadlineAt === null ||
        run.leaseExpiresAt <= now ||
        run.runDeadlineAt <= now
      )
        throw new Error('DECISION_LEASE_LOST');
      const snapshot = agentDecisionToEnvelope(next).snapshot;
      if (
        snapshot.kind === 'ADVISORY' &&
        snapshot.reasoning?.status === 'SUCCEEDED'
      ) {
        const modelConfig = AgentConfigSchema.parse(run.configSnapshot);
        if (
          !modelConfig.llmEnabled ||
          modelConfig.liveInferenceGate !== 'OPERATOR_APPROVED'
        )
          throw new Error('DECISION_REASONING_NOT_APPROVED');
        const completed = await manager
          .getRepository(AgentModelAttempt)
          .findOne({
            where: { runId: run.id, status: 'COMPLETED' },
            order: { attemptNo: 'DESC' },
          });
        if (!completed || run.modelHttpAttempts < 1)
          throw new Error('DECISION_MODEL_ATTEMPT_MISSING');
        const simulationEvidence = evidence
          .map((e) => ToolEvidenceSchema.parse(e.evidence))
          .find((e) => e.toolName === 'simulate_dispatch_options');
        const result = simulationEvidence?.projection;
        if (
          !result ||
          result.status === 'ERROR' ||
          result.data.toolName !== 'simulate_dispatch_options' ||
          !snapshot.vrpSimulation?.proposals.length
        )
          throw new Error('DECISION_REASONING_EVIDENCE_MISSING');
        const modelInput = DispatchReasoningInputSchema.parse({
          schemaVersion: 1,
          caseRef: snapshot.caseRef,
          incidentSummary:
            'RETRY_EXHAUSTED: no accepted offer after bounded dispatch retries',
          snapshotAt: snapshot.vrpSimulation.snapshotAt,
          expiresAt: snapshot.vrpSimulation.proposals[0].expiresAt,
          evidenceRefs: snapshot.evidenceRefs,
          options: result.data.options,
        });
        if (
          completed.requestFingerprint !==
          createHash('sha256').update(JSON.stringify(modelInput)).digest('hex')
        )
          throw new Error('DECISION_REASONING_FINGERPRINT_MISMATCH');
      }
      if (snapshot.kind === 'PROPOSAL_DRAFT')
        authorizeRecommendation(
          context,
          snapshot.recommendation,
          now.toISOString(),
        );
      if (
        evidence.length > 8 ||
        new Set(evidence.map((entry) => entry.evidenceRef)).size !==
          evidence.length
      )
        throw new Error('DECISION_EVIDENCE_DUPLICATE');
      if (snapshot.kind === 'ADVISORY' && snapshot.vrpSimulation) {
        const simulationEvidence = evidence.find(
          (entry) =>
            snapshot.vrpSimulation!.proposals.every((p) =>
              p.evidenceRefs.includes(entry.evidenceRef),
            ) &&
            ToolEvidenceSchema.parse(entry.evidence).toolName ===
              'simulate_dispatch_options',
        );
        if (
          !simulationEvidence ||
          ToolEvidenceSchema.parse(simulationEvidence.evidence)
            .inputFingerprint !== snapshot.vrpSimulation.inputFingerprint
        )
          throw new Error('DECISION_SIMULATION_EVIDENCE_MISMATCH');
      }
      const rows = evidence.map((entry) => {
        if (!context.references.evidenceRefs.includes(entry.evidenceRef))
          throw new Error('DECISION_EVIDENCE_SCOPE');
        const parsed = ToolEvidenceSchema.parse(entry.evidence);
        const argumentsForTool =
          parsed.toolName === 'get_order_context'
            ? {
                caseRef: context.references.caseRef,
                orderRefs: [...context.references.orderRefs],
              }
            : parsed.toolName === 'simulate_dispatch_options' ||
                parsed.toolName === 'get_dispatch_constraints'
              ? {
                  caseRef: context.references.caseRef,
                  candidateRefs: [...context.references.candidateRefs],
                }
              : { caseRef: context.references.caseRef };
        authorizeToolResult(
          context,
          { toolName: parsed.toolName, arguments: argumentsForTool },
          parsed.projection,
          now.toISOString(),
        );
        if (
          parsed.outputFingerprint !==
            createHash('sha256')
              .update(JSON.stringify(parsed.projection))
              .digest('hex') ||
          Date.parse(parsed.observedAt) > Date.parse(snapshot.preparedAt)
        )
          throw new Error('DECISION_EVIDENCE_INTEGRITY');
        const row = agentEvidenceFromContract(parsed, now.toISOString());
        if (row.runId !== run.id || row.leaseToken !== run.leaseToken)
          throw new Error('DECISION_EVIDENCE_BINDING');
        return row;
      });
      if (
        snapshot.evidenceRefs.some(
          (ref) => !evidence.some((entry) => entry.evidenceRef === ref),
        )
      )
        throw new Error('DECISION_EVIDENCE_MISSING');
      if (rows.length > run.configSnapshot.maxToolExecutions)
        throw new Error('DECISION_TOOL_LIMIT');
      if (rows.length) await manager.getRepository(AgentEvidence).insert(rows);
      // The advisory path has no dispatch writer and cannot activate an offer.
      await decisions.insert(next);
      // Check the deadline again after database work; failure rolls everything back.
      [{ now }] = await manager.query<{ now: Date }[]>(
        'SELECT clock_timestamp()::timestamptz(3) AS now',
      );
      assertExecutionAuthority(context, now.toISOString());
      if (
        run.runDeadlineAt <= now ||
        run.leaseExpiresAt <= now ||
        slot.lease_expires_at <= now
      )
        throw new Error('DECISION_LEASE_LOST');
      agentRunToSnapshot(run);
      const status = next.kind === 'SKIPPED' ? 'SKIPPED' : 'SUCCEEDED';
      await manager.query(
        `UPDATE public.agent_runs SET status=$2, outcome=$3, phase=NULL,
        lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL, heartbeat_at=NULL,
        next_attempt_at=NULL, finished_at=$4, updated_at=$4, history_expires_at=$4::timestamptz + interval '2160 hours', tool_executions=$5
        WHERE id=$1`,
        [
          run.id,
          status,
          status === 'SKIPPED'
            ? 'NONE'
            : next.kind === 'PROPOSAL_DRAFT'
              ? 'PROPOSAL'
              : 'ADVISORY',
          now,
          rows.length,
        ],
      );
      await manager.query(
        "UPDATE public.agent_worker_control SET lease_owner=NULL,active_run_id=NULL,lease_expires_at=NULL,heartbeat_at=NULL,updated_at=$1 WHERE slot_id='model-worker-v1'",
        [now],
      );
      await manager.getRepository(AgentAuditLog).save(
        agentAuditLogFromSnapshot(
          {
            id: randomUUID(),
            schemaVersion: 1,
            caseId: run.caseId,
            runId: run.id,
            eventCode: 'RUN_STATE_CHANGED',
            actorRef: pseudonymousAgentAuditActor({
              kind: 'SYSTEM',
              principalId: context.run.leaseOwner,
            }),
            details: { fromStatus: 'RUNNING', toStatus: status },
            occurredAt: now.toISOString(),
            createdAt: now.toISOString(),
            historyExpiresAt: new Date(
              now.getTime() + 90 * 86400000,
            ).toISOString(),
          },
          { id: run.id, caseId: run.caseId },
        ),
      );
      return { replayed: false, decision: agentDecisionToEnvelope(next) };
    });
  }
}
