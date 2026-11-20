/**
 * Hằng số trạng thái có kiểu (type-safe constant: `as const` + union type).
 * GIÁ TRỊ CHUỖI ĐƯỢC LƯU XUỐNG DB — không đổi tên, không đổi giá trị.
 */

/** Trạng thái chuyến (`manifests.status`). */
export const ManifestStatus = {
  OFFERED: 'OFFERED',
  ASSIGNED: 'ASSIGNED',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
  REJECTED: 'REJECTED',
  CANCELED: 'CANCELED',
  ABORTED_INCIDENT: 'ABORTED_INCIDENT',
} as const;
export type ManifestStatus =
  (typeof ManifestStatus)[keyof typeof ManifestStatus];

/**
 * Trạng thái điểm dừng (`manifest_stops.status`).
 * Vòng đời chuẩn: PENDING -> IN_PROGRESS -> ARRIVED -> SUCCESS.
 * COMPLETED là giá trị cũ của app, vẫn đọc được.
 */
export const StopStatus = {
  PENDING: 'PENDING',
  IN_PROGRESS: 'IN_PROGRESS',
  ARRIVED: 'ARRIVED',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
  CANCELED: 'CANCELED',
  COMPLETED: 'COMPLETED',
} as const;
export type StopStatus = (typeof StopStatus)[keyof typeof StopStatus];

/** Trạng thái đề nghị nhận thêm đơn (`manifest_addon_offers.status`). */
export const AddonOfferStatus = {
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
  SUPERSEDED: 'SUPERSEDED',
} as const;
export type AddonOfferStatus =
  (typeof AddonOfferStatus)[keyof typeof AddonOfferStatus];

/** Trạng thái điều phối của đơn (`dispatcher_orders.dispatch_status`). */
export const OrderDispatchStatus = {
  PENDING: 'PENDING',
  WAITING_FOR_DRIVER: 'WAITING_FOR_DRIVER',
  DISPATCHED: 'DISPATCHED',
  CANCELED: 'CANCELED',
  AWAITING_HANDOFF: 'AWAITING_HANDOFF',
} as const;
export type OrderDispatchStatus =
  (typeof OrderDispatchStatus)[keyof typeof OrderDispatchStatus];

/** Chuyến còn sống: chiếm tài xế/xe (khớp partial index uq_active_manifest_*). */
export const LIVE_MANIFEST_STATUSES: readonly ManifestStatus[] = [
  ManifestStatus.OFFERED,
  ManifestStatus.ASSIGNED,
  ManifestStatus.IN_PROGRESS,
];

/** Chuyến đã được nhận và đang chạy (tài xế đã chấp nhận). */
export const RUNNING_MANIFEST_STATUSES: readonly ManifestStatus[] = [
  ManifestStatus.ASSIGNED,
  ManifestStatus.IN_PROGRESS,
];

/** Chuyến đã đóng bình thường. */
export const CLOSED_MANIFEST_STATUSES: readonly ManifestStatus[] = [
  ManifestStatus.COMPLETED,
  ManifestStatus.CANCELED,
];

/** Điểm dừng đã kết thúc (không còn việc phải làm). */
export const TERMINAL_STOP_STATUSES: readonly StopStatus[] = [
  StopStatus.SUCCESS,
  StopStatus.COMPLETED,
  StopStatus.FAILED,
  StopStatus.CANCELED,
];

export function isTerminalStop(status: string | null | undefined): boolean {
  return (TERMINAL_STOP_STATUSES as readonly string[]).includes(
    status as string,
  );
}

/**
 * Chuỗi `'A', 'B'` để nối vào SQL thô dạng `IN (...)` khi không dùng được tham số
 * (vd. `manager.query` với `$n`). Chỉ nhận hằng nội bộ, không nhận input người dùng.
 */
export function toSqlInList(statuses: readonly string[]): string {
  return statuses.map((s) => `'${s}'`).join(', ');
}
