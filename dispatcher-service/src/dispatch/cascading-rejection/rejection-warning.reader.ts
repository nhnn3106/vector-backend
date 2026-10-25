import { z } from 'zod';
import type { DataSource } from 'typeorm';
import { UuidSchema } from '../../agent/contracts/agent.schemas';
import type { DispatchOfferOutcomeKind } from '../../entities/dispatch-offer-outcome.entity';
import type { RejectionWarningSnapshot } from '../../entities/dispatch-rejection-warning.entity';
import {
  REJECTION_REASON_CODES,
  type RejectionReasonCode,
} from '../dto/reject-manifest.dto';
import {
  deriveLifecycle,
  type RejectionWarningLifecycle,
} from './rejection-warning.lifecycle';

export const RejectionWarningQuerySchema = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.int().min(1).max(50))
    .optional()
    .default(20),
  parentOrderId: UuidSchema.transform((id) => id.toLowerCase()).optional(),
});
export type RejectionWarningQuery = z.infer<typeof RejectionWarningQuerySchema>;

/** Matches the episode cap used when the warning was created. */
const EPISODE_CAP = 100;
/** Bounds the outcome read across all listed warnings. */
const OUTCOME_READ_CAP = 5000;

export type RejectionWarningTimelineEntry = {
  outcomeId: string;
  outcome: DispatchOfferOutcomeKind;
  reasonCode: RejectionReasonCode | null;
  /** Driver free text: render as plain text only. */
  reasonNote: string | null;
  driverId: string | null;
  manifestId: string;
  at: string;
};

export type RejectionWarningView = {
  warningId: string;
  sourceManifestId: string;
  parentOrderId: string;
  shipmentUnitIds: string[];
  createdAt: string;
  threshold: RejectionWarningSnapshot & { outcomeIds: string[] };
  current: {
    rejectionCount: number;
    distinctDriverCount: number;
    timeoutCount: number;
    reportedReasons: Record<RejectionReasonCode, number>;
  };
  timeline: RejectionWarningTimelineEntry[];
  lifecycle: RejectionWarningLifecycle;
  lifecycleVerified: boolean;
  observedAt: string;
  /** Diagnostics live in agent storage and are read from the agent host. */
  agentCaseId: null;
  diagnosticStatus: 'UNKNOWN';
};

type WarningRow = {
  id: string;
  source_manifest_id: string;
  parent_order_id: string;
  shipment_unit_ids: string[];
  scope_fingerprint: string;
  streak_start_outcome_id: string;
  threshold_outcome_ids: string[];
  threshold_snapshot: RejectionWarningSnapshot;
  created_at: Date;
  db_now: Date;
};
type OutcomeRow = {
  id: string;
  seq: string;
  manifest_id: string;
  parent_order_id: string;
  scope_fingerprint: string | null;
  driver_id: string | null;
  outcome: DispatchOfferOutcomeKind;
  reason_code: RejectionReasonCode | null;
  reason_note: string | null;
  created_at: Date;
};

/**
 * Read projection for the admin dispatch board. A fixed number of local
 * queries per request (no per-warning or cross-service calls); counts and
 * lifecycle are computed now, the threshold snapshot is returned as stored.
 */
export class RejectionWarningReader {
  constructor(private readonly dataSource: DataSource) {}

