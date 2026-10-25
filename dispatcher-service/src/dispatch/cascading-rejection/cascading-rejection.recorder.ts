import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { EntityManager } from 'typeorm';
import {
  CASCADING_REJECTION_WINDOW_SECONDS,
  CascadingRejectionEventSchema,
} from '../../agent/contracts/agent-events';
import type { DispatchOfferOutcomeKind } from '../../entities/dispatch-offer-outcome.entity';
import type { RejectionWarningSnapshot } from '../../entities/dispatch-rejection-warning.entity';
import type { Manifest } from '../../entities/manifest.entity';
import type { ManifestStop } from '../../entities/manifest-stop.entity';
import type { RejectionReport } from '../dto/reject-manifest.dto';
import { deriveOfferScopes, type OfferScope } from './offer-scope';

export const CASCADING_REJECTION_EVENT_TYPE = 'dispatch.cascading_rejection.v1';
/** One more than the episode cap, so a full window can be told apart. */
const STREAK_READ_LIMIT = 101;

type OfferSource = Pick<
  Manifest,
  'id' | 'driverId' | 'vehicleId' | 'offerAttempt'
> & {
  stops: Pick<ManifestStop, 'orderId' | 'stopType' | 'shipmentUnitIds'>[];
};
type InsertedOutcome = { id: string; createdAt: Date };
type WindowRow = {
  id: string;
  outcome: DispatchOfferOutcomeKind;
  driver_id: string | null;
  created_at: Date;
};

export function cascadingRejectionEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.DISPATCH_CASCADING_REJECTION_ENABLED === 'true';
}

/**
 * Writes the immutable offer-outcome ledger and, for an active rejection
 * streak, its single early warning plus outbox event. Every method runs inside
 * the caller's transaction, after the caller has locked the parent order rows
 * (sorted) and won the manifest status transition.
 */
export class CascadingRejectionRecorder {
  private readonly logger = new Logger(CascadingRejectionRecorder.name);

  constructor(private readonly maxRedispatchAttempts: number) {}

  async recordClose(
    manager: EntityManager,
    manifest: OfferSource,
    outcome: Exclude<DispatchOfferOutcomeKind, 'ACCEPTED'>,
    report: RejectionReport | null,
  ): Promise<void> {
    // Timeout is a system outcome and never carries a driver reason.
    const reason = outcome === 'DRIVER_REJECTED' ? report : null;
    for (const scope of deriveOfferScopes(manifest.stops)) {
      const inserted = await this.insertOutcome(
        manager,
        manifest,
        scope,
        outcome,
        reason,
      );
      if (outcome === 'DRIVER_REJECTED' && scope.scopeStatus === 'KNOWN')
        await this.evaluateStreak(manager, manifest, scope, inserted);
    }
  }

  async recordAcceptance(
    manager: EntityManager,
    manifest: OfferSource,
  ): Promise<void> {
    for (const scope of deriveOfferScopes(manifest.stops))
      await this.insertOutcome(manager, manifest, scope, 'ACCEPTED', null);
  }

  private async insertOutcome(
    manager: EntityManager,
    manifest: OfferSource,
    scope: OfferScope,
    outcome: DispatchOfferOutcomeKind,
    reason: RejectionReport | null,
  ): Promise<InsertedOutcome> {
    const rows: { id: string; created_at: Date }[] = await manager.query(
      `INSERT INTO public.dispatch_offer_outcomes
         (id, manifest_id, parent_order_id, shipment_unit_ids, scope_status,
          scope_fingerprint, driver_id, vehicle_id, outcome, reason_code,
          reason_note, offer_attempt)
       VALUES ($1, $2, $3, $4::uuid[], $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, created_at`,
      [
        randomUUID(),
        manifest.id,
        scope.parentOrderId,
        scope.shipmentUnitIds,
        scope.scopeStatus,
        scope.scopeFingerprint,
        manifest.driverId ?? null,
        manifest.vehicleId ?? null,
        outcome,
        reason?.reasonCode ?? null,
        reason?.reasonNote ?? null,
        this.offerAttempt(manifest),
      ],
    );
    return { id: rows[0].id, createdAt: rows[0].created_at };
  }

