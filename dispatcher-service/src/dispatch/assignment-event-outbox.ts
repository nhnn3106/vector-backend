import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';

/** Immutable acceptance snapshots, inserted only by the acceptance EntityManager. */
export async function enqueueAssignmentEvents(
  manager: EntityManager,
  operationId: string,
  manifest: Manifest,
  pickups: any[],
) {
  const grouped = new Map<string, any[]>();
  for (const stop of pickups) {
    const group = grouped.get(stop.orderId) || [];
    group.push(stop);
    grouped.set(stop.orderId, group);
  }
  const assignedAt = new Date().toISOString();
  const events: Array<{
    key: string;
    routingKey: string;
    payload: Record<string, unknown>;
  }> = [...grouped].map(([orderId, stops]) => {
    const pickup = [...stops].sort(
      (a, b) =>
        (a.sequenceOrder ?? a.sequence) - (b.sequenceOrder ?? b.sequence),
    )[0];
    return {
      key: `driver.assigned:${orderId}`,
      routingKey: 'driver.assigned',
      payload: {
        orderId,
        orderCode: pickup.orderCode || 'ORD',
        driverId: manifest.driverId,
        manifestId: manifest.id,
        manifestCode: manifest.manifestCode,
        shipmentUnitIds: [
          ...new Set<string>(
            stops.flatMap((stop) => stop.shipmentUnitIds || []),
          ),
        ],
        assignedAt,
        pickupAddress: pickup.address,
        pickupLat: pickup.lat,
        pickupLng: pickup.lng,
        pickupContactName: pickup.customerName,
        pickupContactPhone: pickup.customerPhone,
      },
    };
  });
  events.push({
    key: 'manifest.created',
    routingKey: 'manifest.created',
    payload: {
      manifestId: manifest.id,
      manifestCode: manifest.manifestCode,
      driverId: manifest.driverId,
      vehicleId: manifest.vehicleId,
      totalOrders: manifest.totalOrders,
      totalDistanceKm: manifest.totalDistanceKm,
      estimatedDurationMinutes: manifest.estimatedDurationMinutes,
      stops: manifest.stops,
      createdAt: manifest.createdAt,
    },
  });
  for (const event of events)
    await manager.query(
      `INSERT INTO assignment_event_outbox
    (id, operation_id, manifest_id, event_key, routing_key, payload)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT (operation_id, event_key) DO NOTHING`,
      [
        randomUUID(),
        operationId,
        manifest.id,
        event.key,
        event.routingKey,
        JSON.stringify(event.payload),
      ],
    );
}
