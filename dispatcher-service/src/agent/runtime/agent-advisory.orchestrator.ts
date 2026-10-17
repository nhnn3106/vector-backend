import { createHash, randomUUID } from 'node:crypto';
import { createAgentExecutionContext } from '../contracts/agent-context';
import {
  RedispatchExhaustedEventSchema,
  type RedispatchExhaustedEvent,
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
import { UuidSchema } from '../contracts/agent.schemas';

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
    const event = RedispatchExhaustedEventSchema.parse(input);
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
      const decision = decideOfflineDispatch(
        OfflineDecisionInputSchema.parse({
          snapshot: investigation.snapshot,
          investigation: entries,
          simulation: null,
        }),
        context,
        { now: this.clock },
      );
      return await this.decisions.completeWithDecision(
        context,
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
}
