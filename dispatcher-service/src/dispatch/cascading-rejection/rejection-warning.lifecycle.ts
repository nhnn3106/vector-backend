import { CASCADING_REJECTION_WINDOW_SECONDS } from '../../agent/contracts/agent-events';
import { OrderDispatchStatus } from '../../entities/statuses';

export type RejectionWarningLifecycle =
  'ACTIVE' | 'RESOLVED' | 'EXHAUSTED' | 'SUPERSEDED' | 'STALE';

/** Facts read from local dispatcher tables for one warning. */
export type LifecycleFacts = {
  streakStartedAt: Date;
  observedAt: Date;
  /** An ACCEPTED outcome of the same scope after the streak start. */
  acceptedAfterStart: boolean;
  /** dispatcher_orders.dispatch_status; null when the row is missing. */
  orderDispatchStatus: string | null;
  /** A manifest with this parent was marked RETRY_EXHAUSTED after the warning. */
  exhaustedAfterWarning: boolean;
  newerWarningForParent: boolean;
  /** A later outcome of the same parent with a different (or unknown) scope. */
  newerOutcomeOtherScope: boolean;
};

/**
 * Applies the spec's priority order RESOLVED > EXHAUSTED > SUPERSEDED > STALE
 * > ACTIVE. A missing order row cannot prove or disprove cancellation, so any
 * result other than a ledger-proven acceptance is reported as unverified.
 */
export function deriveLifecycle(facts: LifecycleFacts): {
  lifecycle: RejectionWarningLifecycle;
  lifecycleVerified: boolean;
} {
  if (facts.acceptedAfterStart)
    return { lifecycle: 'RESOLVED', lifecycleVerified: true };
  const verified = facts.orderDispatchStatus !== null;
  const lifecycle: RejectionWarningLifecycle =
    facts.orderDispatchStatus === OrderDispatchStatus.CANCELED
      ? 'RESOLVED'
      : facts.exhaustedAfterWarning
        ? 'EXHAUSTED'
        : facts.newerWarningForParent || facts.newerOutcomeOtherScope
          ? 'SUPERSEDED'
          : facts.observedAt.getTime() >
              facts.streakStartedAt.getTime() +
                CASCADING_REJECTION_WINDOW_SECONDS * 1000
            ? 'STALE'
            : 'ACTIVE';
  return { lifecycle, lifecycleVerified: verified };
}
