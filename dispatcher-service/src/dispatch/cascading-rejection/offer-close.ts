import { NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { Manifest } from '../../entities/manifest.entity';
import { ManifestStop } from '../../entities/manifest-stop.entity';

export type CloseResolution = Exclude<
  Manifest['offerResolution'],
  'RETRY_EXHAUSTED' | null
>;

/**
 * Wins OFFERED -> REJECTED and cancels the pending stops in the caller's
 * transaction. Parent order rows are locked first, in sorted order, matching
 * acceptance (lockShipmentUnitReservations) so close and accept never form a
 * lock cycle. A lost race returns null and runs nothing else.
 */
export async function closeOfferInTransaction(
  manager: EntityManager,
  id: string,
  resolution: CloseResolution,
  onClosed?: (manager: EntityManager, manifest: Manifest) => Promise<void>,
): Promise<Manifest | null> {
  const manifest = await manager.findOne(Manifest, {
    where: { id },
    relations: { stops: true },
  });
  if (!manifest) throw new NotFoundException('Manifest not found');

  const parents = [
    ...new Set(
      (manifest.stops ?? [])
        .filter((stop) => stop.stopType === 'PICKUP' && stop.orderId)
        .map((stop) => stop.orderId.toLowerCase()),
    ),
  ].sort();
  if (parents.length)
    await manager.query(
      `SELECT order_id FROM public.dispatcher_orders
        WHERE order_id = ANY($1::uuid[]) ORDER BY order_id FOR UPDATE`,
      [parents],
    );

  const result = await manager
    .createQueryBuilder()
    .update(Manifest)
    .set({ status: 'REJECTED', offerResolution: resolution })
    .where('id = :id AND status = :offered', { id, offered: 'OFFERED' })
    .execute();
  if (!result.affected) return null;

  await manager
    .createQueryBuilder()
    .update(ManifestStop)
    .set({ status: 'CANCELED' })
    .where('manifest_id = :manifestId AND status = :pending', {
      manifestId: id,
      pending: 'PENDING',
    })
    .execute();
  manifest.status = 'REJECTED';
  manifest.offerResolution = resolution;
  manifest.stops.forEach((stop) => {
    if (stop.status === 'PENDING') stop.status = 'CANCELED';
  });
  if (onClosed) await onClosed(manager, manifest);
  return manifest;
}