  async list(query: RejectionWarningQuery): Promise<RejectionWarningView[]> {
    const warnings = await this.dataSource.query<WarningRow[]>(
      `SELECT w.*, now() AS db_now FROM public.dispatch_rejection_warnings w
        WHERE ($2::uuid IS NULL OR w.parent_order_id = $2::uuid)
        ORDER BY w.created_at DESC, w.id DESC LIMIT $1`,
      [query.limit, query.parentOrderId ?? null],
    );
    if (!warnings.length) return [];
    const parents = [...new Set(warnings.map((w) => w.parent_order_id))];
    const starts = warnings.map((w) => w.streak_start_outcome_id);

    const [outcomes, orders, exhausted, latestWarnings] = await Promise.all([
      this.dataSource.query<OutcomeRow[]>(
        `SELECT id, seq::text AS seq, manifest_id, parent_order_id, scope_fingerprint,
                driver_id, outcome, reason_code, reason_note, created_at
           FROM public.dispatch_offer_outcomes
          WHERE parent_order_id = ANY($1::uuid[])
            AND seq >= (SELECT min(seq) FROM public.dispatch_offer_outcomes
                         WHERE id = ANY($2::uuid[]))
          ORDER BY seq LIMIT $3`,
        [parents, starts, OUTCOME_READ_CAP + 1],
      ),
      this.dataSource.query<{ order_id: string; dispatch_status: string }[]>(
        `SELECT order_id, dispatch_status FROM public.dispatcher_orders
          WHERE order_id = ANY($1::uuid[])`,
        [parents],
      ),
      // manifests.updated_at has no time zone; compare in SQL the same way
      // the existing cooldown query compares it with NOW().
      this.dataSource.query<{ id: string }[]>(
        `SELECT w.id FROM public.dispatch_rejection_warnings w
          WHERE w.id = ANY($1::uuid[]) AND EXISTS (
            SELECT 1 FROM public.manifests m
              JOIN public.manifest_stops s ON s.manifest_id = m.id
             WHERE s.order_id = w.parent_order_id AND s.stop_type = 'PICKUP'
               AND m.offer_resolution = 'RETRY_EXHAUSTED'
               AND m.updated_at >= w.created_at)`,
        [warnings.map((w) => w.id)],
      ),
      this.dataSource.query<{ parent_order_id: string; latest: Date }[]>(
        `SELECT parent_order_id, max(created_at) AS latest
           FROM public.dispatch_rejection_warnings
          WHERE parent_order_id = ANY($1::uuid[]) GROUP BY parent_order_id`,
        [parents],
      ),
    ]);

    // A truncated outcome read cannot support any lifecycle claim.
    const outcomesComplete = outcomes.length <= OUTCOME_READ_CAP;
    const statusByParent = new Map(
      orders.map((row) => [row.order_id, row.dispatch_status]),
    );
    const exhaustedIds = new Set(exhausted.map((row) => row.id));
    const latestByParent = new Map(
      latestWarnings.map((row) => [row.parent_order_id, new Date(row.latest)]),
    );
    const byParent = new Map<string, OutcomeRow[]>();
    for (const row of outcomes.slice(0, OUTCOME_READ_CAP))
      byParent.set(row.parent_order_id, [
        ...(byParent.get(row.parent_order_id) ?? []),
        row,
      ]);

    return warnings.map((warning) => {
      const parentRows = byParent.get(warning.parent_order_id) ?? [];
      const startIndex = parentRows.findIndex(
        (row) => row.id === warning.streak_start_outcome_id,
      );
      const after = startIndex === -1 ? [] : parentRows.slice(startIndex);
      const sameScope = after.filter(
        (row) => row.scope_fingerprint === warning.scope_fingerprint,
      );
      const breakAt = sameScope.findIndex(
        (row) => row.outcome !== 'DRIVER_REJECTED',
      );
      const episode = (
        breakAt === -1 ? sameScope : sameScope.slice(0, breakAt)
      ).slice(0, EPISODE_CAP);
      const breaker = breakAt === -1 ? null : sameScope[breakAt];
      const reportedReasons = Object.fromEntries(
        REJECTION_REASON_CODES.map((code) => [code, 0]),
      ) as Record<RejectionReasonCode, number>;
      for (const row of episode)
        if (row.reason_code) reportedReasons[row.reason_code] += 1;
      const observedAt = new Date(warning.db_now);
      const { lifecycle, lifecycleVerified } = deriveLifecycle({
        streakStartedAt: new Date(warning.threshold_snapshot.streakStartedAt),
        observedAt,
        acceptedAfterStart: sameScope.some((row) => row.outcome === 'ACCEPTED'),
        orderDispatchStatus:
          statusByParent.get(warning.parent_order_id) ?? null,
        exhaustedAfterWarning: exhaustedIds.has(warning.id),
        newerWarningForParent:
          (latestByParent.get(warning.parent_order_id)?.getTime() ?? -1) >
          new Date(warning.created_at).getTime(),
        newerOutcomeOtherScope: after.some(
          (row) => row.scope_fingerprint !== warning.scope_fingerprint,
        ),
      });
      return {
        warningId: warning.id,
        sourceManifestId: warning.source_manifest_id,
        parentOrderId: warning.parent_order_id,
        shipmentUnitIds: warning.shipment_unit_ids,
        createdAt: new Date(warning.created_at).toISOString(),
        threshold: {
          ...warning.threshold_snapshot,
          outcomeIds: warning.threshold_outcome_ids,
        },
        current: {
          rejectionCount: episode.length,
          distinctDriverCount: new Set(
            episode.map((row) => row.driver_id).filter(Boolean),
          ).size,
          timeoutCount: breaker?.outcome === 'OFFER_TIMEOUT' ? 1 : 0,
          reportedReasons,
        },
        timeline: [...episode, ...(breaker ? [breaker] : [])].map((row) => ({
          outcomeId: row.id,
          outcome: row.outcome,
          reasonCode: row.reason_code,
          reasonNote: row.reason_note,
          driverId: row.driver_id,
          manifestId: row.manifest_id,
          at: new Date(row.created_at).toISOString(),
        })),
        lifecycle,
        lifecycleVerified:
          lifecycleVerified && outcomesComplete && startIndex !== -1,
        observedAt: observedAt.toISOString(),
        agentCaseId: null,
        diagnosticStatus: 'UNKNOWN',
      };
    });
  }
}
