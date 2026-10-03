import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';

export type StopTransitionInput = {
  stopId: string;
  status: string;
  notes?: string;
  evidenceImageUrl?: string;
  operationKey?: string;
};

@Injectable()
export class StopStatusEventOutboxService {
  constructor(private readonly dataSource: DataSource) {}

  async transition(
    input: StopTransitionInput,
  ): Promise<{ stop: ManifestStop; changed: boolean; previousStatus: string }> {
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          stopId: input.stopId,
          status: input.status,
          notes: input.notes ?? null,
          evidenceImageUrl: input.evidenceImageUrl ?? null,
        }),
      )
      .digest('hex');

    try {
      return await this.dataSource.transaction(async (manager) => {
        // The operation key is checked before the stop state: an identical replay
        // remains recognizable even if a later legitimate transition advanced it.
        if (input.operationKey) {
          const existing = await manager.query(
            'SELECT aggregate_id, request_fingerprint FROM stop_status_event_outbox WHERE operation_key = $1',
            [input.operationKey],
          );
          if (existing.length) {
            if (
              existing[0].aggregate_id !== input.stopId ||
              existing[0].request_fingerprint !== fingerprint
            ) {
              throw new ConflictException(
                'Idempotency-Key was used for a different operation.',
              );
            }
            const current = await manager.findOne(ManifestStop, {
              where: { id: input.stopId },
            });
            if (!current)
              throw new NotFoundException('Manifest stop not found.');
            return {
              stop: current,
              changed: false,
              previousStatus: current.status,
            };
          }
        }

        const stop = await manager.findOne(ManifestStop, {
          where: { id: input.stopId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!stop) throw new NotFoundException('Manifest stop not found.');
        // The first lookup can race another request before its transaction
        // commits. PostgreSQL READ COMMITTED sees that committed key here.
        if (input.operationKey) {
          const committed = await manager.query(
            'SELECT aggregate_id, request_fingerprint FROM stop_status_event_outbox WHERE operation_key = $1',
            [input.operationKey],
          );
          if (committed.length) {
            if (
              committed[0].aggregate_id !== input.stopId ||
              committed[0].request_fingerprint !== fingerprint
            ) {
              throw new ConflictException(
                'Idempotency-Key was used for a different operation.',
              );
            }
            return { stop, changed: false, previousStatus: stop.status };
          }
        }
        const previousStatus = stop.status.toUpperCase();
        if (previousStatus === input.status)
          return { stop, changed: false, previousStatus };
        const allowed: Record<string, string[]> = {
          PENDING: ['IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELED'],
          IN_PROGRESS: ['ARRIVED', 'COMPLETED', 'FAILED', 'CANCELED'],
          ARRIVED: ['SUCCESS', 'COMPLETED', 'FAILED', 'CANCELED'],
        };
        if (!allowed[previousStatus]?.includes(input.status)) {
          throw new ConflictException(
            `Invalid stop status transition: ${previousStatus} -> ${input.status}.`,
          );
        }
        const manifest = await manager.findOne(Manifest, {
          where: { id: stop.manifestId },
        });
        if (!manifest) throw new NotFoundException('Manifest not found.');
        stop.status = input.status;
        if (input.status === 'ARRIVED') stop.actualArrivalAt = new Date();
        if (input.notes !== undefined)
          stop.completionNotes = input.notes.trim() || null;
        if (input.evidenceImageUrl !== undefined)
          stop.evidenceImageUrl = input.evidenceImageUrl.trim() || null;
        await manager.save(ManifestStop, stop);

        const eventId = randomUUID();
        const payload = {
          eventId,
          eventType: 'task.status.changed',
          taskId: stop.id,
          orderId: stop.orderId,
          shipmentUnitIds: stop.shipmentUnitIds || [],
          manifestId: manifest.id,
          driverId: manifest.driverId,
          taskType: stop.stopType,
          previousStatus,
          newStatus: input.status,
          evidenceImageUrl: stop.evidenceImageUrl,
          // Event notes describe this transition only. completionNotes is
          // durable stop state and may belong to an earlier transition.
          notes: input.notes?.trim() || null,
          timestamp: new Date().toISOString(),
          plannedEtaAt: stop.plannedEtaAt
            ? new Date(stop.plannedEtaAt).toISOString()
            : null,
        };
        await manager.query(
          `INSERT INTO stop_status_event_outbox
        (id, aggregate_type, aggregate_id, event_type, payload, operation_key, request_fingerprint)
        VALUES ($1, 'ManifestStop', $2, 'task.status.changed', $3::jsonb, $4, $5)`,
          [
            eventId,
            stop.id,
            JSON.stringify(payload),
            input.operationKey ?? null,
            fingerprint,
          ],
        );
        return { stop, changed: true, previousStatus };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505' && input.operationKey) {
        throw new ConflictException(
          'Idempotency-Key was used for a different operation.',
        );
      }
      throw error;
    }
  }
}
