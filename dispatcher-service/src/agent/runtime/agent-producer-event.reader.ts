import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  CASCADING_REJECTION_WINDOW_SECONDS,
  CascadingRejectionEventSchema,
  NoSingleVehicleCapacityEventSchema,
  RedispatchExhaustedEventSchema,
  parseAgentEvent,
  type AgentEventInput,
  type CascadingRejectionEvent,
  type NoSingleVehicleCapacityEvent,
  type RedispatchExhaustedEvent,
} from '../contracts/agent-events';
import { FingerprintSchema, UuidSchema } from '../contracts/agent.schemas';
import {
  RejectionReasonCodeSchema,
  type RejectionWarningLifecycle,
} from '../contracts/cascading-rejection-advisory.schemas';
import type { CascadingEvidence } from '../decision/cascading-rejection.advisory';

const EPISODE_CAP = 100;
const asDate = z.preprocess(
  (value) => (value instanceof Date ? value : new Date(String(value))),
  z.date().refine((date) => !Number.isNaN(date.getTime())),
);
const WarningRowSchema = z.object({
  id: UuidSchema,
  source_manifest_id: UuidSchema,
  parent_order_id: UuidSchema,
  shipment_unit_ids: z.array(UuidSchema).min(1).max(100),
  scope_fingerprint: FingerprintSchema,
  streak_start_outcome_id: UuidSchema,
  threshold_outcome_ids: z.array(UuidSchema).min(2).max(100),
  threshold_snapshot: z.object({
    rejectionCount: z.int(),
    distinctDriverCount: z.int(),
    windowSeconds: z.literal(CASCADING_REJECTION_WINDOW_SECONDS),
    offerAttempt: z.int(),
    maxRedispatchAttempts: z.int(),
    streakStartedAt: z.string(),
  }),
  created_at: asDate,
  db_now: asDate,
});
type WarningRow = z.infer<typeof WarningRowSchema>;
// reason_note is deliberately never selected: driver free text stays in the dispatcher.
const OutcomeRowSchema = z.object({
  id: UuidSchema,
  seq: z.string().regex(/^[1-9]\d*$/),
  parent_order_id: UuidSchema,
  scope_fingerprint: FingerprintSchema.nullable(),
  driver_id: UuidSchema.nullable(),
  outcome: z.enum(['DRIVER_REJECTED', 'OFFER_TIMEOUT', 'ACCEPTED']),
  reason_code: RejectionReasonCodeSchema.nullable(),
});
type OutcomeRow = z.infer<typeof OutcomeRowSchema>;
const lower = (values: readonly string[]) => values.map((v) => v.toLowerCase());

/** Inject only an authenticated read-only connection to the producer's existing
 * outbox. No business DataSource creation or startup registration occurs here. */
