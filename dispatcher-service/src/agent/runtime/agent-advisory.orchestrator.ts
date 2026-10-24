import { AgentReasoningRunner } from './agent-reasoning.runner';
import { AgentVrpSimulation } from './agent-vrp.simulation';
import { AgentMultiVehicleVrpSimulation } from './agent-multi-vehicle-vrp.simulation';
import { OfflineDecisionResultSchema } from '../contracts/offline-decision.schemas';
import { createHash, randomUUID } from 'node:crypto';
import { createAgentExecutionContext } from '../contracts/agent-context';
import {
  RedispatchExhaustedEventSchema,
  parseAgentEvent,
  type RedispatchExhaustedEvent,
  type NoSingleVehicleCapacityEvent,
} from '../contracts/agent-events';
import {
  OfflineDecisionInputSchema,
  OfflineEvidenceEntrySchema,
} from '../contracts/offline-decision.schemas';
import { createTrustedInvestigationAdapter } from '../adapters/trusted-investigation.adapter';
import {
  InvestigationSelectionSchema,
  type InvestigationReadPorts,
  type InvestigationSelection,
} from '../adapters/investigation-read.contracts';
import {
  decideOfflineDispatch,
  offlineSnapshotFingerprint,
} from '../decision/offline-decision';
import { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import { AgentRunRepository } from '../persistence/agent-run.repository';
import { UuidSchema, ToolResultSchema } from '../contracts/agent.schemas';

/** Implementations must use authenticated producer/backend reads, not message or
 * model claims. Runtime composition is deliberately separate from AppModule. */
export interface AgentAdvisoryPorts {
  attestEvent(event: RedispatchExhaustedEvent): Promise<void>;
  select(manifestId: string, caseRef: string): Promise<InvestigationSelection>;
  reads: InvestigationReadPorts;
}
export class AgentAdvisoryOrchestrator {
  private busy = false;
  private timer?: ReturnType<typeof setInterval>;
  private readonly drainWaiters: (() => void)[] = [];
  constructor(
    private readonly runs: AgentRunRepository,
    private readonly decisions: AgentDecisionRepository,
    private readonly ports: AgentAdvisoryPorts,
    private readonly owner: string,
    private readonly clock: () => string = () => new Date().toISOString(),
    private readonly simulation?: AgentVrpSimulation,
    private readonly multiVehicleSimulation?: AgentMultiVehicleVrpSimulation,
    private readonly reasoning?: AgentReasoningRunner,
  ) {
    this.owner = UuidSchema.parse(owner).toLowerCase();
  }
  /** Explicit host lifecycle; importing this class never starts a worker. */
  startWorker(reportFailure: (code: string) => void): void {
    if (this.timer) throw new Error('AGENT_WORKER_ALREADY_STARTED');
    const poll = () => {
      void this.tick().catch(() => reportFailure('AGENT_WORKER_TICK_FAILED'));
    };
    this.timer = setInterval(poll, 1000);
    poll();
  }
  stopWorker(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
  async drainWorker(): Promise<void> {
    this.stopWorker();
    if (this.busy)
      await new Promise<void>((resolve) => this.drainWaiters.push(resolve));
  }
  private async bounded<T>(
    operation: Promise<T>,
    timeoutMs = 3000,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('AGENT_READ_TIMEOUT')),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Broker ACK is allowed only after this transaction completes. */
  async admit(input: unknown) {
    const event = parseAgentEvent(input);
    if (event.eventType === 'dispatch.no_single_vehicle_capacity.v1') {
      return this.runs.admitMultiVehicleSplit(event);
    }
    await this.bounded(this.ports.attestEvent(event), this.runs.readTimeoutMs);
    return this.runs.admit(event);
  }
  /** Polling durable QUEUED runs recovers an ACK followed by process restart. */
  async tick() {
    if (this.busy) return null;
    this.busy = true;
    let claimed: Awaited<ReturnType<AgentRunRepository['claimNext']>> = null;
    try {
      claimed = await this.runs.claimNext(this.owner);
      if (!claimed) return null;
      if (claimed.caseKind === 'MULTI_VEHICLE_SPLIT') {
        return this.tickMultiVehicleSplit(claimed);
      }
      const { run, manifestId } = claimed;
      const caseRef = `case_${createHash('sha256').update(run.caseId).digest('hex').slice(0, 24)}`;
      const selection = InvestigationSelectionSchema.parse(
        await this.bounded(
          this.ports.select(manifestId, caseRef),
          claimed.readTimeoutMs,
        ),
      );
      if (
        selection.manifestId.toLowerCase() !== manifestId.toLowerCase() ||
        selection.caseRef !== caseRef
      )
        throw new Error('AGENT_SELECTION_SCOPE');
      const context = createAgentExecutionContext(
        {
          run,
          references: {
            caseRef,
            orderRefs: [selection.orderRef],
            candidateRefs: [selection.candidateRef],
            optionRefs: [],
            feasibleOptionRefs: [],
            evidenceRefs: [
              selection.caseEvidenceRef,
              selection.orderEvidenceRef,
              selection.fleetEvidenceRef,
            ],
          },
        },
        this.clock(),
      );
      const start = Date.parse(this.clock());
      const investigation = await this.bounded(
        createTrustedInvestigationAdapter(this.ports.reads, this.clock)(
          context,
          selection,
        ),
        claimed.readTimeoutMs,
      );
      const elapsed = Date.parse(this.clock()) - start;
      if (elapsed < 0) throw new Error('CLOCK_ROLLBACK');
      const inputFingerprint = offlineSnapshotFingerprint(
        investigation.snapshot,
      );
      const entries = [
        {
          ref: selection.caseEvidenceRef,
          projection: investigation.caseResult,
          source: 'manifest',
        },
        {
          ref: selection.orderEvidenceRef,
          projection: investigation.orderResult,
          source: 'order',
        },
      ].map(({ ref, projection, source }) =>
        OfflineEvidenceEntrySchema.parse({
          evidenceRef: ref,
          evidence: {
            schemaVersion: 1,
            evidenceId: randomUUID(),
            runId: run.runId,
            toolCallId: projection.toolCallId,
            toolName:
              projection.status === 'ERROR'
                ? projection.toolName
                : projection.data.toolName,
            leaseToken: run.leaseToken,
            observedAt: investigation.snapshot.observedAt,
            // Preserve the declared root source timestamp from the trusted receipt.
            // It is not an atomic cross-service version or a freshness assertion.
            sourceUpdatedAt:
              investigation.projection.receipts.find(
                (receipt) => receipt.source === source,
              )?.sourceUpdatedAt ?? null,
            inputFingerprint,
            outputFingerprint: createHash('sha256')
              .update(JSON.stringify(projection))
              .digest('hex'),
            redactionVersion: 1,
            durationMs: elapsed,
            projection,
          },
        }),
      );
      let decision = decideOfflineDispatch(
        OfflineDecisionInputSchema.parse({
          snapshot: investigation.snapshot,
          investigation: entries,
          simulation: null,
        }),
        context,
        { now: this.clock },
      );
      let persistenceContext = context;
      if (this.simulation) {
        const evidenceRef = selection.fleetEvidenceRef;
        const summary = await this.bounded(
          this.simulation.simulate(
            manifestId,
            selection.parentOrderId,
            evidenceRef,
          ),
          Math.max(
            1,
            Date.parse(run.runDeadlineAt!) - Date.parse(this.clock()) - 5000,
          ),
        );
        const rawProjection = {
          schemaVersion: 1 as const,
          toolCallId: randomUUID(),
          evidenceRefs: [evidenceRef],
          status: 'OK' as const,
          data: {
            toolName: 'simulate_dispatch_options' as const,
            caseRef,
            options: summary.proposals.map((p) => ({
              optionRef: `option_${p.proposalId.slice(0, 24)}`,
              candidateRef: `candidate_${createHash('sha256').update(`${p.driverId}:${p.vehicleId}`).digest('hex').slice(0, 24)}`,
              kind: 'NEW_MANIFEST' as const,
              feasible: true,
              quality: 'VERIFIED' as const,
              metrics: {
                totalDistanceKm: p.distanceKm,
                estimatedMinutes: p.estimatedMinutes,
                additionalDistanceKm: null,
                additionalMinutes: null,
                maxOldDeliveryDelayMin: null,
                weightKg: null,
                volumeCbm: null,
              },
              checks: p.verifiedConstraints.map((code) => ({
                code,
                result: 'PASS' as const,
                mandatory: true,
                evidenceRefs: [evidenceRef],
              })),
            })),
            checks: [
              ...summary.reasonCodes.map((code) => ({
                code,
                result: 'FAIL' as const,
                mandatory: false,
                evidenceRefs: [evidenceRef],
              })),
              {
                code: 'VRP_SIMULATION_FEASIBLE',
                result:
                  summary.status === 'FEASIBLE'
                    ? ('PASS' as const)
                    : ('FAIL' as const),
                mandatory: true,
                evidenceRefs: [evidenceRef],
              },
            ],
          },
        };
        persistenceContext = createAgentExecutionContext(
          {
            run,
            references: {
              caseRef,
              orderRefs: [...context.references.orderRefs],
              candidateRefs: [
                ...new Set([
                  ...context.references.candidateRefs,
                  ...rawProjection.data.options.map((o) => o.candidateRef),
                ]),
              ],
              optionRefs: rawProjection.data.options.map((o) => o.optionRef),
              feasibleOptionRefs: rawProjection.data.options.map(
                (o) => o.optionRef,
              ),
              evidenceRefs: [...context.references.evidenceRefs],
            },
          },
          this.clock(),
        );
        const projection = ToolResultSchema.parse(
          summary.status === 'UNAVAILABLE' || summary.status === 'INCOMPLETE'
            ? {
                schemaVersion: 1,
                toolCallId: rawProjection.toolCallId,
                evidenceRefs: [evidenceRef],
                status: 'ERROR',
                toolName: 'simulate_dispatch_options',
                error: {
                  code: summary.reasonCodes[0] ?? 'VRP_INPUT_INCOMPLETE',
                  retryable: summary.status === 'UNAVAILABLE',
                },
              }
            : rawProjection,
        );
        entries.push(
          OfflineEvidenceEntrySchema.parse({
            evidenceRef,
            evidence: {
              schemaVersion: 1,
              evidenceId: randomUUID(),
              runId: run.runId,
              toolCallId: projection.toolCallId,
              toolName: 'simulate_dispatch_options',
              leaseToken: run.leaseToken,
              observedAt: this.clock(),
              sourceUpdatedAt: null,
              inputFingerprint: summary.inputFingerprint,
              outputFingerprint: createHash('sha256')
                .update(JSON.stringify(projection))
                .digest('hex'),
              redactionVersion: 1,
              durationMs: Math.max(
                0,
                Date.parse(this.clock()) - Date.parse(summary.snapshotAt),
              ),
              projection,
            },
          }),
        );
        // The existing immutable ADVISORY envelope stores validated, approval-pending
        // alternatives without turning them into an execution capability.
        decision = OfflineDecisionResultSchema.parse({
          schemaVersion: 1,
          caseRef,
          kind: 'ADVISORY',
          actionable: false,
          reasoningMode: 'DETERMINISTIC',
          executionAuthority: false,
          persistent: false,
          requiresHumanApproval: true,
          liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
          preparedAt: this.clock(),
          evidenceRefs: entries.map((e) => e.evidenceRef),
          missingFields: [],
          unknownMandatoryConstraints: [],
          vrpSimulation: summary,
          reason:
            summary.status === 'FEASIBLE'
              ? 'VRP_PROPOSALS_AVAILABLE'
              : summary.status === 'NO_FEASIBLE_PLAN'
                ? 'VRP_NO_FEASIBLE_PLAN'
                : summary.status === 'UNAVAILABLE'
                  ? 'VRP_UNAVAILABLE'
                  : 'VRP_INPUT_INCOMPLETE',
        });
      }
      if (
        this.reasoning &&
        decision.kind === 'ADVISORY' &&
        decision.vrpSimulation?.status === 'FEASIBLE'
      ) {
        const summary = decision.vrpSimulation;
        const simulationProjection = entries.find(
          (e) => e.evidence.toolName === 'simulate_dispatch_options',
        )?.evidence.projection;
        if (
          simulationProjection &&
          simulationProjection.status !== 'ERROR' &&
          simulationProjection.data.toolName === 'simulate_dispatch_options'
        ) {
          const reasoning = await this.reasoning.rank(persistenceContext, {
            schemaVersion: 1,
            caseRef,
            incidentSummary:
              'RETRY_EXHAUSTED: no accepted offer after bounded dispatch retries',
            snapshotAt: summary.snapshotAt,
            expiresAt: summary.proposals[0].expiresAt,
            evidenceRefs: [...decision.evidenceRefs],
            options: simulationProjection.data.options,
          });
          const preparedAt = this.clock();
          decision = OfflineDecisionResultSchema.parse({
            ...decision,
            liveInferenceGate: 'OPERATOR_APPROVED',
            preparedAt,
            reasoning:
              reasoning.status === 'SUCCEEDED' &&
              summary.proposals.some(
                (p) => Date.parse(p.expiresAt) <= Date.parse(preparedAt),
              )
                ? {
                    status: 'UNAVAILABLE',
                    mode: 'LLM',
                    completedAt: preparedAt,
                    code: 'REASONING_PROPOSAL_EXPIRED',
                  }
                : reasoning,
          });
        }
      }
      return await this.decisions.completeWithDecision(
        persistenceContext,
        decision,
        entries,
      );
    } catch (error) {
      if (claimed)
        await this.runs.failClaim(
          claimed.run.runId,
          this.owner,
          claimed.run.leaseToken!,
        );
      throw error;
    } finally {
      this.busy = false;
      this.drainWaiters.splice(0).forEach((resolve) => resolve());
    }
  }
  private async tickMultiVehicleSplit(claimed: NonNullable<Awaited<ReturnType<AgentRunRepository['claimNext']>>> & {
    caseKind: 'MULTI_VEHICLE_SPLIT';
    orderId: string;
    shipmentUnitIds: string[];
  }) {
    const { run, orderId, shipmentUnitIds } = claimed;
    const caseRef = `case_${createHash('sha256').update(run.caseId).digest('hex').slice(0, 24)}`;
    const evidenceRef = `evidence_${createHash('sha256').update(`multi-vehicle:${orderId}`).digest('hex').slice(0, 24)}`;
    if (!this.multiVehicleSimulation)
      throw new Error('AGENT_MULTI_VEHICLE_SIMULATION_NOT_CONFIGURED');
    const context = createAgentExecutionContext(
      {
        run,
        references: {
          caseRef,
          orderRefs: [`order_${orderId.replace(/-/g, '').slice(0, 24)}`],
          candidateRefs: [],
          optionRefs: [],
          feasibleOptionRefs: [],
          evidenceRefs: [evidenceRef],
        },
      },
      this.clock(),
    );
    const summary = await this.bounded(
      this.multiVehicleSimulation.simulate(orderId, shipmentUnitIds, evidenceRef),
      Math.max(1, Date.parse(run.runDeadlineAt!) - Date.parse(this.clock()) - 5000),
    );
    const entries = [
      OfflineEvidenceEntrySchema.parse({
        evidenceRef,
        evidence: {
          schemaVersion: 1,
          evidenceId: randomUUID(),
          runId: run.runId,
          toolCallId: randomUUID(),
          toolName: 'simulate_multi_vehicle_split',
          leaseToken: run.leaseToken,
          observedAt: this.clock(),
          sourceUpdatedAt: null,
          inputFingerprint: summary.inputFingerprint,
          outputFingerprint: createHash('sha256')
            .update(JSON.stringify(summary))
            .digest('hex'),
          redactionVersion: 1,
          durationMs: Math.max(
            0,
            Date.parse(this.clock()) - Date.parse(summary.snapshotAt),
          ),
          projection: {
            schemaVersion: 1,
            toolCallId: randomUUID(),
            evidenceRefs: [evidenceRef],
            status: summary.status === 'UNAVAILABLE' || summary.status === 'INCOMPLETE' ? 'ERROR' : 'OK',
            ...(summary.status === 'UNAVAILABLE' || summary.status === 'INCOMPLETE'
              ? {
                  toolName: 'simulate_multi_vehicle_split',
                  error: {
                    code: summary.reasonCodes[0] ?? 'MULTI_VEHICLE_SPLIT_INPUT_INCOMPLETE',
                    retryable: summary.status === 'UNAVAILABLE',
                  },
                }
              : {
                  data: {
                    toolName: 'simulate_multi_vehicle_split',
                    caseRef,
                    options: [],
                    checks: [
                      {
                        code: 'MULTI_VEHICLE_SPLIT_SIMULATION',
                        result: summary.status === 'FEASIBLE' ? 'PASS' : 'FAIL',
                        mandatory: true,
                        evidenceRefs: [evidenceRef],
                      },
                    ],
                  },
                }),
          },
        },
      }),
    ];
    const decision = OfflineDecisionResultSchema.parse({
      schemaVersion: 1,
      caseRef,
      kind: 'ADVISORY',
      actionable: false,
      reasoningMode: 'DETERMINISTIC',
      executionAuthority: false,
      persistent: false,
      requiresHumanApproval: true,
      liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
      preparedAt: this.clock(),
      evidenceRefs: entries.map((e) => e.evidenceRef),
      missingFields: [],
      unknownMandatoryConstraints: [],
      multiVehicleSplitSimulation: summary,
      reason:
        summary.status === 'FEASIBLE'
          ? 'MULTI_VEHICLE_SPLIT_PROPOSALS_AVAILABLE'
          : 'MULTI_VEHICLE_SPLIT_NO_FEASIBLE_PLAN',
    });
    return await this.decisions.completeWithDecision(context, decision, entries);
  }
}
