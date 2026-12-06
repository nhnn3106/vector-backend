import {
  EntitySubscriberInterface,
  EventSubscriber,
  InsertEvent,
} from 'typeorm';
import { DispatcherOrder } from './dispatcher-order.entity';
import { ManifestStop } from './manifest-stop.entity';

/**
 * Gắn tên kiện hàng và mã kiện vào stop ngay lúc insert. Stop được tạo từ rất
 * nhiều đường (VRP, chèn thêm vào chuyến, gán tay, điểm hoàn hàng...) nên làm ở
 * một chỗ này thay vì truyền qua từng snapshot.
 */
@EventSubscriber()
export class ManifestStopPackageNamesSubscriber implements EntitySubscriberInterface<ManifestStop> {
  listenTo() {
    return ManifestStop;
  }

  async beforeInsert(event: InsertEvent<ManifestStop>): Promise<void> {
    const stop = event.entity;
    if (!stop?.orderId) return;
    const needsNames = !(stop.packageNames && stop.packageNames.length > 0);
    const needsCodes = !(stop.packageCodes && stop.packageCodes.length > 0);
    if (!needsNames && !needsCodes) return;

    const order = await event.manager
      .getRepository(DispatcherOrder)
      .findOne({
        where: { orderId: stop.orderId },
        select: { id: true, unitItemNames: true, unitCodes: true },
      });
    if (!order) return;

    if (needsNames) stop.packageNames = valuesFor(stop, order.unitItemNames);
    if (needsCodes) stop.packageCodes = valuesFor(stop, order.unitCodes);
  }
}

function valuesFor(
  stop: ManifestStop,
  byUnit: Record<string, string> | null | undefined,
): string[] | null {
  if (!byUnit) return null;
  // Stop cũ không có shipmentUnitIds nghĩa là xử lý cả đơn.
  const unitIds =
    stop.shipmentUnitIds && stop.shipmentUnitIds.length > 0
      ? stop.shipmentUnitIds
      : Object.keys(byUnit);
  const values = unitIds
    .map((unitId) => byUnit[unitId])
    .filter((value): value is string => Boolean(value));
  return values.length > 0 ? values : null;
}