export class AgentProducerEventReader {
  constructor(
    private readonly read: (
      sql: string,
      parameters: readonly string[],
    ) => Promise<unknown>,
  ) {}
  async retainedByManifest(
    manifestIdInput: string,
  ): Promise<RedispatchExhaustedEvent> {
    const manifestId = UuidSchema.parse(manifestIdInput).toLowerCase();
    const rows = z
      .array(z.strictObject({ payload: RedispatchExhaustedEventSchema }))
      .length(1)
      .parse(
        await this.read(
          `SELECT payload FROM public.stop_status_event_outbox
       WHERE aggregate_type='Manifest' AND aggregate_id=$1 AND event_type='dispatch.redispatch_exhausted.v1' LIMIT 2`,
          [manifestId],
        ),
      );
    const event = rows[0].payload;
    if (event.manifestId.toLowerCase() !== manifestId)
      throw new Error('AGENT_PRODUCER_SCOPE');
    return event;
  }
  /** Looked up by event id: one order may retain several split events, each after its cooldown. */
  async retainedSplitEvent(
    eventIdInput: string,
    orderIdInput: string,
  ): Promise<NoSingleVehicleCapacityEvent> {
    const eventId = UuidSchema.parse(eventIdInput).toLowerCase();
    const orderId = UuidSchema.parse(orderIdInput).toLowerCase();
    const rows = z
      .array(
        z.strictObject({ payload: NoSingleVehicleCapacityEventSchema }),
      )
      .length(1)
      .parse(
        await this.read(
          `SELECT payload FROM public.stop_status_event_outbox
       WHERE id=$1 AND aggregate_type='Order' AND aggregate_id=$2 AND event_type='dispatch.no_single_vehicle_capacity.v1' LIMIT 2`,
          [eventId, orderId],
        ),
      );
    const event = rows[0].payload;
    if (
      event.eventId.toLowerCase() !== eventId ||
      event.orderId.toLowerCase() !== orderId
    )
      throw new Error('AGENT_PRODUCER_SCOPE');
    return event;
  }
  async attestEvent(input: AgentEventInput): Promise<void> {
    const event = parseAgentEvent(input);
    const retained =
      event.eventType === 'dispatch.no_single_vehicle_capacity.v1'
        ? await this.retainedSplitEvent(event.eventId, event.orderId)
        : await this.retainedByManifest(event.manifestId);
    if (!isDeepStrictEqual(event, retained))
      throw new Error('AGENT_PRODUCER_EVENT_MISMATCH');
  }

  /** Separate from the Manifest query: a RejectionWarning aggregate has its own key. */
  async retainedByWarning(
    warningIdInput: string,
  ): Promise<CascadingRejectionEvent> {
    const warningId = UuidSchema.parse(warningIdInput).toLowerCase();
    const rows = z
      .array(z.strictObject({ payload: CascadingRejectionEventSchema }))
      .length(1)
      .parse(
        await this.read(
          `SELECT payload FROM public.stop_status_event_outbox
       WHERE aggregate_type='RejectionWarning' AND aggregate_id=$1 AND event_type='dispatch.cascading_rejection.v1' LIMIT 2`,
          [warningId],
        ),
      );
    const event = rows[0].payload;
    if (event.warningId.toLowerCase() !== warningId)
      throw new Error('AGENT_PRODUCER_SCOPE');
    return event;
  }
  private async warningRow(warningId: string): Promise<WarningRow | null> {
    const rows = z
      .array(WarningRowSchema)
      .max(1)
      .parse(
        await this.read(
          `SELECT w.id, w.source_manifest_id, w.parent_order_id, w.shipment_unit_ids,
            w.scope_fingerprint, w.streak_start_outcome_id, w.threshold_outcome_ids,
            w.threshold_snapshot, w.created_at, now() AS db_now
       FROM public.dispatch_rejection_warnings w WHERE w.id=$1`,
          [warningId],
        ),
      );
    return rows[0] ?? null;
  }
  private async outcomesByIds(ids: readonly string[]): Promise<OutcomeRow[]> {
    return z
      .array(OutcomeRowSchema)
      .max(100)
      .parse(
        await this.read(
          `SELECT id, seq::text AS seq, parent_order_id, scope_fingerprint, driver_id, outcome, reason_code
       FROM public.dispatch_offer_outcomes WHERE id = ANY($1::uuid[]) ORDER BY seq`,
          [`{${ids.join(',')}}`],
        ),
      );
  }

