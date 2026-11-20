import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { OrderDispatchStatus } from '../entities/statuses';
import { AddonOfferStatus, LIVE_MANIFEST_STATUSES, StopStatus, toSqlInList } from '../entities/statuses';

export type ShipmentUnitScope = {
  orderId: string;
  shipmentUnitIds?: string[] | null;
};

/** All competing writers must call this in their own final persistence transaction. */
export async function lockShipmentUnitReservations(
  manager: EntityManager,
  scopes: ShipmentUnitScope[],
  exclude: { manifestId?: string; addonOfferId?: string } = {},
): Promise<void> {
  try {
    await validateReservations(manager, scopes, exclude);
  } catch (error) {
    if (
      ['55P03', '40P01', '40001'].includes(
        (error as { code?: string })?.code ?? '',
      )
    )
      throw new ConflictException('UNIT_RESERVATION_BUSY');
    throw error;
  }
}

async function validateReservations(
  manager: EntityManager,
  scopes: ShipmentUnitScope[],
  exclude: { manifestId?: string; addonOfferId?: string },
): Promise<void> {
  if (!manager.queryRunner?.isTransactionActive || !scopes.length)
    throw new ConflictException('UNIT_RESERVATION_TRANSACTION_REQUIRED');
  const isolation = await manager.query('SHOW transaction_isolation');
  if (isolation[0]?.transaction_isolation !== 'read committed')
    throw new ConflictException('UNIT_RESERVATION_ISOLATION_REQUIRED');
  await manager.query("SET LOCAL lock_timeout = '3s'");
  scopes = scopes.map((scope) => ({
    orderId: scope.orderId.toLowerCase(),
    shipmentUnitIds:
      scope.shipmentUnitIds?.map((id) => id.toLowerCase()) ?? null,
  }));
  const parents = [...new Set(scopes.map((scope) => scope.orderId))].sort();
  if (parents.some((id) => !id))
    throw new ConflictException('UNIT_RESERVATION_IDENTITY_REQUIRED');

  // Stable lock order prevents cycles between requests spanning several parents.
  // Missing rows cannot be protected by SELECT FOR UPDATE: fail closed.
  const rows: { order_id: string; dispatch_status: string }[] =
    await manager.query(
      `SELECT order_id, dispatch_status FROM public.dispatcher_orders
     WHERE order_id = ANY($1::uuid[]) ORDER BY order_id FOR UPDATE`,
      [parents],
    );
  if (rows.length !== parents.length)
    throw new ConflictException('UNIT_RESERVATION_PARENT_MISSING');
  if (rows.some((row) => row.dispatch_status === OrderDispatchStatus.CANCELED))
    throw new ConflictException('ORDER_NOT_ELIGIBLE');

  const active: ShipmentUnitScope[] = await manager.query(
    `SELECT s.order_id AS "orderId", s.shipment_unit_ids AS "shipmentUnitIds"
     FROM public.manifest_stops s JOIN public.manifests m ON m.id=s.manifest_id
     WHERE s.order_id=ANY($1::uuid[]) AND m.status IN (${toSqlInList(LIVE_MANIFEST_STATUSES)})
       AND s.status NOT IN (${toSqlInList([StopStatus.FAILED, StopStatus.CANCELED])})
       AND ($2::uuid IS NULL OR m.id<>$2::uuid)`,
    [parents, exclude.manifestId ?? null],
  );
  const overlaps = (left: ShipmentUnitScope, right: ShipmentUnitScope) =>
    left.orderId === right.orderId &&
    (!left.shipmentUnitIds?.length ||
      !right.shipmentUnitIds?.length ||
      left.shipmentUnitIds.some((id) => right.shipmentUnitIds!.includes(id)));
  if (scopes.some((scope) => active.some((claim) => overlaps(scope, claim))))
    throw new ConflictException('SHIPMENT_UNIT_ALREADY_RESERVED');

  const pending: {
    new_order_ids: string[];
    new_order_snapshots: {
      orderId: string;
      parentOrderId?: string;
      shipmentUnitId?: string;
    }[];
  }[] = await manager.query(
    `SELECT new_order_ids, new_order_snapshots FROM public.manifest_addon_offers
     WHERE status='${AddonOfferStatus.PENDING}' AND ($1::uuid IS NULL OR id<>$1::uuid)`,
    [exclude.addonOfferId ?? null],
  );
  for (const offer of pending) {
    const claims = (offer.new_order_snapshots ?? []).map((order) => ({
      orderId: order.parentOrderId || order.orderId,
      shipmentUnitIds: order.shipmentUnitId ? [order.shipmentUnitId] : null,
    }));
    if (
      scopes.some(
        (scope) =>
          claims.some((claim) => overlaps(scope, claim)) ||
          (offer.new_order_ids ?? []).some(
            (id) => id === scope.orderId || scope.shipmentUnitIds?.includes(id),
          ),
      )
    )
      throw new ConflictException('SHIPMENT_UNIT_ALREADY_RESERVED');
  }
}
