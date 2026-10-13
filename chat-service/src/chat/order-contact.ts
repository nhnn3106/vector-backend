/**
 * Ai còn liên lạc được trong hội thoại của đơn — cùng quy tắc với web doanh
 * nghiệp (vector-admin-web/src/lib/order.ts#getActiveDriverIdsForOrder):
 * - đơn đã kết thúc: không còn tài xế nào;
 * - tài xế đã chốt hết kiện của mình (giao/hoàn/huỷ): bỏ;
 * - bàn giao sau tai nạn: tài xế cũ còn giữ hàng cho tới khi tài xế mới báo
 *   đã lấy hàng (mốc PICKUP hoàn tất gần nhất của kiện).
 */
export type ContactOrder = {
  status?: string;
  shipmentUnits?: Array<{ id?: string; driverId?: string; status?: string }>;
  histories?: Array<{
    driverId?: string;
    shipmentUnitId?: string;
    taskType?: string;
    taskStatus?: string;
    createdAt?: string;
  }>;
};

const TERMINAL_ORDER_STATUSES = new Set(['DELIVERED', 'RETURNED', 'CANCELED']);
const FINAL_UNIT_STATUSES = new Set(['DELIVERED', 'CANCELED', 'RETURNED']);
const PICKUP_DONE_TASK_STATUSES = new Set(['COMPLETED', 'SUCCESS']);

const timestamp = (value?: string) => {
  const time = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
};

/** Đơn đã giao xong / hoàn / huỷ, hoặc giao một phần mà mọi kiện đã chốt. */
export function isOrderClosed(order: ContactOrder): boolean {
  if (order.status && TERMINAL_ORDER_STATUSES.has(order.status)) return true;
  if (order.status !== 'PARTIALLY_DELIVERED') return false;
  const units = order.shipmentUnits ?? [];
  return units.length > 0 && units.every((unit) => FINAL_UNIT_STATUSES.has(unit.status ?? ''));
}

function physicalHolderId(order: ContactOrder, unitId: string): string | undefined {
  let latest: { driverId?: string; createdAt?: string } | undefined;
  for (const history of order.histories ?? []) {
    if (history.shipmentUnitId !== unitId || !history.driverId) continue;
    if (String(history.taskType).toUpperCase() !== 'PICKUP') continue;
    if (!PICKUP_DONE_TASK_STATUSES.has(String(history.taskStatus).toUpperCase())) continue;
    if (!latest || timestamp(history.createdAt) > timestamp(latest.createdAt)) latest = history;
  }
  return latest?.driverId;
}

function latestAssignedDriverId(order: ContactOrder): string | undefined {
  let latest: { driverId?: string; createdAt?: string } | undefined;
  for (const history of order.histories ?? []) {
    if (!history.driverId) continue;
    if (!latest || timestamp(history.createdAt) > timestamp(latest.createdAt)) latest = history;
  }
  return latest?.driverId;
}

/** Fleet driverId của các tài xế còn giữ kiện chưa chốt của đơn. */
export function contactableDriverIds(order: ContactOrder): string[] {
  if (isOrderClosed(order)) return [];
  const units = order.shipmentUnits ?? [];
  if (!units.some((unit) => unit.driverId)) {
    // Đơn cũ chưa tách kiện / kiện chưa đứng tên ai: tài xế gán gần nhất (như trước).
    const legacy = latestAssignedDriverId(order);
    return legacy ? [legacy] : [];
  }

  const active = new Set<string>();
  for (const unit of units) {
    if (FINAL_UNIT_STATUSES.has(unit.status ?? '')) continue;
    if (unit.driverId) active.add(unit.driverId);
    const holderId = unit.id ? physicalHolderId(order, unit.id) : undefined;
    if (holderId) active.add(holderId);
  }
  return [...active];
}