  /** Message claims are never trusted: the outbox payload, the retained warning
   * and the immutable outcome ledger must all agree with the delivered event. */
  async attestCascadingEvent(input: CascadingRejectionEvent): Promise<void> {
    const event = CascadingRejectionEventSchema.parse(input);
    const mismatch = () => new Error('AGENT_PRODUCER_EVENT_MISMATCH');
    const retained = await this.retainedByWarning(event.warningId);
    if (!isDeepStrictEqual(event, retained)) throw mismatch();
    const warning = await this.warningRow(event.warningId.toLowerCase());
    const snapshot = warning?.threshold_snapshot;
    if (
      !warning ||
      !snapshot ||
      warning.source_manifest_id.toLowerCase() !==
        event.manifestId.toLowerCase() ||
      warning.parent_order_id.toLowerCase() !==
        event.parentOrderId.toLowerCase() ||
      !isDeepStrictEqual(
        lower(warning.shipment_unit_ids),
        lower(event.shipmentUnitIds),
      ) ||
      warning.scope_fingerprint !== event.scopeFingerprint ||
      warning.streak_start_outcome_id.toLowerCase() !==
        event.streakStartOutcomeId.toLowerCase() ||
      !isDeepStrictEqual(
        lower(warning.threshold_outcome_ids),
        lower(event.thresholdOutcomeIds),
      ) ||
      snapshot.rejectionCount !== event.rejectionCount ||
      snapshot.distinctDriverCount !== event.distinctDriverCount ||
      snapshot.offerAttempt !== event.offerAttempt ||
      snapshot.maxRedispatchAttempts !== event.maxRedispatchAttempts
    )
      throw mismatch();
    const outcomes = await this.outcomesByIds(lower(event.thresholdOutcomeIds));
    const drivers = new Set(
      outcomes
        .map((row) => row.driver_id?.toLowerCase())
        .filter((id): id is string => !!id),
    );
    if (
      outcomes.length !== event.thresholdOutcomeIds.length ||
      // Rows are ordered by committed sequence: it must be the threshold order.
      !isDeepStrictEqual(
        lower(outcomes.map((row) => row.id)),
        lower(event.thresholdOutcomeIds),
      ) ||
      outcomes.some(
        (row) =>
          row.outcome !== 'DRIVER_REJECTED' ||
          row.scope_fingerprint !== event.scopeFingerprint ||
          row.parent_order_id.toLowerCase() !==
            event.parentOrderId.toLowerCase(),
      ) ||
      drivers.size < 2 ||
      drivers.size !== event.distinctDriverCount
    )
      throw mismatch();
  }

  /** Re-reads the recorded episode and its lifecycle projection at investigation
   * time (Logic 9/10). Lifecycle rules match the dispatcher warning endpoint. */
  async cascadingEvidence(
    warningIdInput: string,
  ): Promise<Omit<CascadingEvidence, 'order'> & { scopeFingerprint: string }> {
    const warningId = UuidSchema.parse(warningIdInput).toLowerCase();
    const warning = await this.warningRow(warningId);
    if (!warning) throw new Error('AGENT_CASCADING_WARNING_MISSING');
    const parentOrderId = warning.parent_order_id.toLowerCase();
    const start = warning.streak_start_outcome_id.toLowerCase();
    const after = z
      .array(OutcomeRowSchema)
      .max(EPISODE_CAP + 1)
      .parse(
        await this.read(
          `SELECT id, seq::text AS seq, parent_order_id, scope_fingerprint, driver_id, outcome, reason_code
       FROM public.dispatch_offer_outcomes
       WHERE parent_order_id=$1 AND seq >= (SELECT seq FROM public.dispatch_offer_outcomes WHERE id=$2)
       ORDER BY seq LIMIT ${EPISODE_CAP + 1}`,
          [parentOrderId, start],
        ),
      );
    if (after[0]?.id.toLowerCase() !== start)
      throw new Error('AGENT_CASCADING_LEDGER_INCONSISTENT');
    const sameScope = after.filter(
      (row) => row.scope_fingerprint === warning.scope_fingerprint,
    );
    const breakAt = sameScope.findIndex(
      (row) => row.outcome !== 'DRIVER_REJECTED',
    );
    // Without a breaking outcome inside the bounded read, a longer streak may
    // exist: never claim a complete history (spec test 15).
    if (breakAt === -1 && after.length > EPISODE_CAP)
      throw new Error('REJECTION_HISTORY_INCOMPLETE');
    const episode = breakAt === -1 ? sameScope : sameScope.slice(0, breakAt);
    if (
      episode.length < 2 ||
      episode.some((row) => row.reason_code === null) ||
      !isDeepStrictEqual(
        lower(
          episode
            .slice(0, warning.threshold_outcome_ids.length)
            .map((r) => r.id),
        ),
        lower(warning.threshold_outcome_ids),
      )
    )
      throw new Error('AGENT_CASCADING_LEDGER_INCONSISTENT');
    const breaker = breakAt === -1 ? null : sameScope[breakAt];
    const lifecycle = await this.lifecycle(warning, {
      acceptedAfterStart: sameScope.some((row) => row.outcome === 'ACCEPTED'),
      newerOutcomeOtherScope:
        after.length <= EPISODE_CAP &&
        after.some(
          (row) => row.scope_fingerprint !== warning.scope_fingerprint,
        ),
      complete: after.length <= EPISODE_CAP,
    });
    return {
      warning: {
        id: warning.id.toLowerCase(),
        parentOrderId,
        shipmentUnitIds: lower(warning.shipment_unit_ids),
      },
      scopeFingerprint: warning.scope_fingerprint,
      rejections: episode.map((row) => ({
        id: row.id.toLowerCase(),
        driverId: row.driver_id?.toLowerCase() ?? null,
        reasonCode: row.reason_code!,
      })),
      timeoutCount: breaker?.outcome === 'OFFER_TIMEOUT' ? 1 : 0,
      evidenceSnapshotAt: warning.db_now.toISOString(),
      lifecycle,
    };
  }

