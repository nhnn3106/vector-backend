/**
 * Một hội thoại là của một đơn (doanh nghiệp ↔ tài xế) hoặc của một sự cố
 * (tài xế ↔ quản trị viên). Hai loại tách phòng socket và tách tin trong Mongo
 * nên doanh nghiệp không bao giờ đọc được tin admin nhắn tài xế.
 */
export type ChatThread = { kind: 'ORDER'; id: string } | { kind: 'INCIDENT'; id: string };

/** Mọi socket SUPER_ADMIN tự vào phòng này để nhận tin/cuộc gọi sự cố dù chưa mở hội thoại nào. */
export const SUPPORT_ADMINS_ROOM = 'support_admins';

const SUPPORT_ROLES = new Set(['SUPER_ADMIN']);

export const normalizeRoles = (roles: string[]) => roles.map((role) => role.replace(/^ROLE_/, ''));

export const isSupportUser = (roles: string[]) => normalizeRoles(roles).some((role) => SUPPORT_ROLES.has(role));

/** Payload socket/REST mang `orderId` hoặc `incidentId` — đúng một trong hai. */
export function threadFromPayload(data: { orderId?: unknown; incidentId?: unknown } | null | undefined): ChatThread | undefined {
  const orderId = typeof data?.orderId === 'string' ? data.orderId.trim() : '';
  const incidentId = typeof data?.incidentId === 'string' ? data.incidentId.trim() : '';
  if (orderId && !incidentId) return { kind: 'ORDER', id: orderId };
  if (incidentId && !orderId) return { kind: 'INCIDENT', id: incidentId };
  return undefined;
}

export const threadRoom = (thread: ChatThread) =>
  thread.kind === 'ORDER' ? `order_${thread.id}` : `incident_${thread.id}`;

/** Điều kiện Mongo lọc tin của hội thoại. */
export const threadFilter = (thread: ChatThread) =>
  thread.kind === 'ORDER' ? { orderId: thread.id } : { incidentId: thread.id };

/** Mã ngắn hiện cho người dùng, khớp "INC-xxxxxx" ở trang sự cố của admin. */
export const incidentCode = (incidentId: string) => `INC-${incidentId.substring(0, 6)}`;
