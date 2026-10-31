import { createHash } from 'crypto';
import type { ManifestStop } from '../../entities/manifest-stop.entity';
import type { OfferScopeStatus } from '../../entities/dispatch-offer-outcome.entity';

export type OfferScope = {
  parentOrderId: string;
  shipmentUnitIds: string[];
  scopeStatus: OfferScopeStatus;
  scopeFingerprint: string | null;
};

export function scopeFingerprint(
  parentOrderId: string,
  shipmentUnitIds: string[],
): string {
  return createHash('sha256')
    .update(`${parentOrderId}\n${shipmentUnitIds.join(',')}`)
    .digest('hex');
}

/**
 * One scope per parent order, from the initial offer's pickup stops. Repeated
 * stops for a parent collapse into one sorted unit set. A pickup stop without
 * unit mapping makes the whole parent UNIT_SCOPE_UNKNOWN: it is never merged
 * with a known scope.
 */
export function deriveOfferScopes(
  stops: Pick<ManifestStop, 'orderId' | 'stopType' | 'shipmentUnitIds'>[],
): OfferScope[] {
  const byParent = new Map<string, { units: Set<string>; unknown: boolean }>();
  for (const stop of stops) {
    if (stop.stopType !== 'PICKUP' || !stop.orderId) continue;
    const parentOrderId = stop.orderId.toLowerCase();
    const entry = byParent.get(parentOrderId) ?? {
      units: new Set<string>(),
      unknown: false,
    };
    if (!stop.shipmentUnitIds?.length) entry.unknown = true;
    for (const id of stop.shipmentUnitIds ?? [])
      entry.units.add(id.toLowerCase());
    byParent.set(parentOrderId, entry);
  }
  return [...byParent.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([parentOrderId, { units, unknown }]) => {
      const shipmentUnitIds = [...units].sort();
      const known = !unknown && shipmentUnitIds.length <= 100;
      return {
        parentOrderId,
        shipmentUnitIds: known ? shipmentUnitIds : [],
        scopeStatus: known ? 'KNOWN' : 'UNIT_SCOPE_UNKNOWN',
        scopeFingerprint: known
          ? scopeFingerprint(parentOrderId, shipmentUnitIds)
          : null,
      };
    });
}