  /** RESOLVED > EXHAUSTED > SUPERSEDED > STALE > ACTIVE. Missing facts yield an
   * unverified (null) lifecycle instead of an unsupported resolution claim. */
  private async lifecycle(
    warning: WarningRow,
    ledger: {
      acceptedAfterStart: boolean;
      newerOutcomeOtherScope: boolean;
      complete: boolean;
    },
  ): Promise<{
    lifecycle: RejectionWarningLifecycle | null;
    observedAt: string;
  }> {
    const facts = z
      .array(
        z.object({
          dispatch_status: z.string().nullable(),
          exhausted: z.boolean(),
          newer_warning: z.boolean(),
          db_now: asDate,
        }),
      )
      .length(1)
      .parse(
        await this.read(
          `SELECT (SELECT dispatch_status FROM public.dispatcher_orders WHERE order_id=$1) AS dispatch_status,
            EXISTS (SELECT 1 FROM public.manifests m JOIN public.manifest_stops s ON s.manifest_id=m.id
              WHERE s.order_id=$1 AND s.stop_type='PICKUP' AND m.offer_resolution='RETRY_EXHAUSTED'
                AND m.updated_at >= w.created_at) AS exhausted,
            EXISTS (SELECT 1 FROM public.dispatch_rejection_warnings x
              WHERE x.parent_order_id=$1 AND x.created_at > w.created_at) AS newer_warning,
            now() AS db_now
       FROM public.dispatch_rejection_warnings w WHERE w.id=$2`,
          [warning.parent_order_id.toLowerCase(), warning.id.toLowerCase()],
        ),
      )[0];
    const observedAt = facts.db_now.toISOString();
    if (ledger.acceptedAfterStart) return { lifecycle: 'RESOLVED', observedAt };
    if (facts.dispatch_status === null || !ledger.complete)
      return { lifecycle: null, observedAt };
    const streakStartedAt = Date.parse(
      warning.threshold_snapshot.streakStartedAt,
    );
    const lifecycle: RejectionWarningLifecycle =
      facts.dispatch_status === 'CANCELED'
        ? 'RESOLVED'
        : facts.exhausted
          ? 'EXHAUSTED'
          : facts.newer_warning || ledger.newerOutcomeOtherScope
            ? 'SUPERSEDED'
            : facts.db_now.getTime() >
                streakStartedAt + CASCADING_REJECTION_WINDOW_SECONDS * 1000
              ? 'STALE'
              : 'ACTIVE';
    return { lifecycle, observedAt };
  }
}