  private async evaluateStreak(
    manager: EntityManager,
    manifest: OfferSource,
    scope: OfferScope,
    current: InsertedOutcome,
  ): Promise<void> {
    // Newest first. The parent lock held by the caller makes seq the committed
    // order of this scope, and the window is relative to database time.
    const rows: WindowRow[] = await manager.query(
      `SELECT id, outcome, driver_id, created_at
         FROM public.dispatch_offer_outcomes
        WHERE scope_fingerprint = $1
          AND created_at >= now() - make_interval(secs => $2)
        ORDER BY seq DESC
        LIMIT $3`,
      [
        scope.scopeFingerprint,
        CASCADING_REJECTION_WINDOW_SECONDS,
        STREAK_READ_LIMIT,
      ],
    );
    if (rows[0]?.id !== current.id) return;
    const breakAt = rows.findIndex((row) => row.outcome !== 'DRIVER_REJECTED');
    if (breakAt === -1 && rows.length === STREAK_READ_LIMIT) {
      this.logger.warn(
        `REJECTION_HISTORY_INCOMPLETE scope=${scope.scopeFingerprint} manifest=${manifest.id}`,
      );
      return;
    }
    const streak = (breakAt === -1 ? rows : rows.slice(0, breakAt)).reverse();
    const drivers = new Set(
      streak.map((row) => row.driver_id).filter((id): id is string => !!id),
    );
    const offerAttempt = this.offerAttempt(manifest);
    // A threshold reached only on the final attempt is left to exhaustion handling.
    if (drivers.size < 2 || offerAttempt >= this.maxRedispatchAttempts + 1)
      return;
    await this.createWarning(
      manager,
      manifest,
      scope,
      streak,
      drivers.size,
      current,
    );
  }

  private async createWarning(
    manager: EntityManager,
    manifest: OfferSource,
    scope: OfferScope,
    streak: WindowRow[],
    distinctDriverCount: number,
    current: InsertedOutcome,
  ): Promise<void> {
    const warningId = randomUUID();
    const eventId = randomUUID();
    const thresholdOutcomeIds = streak.map((row) => row.id);
    const snapshot: RejectionWarningSnapshot = {
      rejectionCount: streak.length,
      distinctDriverCount,
      windowSeconds: CASCADING_REJECTION_WINDOW_SECONDS,
      offerAttempt: this.offerAttempt(manifest),
      maxRedispatchAttempts: this.maxRedispatchAttempts,
      streakStartedAt: new Date(streak[0].created_at).toISOString(),
    };
    const event = CascadingRejectionEventSchema.parse({
      eventId,
      eventVersion: 1,
      eventType: CASCADING_REJECTION_EVENT_TYPE,
      aggregateType: 'RejectionWarning',
      warningId,
      manifestId: manifest.id,
      parentOrderId: scope.parentOrderId,
      shipmentUnitIds: scope.shipmentUnitIds,
      scopeFingerprint: scope.scopeFingerprint,
      streakStartOutcomeId: thresholdOutcomeIds[0],
      thresholdOutcomeIds,
      rejectionCount: snapshot.rejectionCount,
      distinctDriverCount,
      windowSeconds: CASCADING_REJECTION_WINDOW_SECONDS,
      offerAttempt: snapshot.offerAttempt,
      maxRedispatchAttempts: this.maxRedispatchAttempts,
      occurredAt: new Date(current.createdAt).toISOString(),
      // A new server-originated event, not a claimed upstream cause.
      correlationId: eventId,
      causationId: null,
    });
    // Later rejections in the same episode hit the unique key: no new warning.
    const inserted: { id: string }[] = await manager.query(
      `INSERT INTO public.dispatch_rejection_warnings
         (id, source_manifest_id, parent_order_id, shipment_unit_ids,
          scope_fingerprint, streak_start_outcome_id, threshold_outcome_ids,
          threshold_snapshot)
       VALUES ($1, $2, $3, $4::uuid[], $5, $6, $7::uuid[], $8::jsonb)
       ON CONFLICT ON CONSTRAINT uq_rejection_warning_episode DO NOTHING
       RETURNING id`,
      [
        warningId,
        manifest.id,
        scope.parentOrderId,
        scope.shipmentUnitIds,
        scope.scopeFingerprint,
        thresholdOutcomeIds[0],
        thresholdOutcomeIds,
        JSON.stringify(snapshot),
      ],
    );
    if (!inserted.length) return;
    await manager.query(
      `INSERT INTO stop_status_event_outbox
         (id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, 'RejectionWarning', $2, $3, $4::jsonb)`,
      [
        eventId,
        warningId,
        CASCADING_REJECTION_EVENT_TYPE,
        JSON.stringify(event),
      ],
    );
  }

  private offerAttempt(manifest: OfferSource): number {
    return Number.isSafeInteger(manifest.offerAttempt) &&
      manifest.offerAttempt > 0
      ? manifest.offerAttempt
      : 1;
  }
}
