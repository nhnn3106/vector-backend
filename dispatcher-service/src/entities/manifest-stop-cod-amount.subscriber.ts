import {
  EntitySubscriberInterface,
  EventSubscriber,
  InsertEvent,
} from 'typeorm';
import { DispatcherOrder } from './dispatcher-order.entity';
import { ManifestStop } from './manifest-stop.entity';

/**
 * Gắn tiền hàng cần thu (cod_amount) cho stop giao ngay lúc insert. Stop được
 * tạo từ rất nhiều đường (VRP, chèn thêm vào chuyến, gán tay, bàn giao...) nên
 * tính ở một chỗ này, giống ManifestStopPackageNamesSubscriber.
 */
@EventSubscriber()
export class ManifestStopCodAmountSubscriber implements EntitySubscriberInterface<ManifestStop> {
  listenTo() {
    return ManifestStop;
  }

  async beforeInsert(event: InsertEvent<ManifestStop>): Promise<void> {
    const stop = event.entity;
    if (!stop?.orderId || stop.stopType !== 'DELIVERY') return;
    if (stop.codAmount !== null && stop.codAmount !== undefined) return;

    const order = await event.manager.getRepository(DispatcherOrder).findOne({
      where: { orderId: stop.orderId },
      select: { id: true, unitCodValues: true },
    });
    stop.codAmount = codAmountFor(stop.shipmentUnitIds, order?.unitCodValues);
    stop.packageCodValues = packageCodValuesFor(stop.shipmentUnitIds, order?.unitCodValues);
  }
}

/**
 * Tiền hàng từng kiện, cùng thứ tự shipmentUnitIds — app tính lại số phải thu
 * khi tài xế giao thiếu kiện. Thiếu số của kiện nào thì null (không đoán).
 */
export function packageCodValuesFor(
  shipmentUnitIds: string[] | null | undefined,
  byUnit: Record<string, number> | null | undefined,
): number[] | null {
  if (!byUnit || !shipmentUnitIds || shipmentUnitIds.length === 0) return null;
  const values: number[] = [];
  for (const unitId of shipmentUnitIds) {
    const value = byUnit[unitId];
    if (value === undefined || value === null || !Number.isFinite(Number(value))) return null;
    values.push(Number(value));
  }
  return values;
}

/**
 * Σ tiền hàng các kiện của stop. Thiếu số của bất kỳ kiện nào (đơn tạo trước
 * khi có chức năng) thì trả null để app dùng cách tính cũ, không đoán.
 */
export function codAmountFor(
  shipmentUnitIds: string[] | null | undefined,
  byUnit: Record<string, number> | null | undefined,
): number | null {
  if (!byUnit) return null;
  // Stop cũ không có shipmentUnitIds nghĩa là xử lý cả đơn.
  const unitIds =
    shipmentUnitIds && shipmentUnitIds.length > 0
      ? shipmentUnitIds
      : Object.keys(byUnit);
  if (unitIds.length === 0) return null;
  let total = 0;
  for (const unitId of unitIds) {
    const value = byUnit[unitId];
    if (value === undefined || value === null || !Number.isFinite(Number(value))) {
      return null;
    }
    total += Number(value);
  }
  return Math.round(total * 100) / 100;
}
