import type { DataSource } from 'typeorm';
import { AgentCase } from '../entities/agent-case.entity';
import { AgentRunRepository } from '../persistence/agent-run.repository';
import { AgentDecisionRepository } from '../persistence/agent-decision.repository';
import { UuidSchema } from '../contracts/agent.schemas';
import { AgentDecision } from '../entities/agent-decision.entity';
import { agentDecisionToEnvelope } from '../persistence/agent-decision.mapper';

export const CASCADING_EPISODE_KEY_PATTERN =
  /^cascading-rejection:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Operator view deliberately omits worker leases, config, evidence payloads and audit. */
export class AgentCaseReader {
  constructor(
    private readonly storage: DataSource,
    private readonly runs: AgentRunRepository,
    private readonly decisions: AgentDecisionRepository,
  ) {}
  /** Trusted storage contract for human approval; validates the immutable payload hash. */
  async approval(decisionId: string) {
    const row = await this.storage
      .getRepository(AgentDecision)
      .createQueryBuilder('decision')
      .addSelect('decision.snapshotText')
      .where('decision.id = :id', {
        id: UuidSchema.parse(decisionId).toLowerCase(),
      })
      .getOne();
    if (!row) return null;
    const decision = agentDecisionToEnvelope(row);
    const current = await this.runs.readCase(decision.caseId);
    if (
      !current ||
      (current.caseKind !== 'REDISPATCH_EXHAUSTED' &&
        current.caseKind !== 'MULTI_VEHICLE_SPLIT')
    )
      return null;
    const latest = current.runs[0];
    return {
      decision,
      decisionFingerprint: row.payloadFingerprint,
      caseKind: current.caseKind,
      sourceManifestId: current.sourceManifestId,
      sourceOrderId: current.sourceOrderId,
      current:
        current.state === 'OPEN' &&
        latest?.runId === decision.runId &&
        latest.status === 'SUCCEEDED' &&
        latest.outcome === 'ADVISORY',
    };
  }
  async read(caseIdInput: string) {
    const record = await this.runs.readCase(
      UuidSchema.parse(caseIdInput).toLowerCase(),
    );
    if (
      !record ||
      (record.caseKind !== 'REDISPATCH_EXHAUSTED' &&
        record.caseKind !== 'CASCADING_REJECTION')
    )
      return null;
    const run = record.runs[0] ?? null;
    const stored = run
      ? await this.decisions.readByRun(record.caseId, run.runId)
      : null;
    return {
      caseId: record.caseId,
      // Exhausted views keep their existing shape; only the new kind is tagged.
      ...(record.caseKind === 'CASCADING_REJECTION'
        ? {
            caseKind: record.caseKind,
            sourceWarningId: record.sourceWarningId,
          }
        : {}),
      sourceManifestId: record.sourceManifestId,
      state: record.state,
      run: run
        ? {
            runId: run.runId,
            status: run.status,
            outcome: run.outcome,
            createdAt: run.createdAt,
            finishedAt: run.finishedAt,
          }
        : null,
      decision:
        stored?.snapshot.kind === 'ADVISORY' &&
        run?.status === 'SUCCEEDED' &&
        run.outcome === 'ADVISORY'
          ? {
              decisionId: stored.decisionId,
              durable: stored.durable,
              storedAt: stored.storedAt,
              snapshot: stored.snapshot,
            }
          : null,
    };
  }
  /** Admin-web joins a dispatcher warning to its diagnosis by this key. */
  async byEpisode(episodeKeyInput: string) {
    if (!CASCADING_EPISODE_KEY_PATTERN.test(episodeKeyInput))
      throw new Error('AGENT_EPISODE_KEY_INVALID');
    const row = await this.storage.getRepository(AgentCase).findOne({
      where: { episodeKey: episodeKeyInput, caseKind: 'CASCADING_REJECTION' },
      select: { id: true },
    });
    return row ? this.read(row.id) : null;
  }
  async byManifest(manifestIdInput: string) {
    const row = await this.storage.getRepository(AgentCase).findOne({
      where: {
        sourceManifestId: UuidSchema.parse(manifestIdInput).toLowerCase(),
        caseKind: 'REDISPATCH_EXHAUSTED',
      },
      select: { id: true },
    });
    return row ? this.read(row.id) : null;
  }
  async recent(limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10)
      throw new Error('AGENT_READ_LIMIT_INVALID');
    const rows = await this.storage.getRepository(AgentCase).find({
      where: { caseKind: 'REDISPATCH_EXHAUSTED' },
      select: { id: true },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: limit,
    });
    return (await Promise.all(rows.map((row) => this.read(row.id)))).filter(
      (row) => row !== null,
    );
  }
}
