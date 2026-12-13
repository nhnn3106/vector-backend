import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { StopStatus, isTerminalStop } from '../entities/statuses';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { codAmountFor, packageCodValuesFor } from '../entities/manifest-stop-cod-amount.subscriber';

export type StopTransitionInput = {
  stopId: string;
  status: StopStatus;
  notes?: string;
  evidenceImageUrl?: string;
  failureReason?: string;
  operationKey?: string;
  /** Kiện không tick khi hoàn tất (xem StopStatusUpdateDto#missingUnitIds). */
  missingUnitIds?: string[];
  missingReason?: string;
};

@Injectable()
export class StopStatusEventOutboxService {
  /** 0 = tắt kiểm tra thời gian chờ trước khi báo giao không thành công. */
  private readonly failedDeliveryMinWaitSeconds = (() => {
    const value = Number.parseFloat(
      process.env.FAILED_DELIVERY_MIN_WAIT_SECONDS ?? '',
    );
    return Number.isFinite(value) && value >= 0 ? value : 300;
  })();

  constructor(private readonly dataSource: DataSource) {}

  async transition(
    input: StopTransitionInput,
  ): Promise<{
    stop: ManifestStop;
    changed: boolean;
    previousStatus: string;
    returnStop?: ManifestStop;
  }> {
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          stopId: input.stopId,
          status: input.status,
          notes: input.notes ?? null,
          evidenceImageUrl: input.evidenceImageUrl ?? null,
          failureReason: input.failureReason ?? null,
          missingUnitIds: input.missingUnitIds?.length
            ? [...input.missingUnitIds].map((id) => id.toLowerCase()).sort()
            : null,
          missingReason: input.missingReason ?? null,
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
        // Hoàn tất (POD) chỉ từ ARRIVED: bỏ qua ARRIVED là bỏ qua luôn geofence.
        const allowed: Record<string, string[]> = {
          PENDING: [StopStatus.IN_PROGRESS, StopStatus.FAILED, StopStatus.CANCELED],
          IN_PROGRESS: [StopStatus.ARRIVED, StopStatus.FAILED, StopStatus.CANCELED],
          ARRIVED: [StopStatus.SUCCESS, StopStatus.COMPLETED, StopStatus.FAILED, StopStatus.CANCELED],
        };
        if (!allowed[previousStatus]?.includes(input.status)) {
          throw new ConflictException(
            `Invalid stop status transition: ${previousStatus} -> ${input.status}.`,
          );
        }
        const deliveryFailure =
          input.status === StopStatus.FAILED && stop.stopType === 'DELIVERY';
        if (deliveryFailure && previousStatus !== StopStatus.ARRIVED) {
          throw new ConflictException(
            'Chỉ báo giao không thành công sau khi đã xác nhận tới điểm giao.',
          );
        }
        if (deliveryFailure) this.assertMinimumWaitElapsed(stop);
        const missing = this.validateMissingUnits(stop, input);
        const manifest = await manager.findOne(Manifest, {
          where: { id: stop.manifestId },
        });
        if (!manifest) throw new NotFoundException('Manifest not found.');
        stop.status = input.status;
        if (input.failureReason !== undefined)
          stop.failureReason = input.failureReason || null;
        if (input.status === StopStatus.ARRIVED) stop.actualArrivalAt = new Date();
        if (input.notes !== undefined)
          stop.completionNotes = input.notes.trim() || null;
        if (input.evidenceImageUrl !== undefined)
          stop.evidenceImageUrl = input.evidenceImageUrl.trim() || null;
        if (missing.length) {
          stop.missingUnitIds = missing;
          if (stop.stopType === 'DELIVERY' && stop.packageCodValues?.length === stop.shipmentUnitIds?.length) {
            // Tiền hàng thực thu = kiện đã giao (app cũng hiển thị đúng số này).
            const lost = new Set(missing);
            stop.codAmount = (stop.shipmentUnitIds || []).reduce(
              (sum, id, index) => (lost.has(id) ? sum : sum + Number(stop.packageCodValues![index] || 0)),
              0,
            );
          }
          stop.missingReason =
            stop.stopType === 'PICKUP'
              ? 'NOT_HANDED_OVER'
              : input.missingReason || 'MISSING_ON_ARRIVAL';
        }
        await manager.save(ManifestStop, stop);
        // Shop không giao đủ: kiện thiếu không lên xe, gỡ khỏi điểm giao của
        // cùng đơn trong CÙNG transaction — không thì màn giao vẫn đòi tick kiện
        // tài xế chưa từng nhận và ép "giao thiếu" oan.
        if (missing.length && stop.stopType === 'PICKUP') {
          await this.removeUnitsFromDeliveryStops(manager, stop, missing);
        }

        // Giao không thành công: hàng vẫn trên xe, phải quay về điểm lấy.
        // Chèn điểm RETURN trong CÙNG transaction để chuyến không bao giờ bị
        // coi là xong (mọi stop terminal) khi hàng còn trên xe.
        const returnStop = deliveryFailure
          ? await this.appendReturnStop(manager, stop)
          : undefined;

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
          failureReason: stop.failureReason ?? null,
          missingUnitIds: missing.length ? missing : null,
          missingReason: missing.length ? stop.missingReason : null,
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
        return { stop, changed: true, previousStatus, returnStop };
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

  /**
   * Kiện thiếu phải thuộc chính điểm dừng. Lấy hàng phải còn ít nhất một kiện
   * (shop không giao gì thì là huỷ đơn, không phải lấy thiếu); giao hàng thì
   * thiếu hết vẫn được (mọi kiện vào hồ sơ khiếu nại).
   */
  private validateMissingUnits(stop: ManifestStop, input: StopTransitionInput): string[] {
    const requested = Array.from(
      new Set((input.missingUnitIds || []).map((id) => id.toLowerCase())),
    );
    if (!requested.length) return [];
    if (input.status !== StopStatus.COMPLETED && input.status !== StopStatus.SUCCESS) {
      throw new UnprocessableEntityException('missingUnitIds is only allowed when completing a stop.');
    }
    if (stop.stopType !== 'PICKUP' && stop.stopType !== 'DELIVERY') {
      throw new UnprocessableEntityException('Missing parcels can only be reported at pickup or delivery.');
    }
    const own = new Map(
      (stop.shipmentUnitIds || []).map((id) => [id.toLowerCase(), id] as const),
    );
    if (!own.size || requested.some((id) => !own.has(id))) {
      throw new UnprocessableEntityException('Some missing parcels do not belong to this stop.');
    }
    if (stop.stopType === 'PICKUP' && requested.length >= own.size) {
      throw new UnprocessableEntityException(
        'Không nhận được kiện nào thì báo huỷ đơn, không xác nhận lấy hàng.',
      );
    }
    return requested.map((id) => own.get(id)!);
  }

  private async removeUnitsFromDeliveryStops(
    manager: EntityManager,
    pickup: ManifestStop,
    unitIds: string[],
  ): Promise<void> {
    const removed = new Set(unitIds);
    const stops = await manager.find(ManifestStop, {
      where: { manifestId: pickup.manifestId, orderId: pickup.orderId, stopType: 'DELIVERY' },
      lock: { mode: 'pessimistic_write' },
    });
    const order = await manager.getRepository(DispatcherOrder).findOne({
      where: { orderId: pickup.orderId },
      select: { id: true, unitCodValues: true },
    });
    for (const delivery of stops) {
      if (isTerminalStop(delivery.status)) continue;
      const ids = delivery.shipmentUnitIds || [];
      if (!ids.some((id) => removed.has(id))) continue;
      const keep = ids.map((id, index) => ({ id, index })).filter(({ id }) => !removed.has(id));
      const pick = <T>(values: T[] | null) =>
        values && values.length === ids.length ? keep.map(({ index }) => values[index]) : values;
      const removedCodes = (delivery.packageCodes || []).filter((_, index) => removed.has(ids[index]));
      delivery.packageNames = pick(delivery.packageNames);
      delivery.packageCodes = pick(delivery.packageCodes);
      // Mã hiển thị của điểm giao là mã kiện đầu tiên; kiện đó vừa bị gỡ thì đổi sang kiện còn lại.
      if (delivery.orderCode && removedCodes.includes(delivery.orderCode) && delivery.packageCodes?.length) {
        delivery.orderCode = delivery.packageCodes[0];
      }
      delivery.shipmentUnitIds = keep.map(({ id }) => id);
      delivery.codAmount = codAmountFor(delivery.shipmentUnitIds, order?.unitCodValues);
      delivery.packageCodValues = packageCodValuesFor(delivery.shipmentUnitIds, order?.unitCodValues);
      if (!delivery.shipmentUnitIds.length) {
        delivery.status = StopStatus.CANCELED;
        delivery.completionNotes = 'Shop không giao kiện nào của điểm này lúc lấy hàng.';
      }
      await manager.save(ManifestStop, delivery);
    }
  }

  /**
   * Chống báo "không có người nhận" cho có: tài xế phải chờ tại điểm giao ít
   * nhất FAILED_DELIVERY_MIN_WAIT_SECONDS kể từ lúc xác nhận ARRIVED (mốc giờ
   * của server). Trả 422 chứ không phải 409 để outbox của app không tự gửi lại
   * khi hết giờ chờ trong lúc tài xế đã rời đi.
   */
  private assertMinimumWaitElapsed(stop: ManifestStop): void {
    if (this.failedDeliveryMinWaitSeconds <= 0 || !stop.actualArrivalAt) return;
    const arrivedAt = new Date(stop.actualArrivalAt);
    const elapsedSeconds = (Date.now() - arrivedAt.getTime()) / 1000;
    if (elapsedSeconds >= this.failedDeliveryMinWaitSeconds) return;
    const remainingSeconds = Math.ceil(
      this.failedDeliveryMinWaitSeconds - elapsedSeconds,
    );
    const minutes = Math.floor(remainingSeconds / 60);
    const seconds = remainingSeconds % 60;
    throw new UnprocessableEntityException({
      statusCode: 422,
      code: 'FAILED_DELIVERY_TOO_EARLY',
      message: `Cần chờ người nhận tại điểm giao thêm ${minutes > 0 ? `${minutes} phút ` : ''}${seconds} giây nữa mới được báo không giao được.`,
      details: {
        arrivedAt: arrivedAt.toISOString(),
        minWaitSeconds: this.failedDeliveryMinWaitSeconds,
        remainingSeconds,
      },
    });
  }

  /**
   * Điểm RETURN về đúng địa chỉ lấy của các kiện vừa giao thất bại, đặt CUỐI
   * tuyến: tài xế giao nốt các điểm khác rồi mới quay về (chuyến HỎA TỐC chỉ
   * có một đơn nên cuối tuyến cũng là điểm kế tiếp). Điểm lấy thường nằm trên
   * chính chuyến này; kiện được bàn giao sau tai nạn thì điểm lấy nằm ở chuyến
   * cũ — địa chỉ của đơn vẫn vậy nên lấy từ đó.
   */
  private async appendReturnStop(
    manager: EntityManager,
    failedStop: ManifestStop,
  ): Promise<ManifestStop | undefined> {
    const manifestStops = await manager.find(ManifestStop, {
      where: { manifestId: failedStop.manifestId },
    });
    const unitIds = failedStop.shipmentUnitIds || [];
    const coversUnits = (stop: ManifestStop) =>
      unitIds.length === 0 ||
      unitIds.every((unitId) => (stop.shipmentUnitIds || []).includes(unitId));
    const existingReturn = manifestStops.find(
      (stop) =>
        stop.stopType === 'RETURN' &&
        stop.orderId === failedStop.orderId &&
        !isTerminalStop(stop.status) &&
        coversUnits(stop),
    );
    if (existingReturn) return undefined;

    const pickupStop =
      manifestStops.find(
        (stop) =>
          stop.stopType === 'PICKUP' &&
          stop.orderId === failedStop.orderId &&
          (unitIds.length === 0 ||
            (stop.shipmentUnitIds || []).some((unitId) => unitIds.includes(unitId))),
      ) ||
      (await manager.findOne(ManifestStop, {
        where: { orderId: failedStop.orderId, stopType: 'PICKUP' },
        order: { createdAt: 'DESC' },
      }));
    if (!pickupStop) {
      throw new ConflictException(
        'Không tìm thấy điểm lấy hàng của đơn để hoàn hàng — vui lòng liên hệ điều phối.',
      );
    }

    const lastSequence = Math.max(
      0,
      ...manifestStops.map((stop) => stop.sequenceOrder),
    );
    const returnStop = manager.create(ManifestStop, {
      manifestId: failedStop.manifestId,
      orderId: failedStop.orderId,
      shipmentUnitIds: failedStop.shipmentUnitIds,
      orderCode: failedStop.orderCode ?? pickupStop.orderCode,
      sequenceOrder: lastSequence + 1,
      stopType: 'RETURN',
      address: pickupStop.address,
      lat: pickupStop.lat,
      lng: pickupStop.lng,
      customerName: pickupStop.customerName,
      customerPhone: pickupStop.customerPhone,
      packageNames: failedStop.packageNames,
      packageCodes: failedStop.packageCodes,
      weightKg: failedStop.weightKg,
      volumeCbm: failedStop.volumeCbm,
      businessUserId: failedStop.businessUserId,
      status: StopStatus.PENDING,
      completionNotes: 'Hoàn hàng: giao không thành công.',
    });
    return manager.save(ManifestStop, returnStop);
  }
}
