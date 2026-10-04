import {
  EntitySubscriberInterface,
  EventSubscriber,
  InsertEvent,
} from 'typeorm';
import { DispatcherOrder } from './dispatcher-order.entity';
import { ManifestStop } from './manifest-stop.entity';

/**
 * Gắn tên kiện hàng vào stop ngay lúc insert. Stop được tạo từ rất nhiều
 * đường (VRP, chèn thêm vào chuyến, gán tay, điểm hoàn hàng...) nên làm ở một
 * chỗ này thay vì truyền tên kiện qua từng snapshot.
 */
@EventSubscriber()
export class ManifestStopPackageNamesSubscriber implements EntitySubscriberInterface<ManifestStop> {
  listenTo() {
    return ManifestStop;
  }

  async beforeInsert(event: InsertEvent<ManifestStop>): Promise<void> {
    const stop = event.entity;
    const needsNames = !(stop?.packageNames && stop.packageNames.length > 0);
    const needsSpecs = !stop?.unitSpecs;
    if (!stop?.orderId || (!needsNames && !needsSpecs)) {
      return;
    }
    const order = await event.manager
      .getRepository(DispatcherOrder)
      .findOne({
        where: { orderId: stop.orderId },
        select: { id: true, unitItemNames: true, unitSpecs: true },
      });

    // Thông số kiện (lạnh/dễ vỡ/kích thước) của đúng các kiện ở điểm này.
    if (needsSpecs && order?.unitSpecs) {
      const specUnitIds =
        stop.shipmentUnitIds && stop.shipmentUnitIds.length > 0
          ? stop.shipmentUnitIds
          : Object.keys(order.unitSpecs);
      const specs = Object.fromEntries(
        specUnitIds
          .filter((unitId) => order.unitSpecs![unitId])
          .map((unitId) => [unitId, order.unitSpecs![unitId]]),
      );
      stop.unitSpecs = Object.keys(specs).length > 0 ? specs : null;
    }
    const namesByUnit = order?.unitItemNames;
    if (!needsNames || !namesByUnit) return;

    // Stop cũ không có shipmentUnitIds nghĩa là xử lý cả đơn.
    const unitIds =
      stop.shipmentUnitIds && stop.shipmentUnitIds.length > 0
        ? stop.shipmentUnitIds
        : Object.keys(namesByUnit);
    const names = unitIds
      .map((unitId) => namesByUnit[unitId])
      .filter((name): name is string => Boolean(name));
    stop.packageNames = names.length > 0 ? names : null;
  }
}
