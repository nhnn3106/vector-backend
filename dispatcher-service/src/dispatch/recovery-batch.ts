import { OrderInputDto } from './dto/dispatch.dto';

/** Lần thử điều phối trước của một đơn cha (dispatcher_orders). */
export interface RecoveryAttemptMeta {
  attempts: number;
  lastAttemptAt: Date | null;
  createdAt: Date | null;
}

export interface RecoveryBatchOptions {
  /** Số đơn cha tối đa đưa vào một lượt VRP. */
  maxOrders: number;
  /** Khoảng chờ sau lần thử thứ 1; nhân đôi mỗi lần thử tiếp theo. */
  baseBackoffMs: number;
  /** Trần khoảng chờ. */
  maxBackoffMs: number;
}

export const DEFAULT_RECOVERY_BATCH_OPTIONS: RecoveryBatchOptions = {
  maxOrders: positiveInt(process.env.DISPATCH_RECOVERY_MAX_ORDERS, 40),
  baseBackoffMs: 20_000,
  maxBackoffMs: positiveInt(process.env.DISPATCH_RECOVERY_MAX_BACKOFF_SEC, 300) * 1000,
};

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function parentIdOf(order: OrderInputDto): string {
  return order.parentOrderId || order.orderId;
}

/** Khoảng chờ trước lần thử kế tiếp: 20 s, 40 s, 80 s, 160 s, rồi giữ ở trần. */
export function recoveryBackoffMs(attempts: number, options: RecoveryBatchOptions): number {
  if (attempts <= 0) return 0;
  const exponent = Math.min(attempts - 1, 16);
  return Math.min(options.baseBackoffMs * 2 ** exponent, options.maxBackoffMs);
}

/**
 * Chọn các kiện đưa vào lượt điều phối lại. Trước đây mỗi 20 s (và mỗi lần một
 * tài xế vào ca) toàn bộ đơn đang chờ được đưa hết vào một bài toán VRP: đơn
 * dồn càng nhiều thì bài toán càng to và ai-routing càng chiếm CPU, kéo theo
 * báo giá/tạo đơn bị chậm (kiểm thử tải 10/11/2026).
 *
 * - Đơn đã thử mà không có xe: chờ lùi dần theo số lần thử (trừ khi
 *   `ignoreBackoff` — có tài xế vừa sẵn sàng thì thử lại ngay).
 * - Mỗi lượt tối đa `maxOrders` đơn cha (giữ đủ mọi kiện của một đơn).
 * - Khi vượt trần, giữ lại theo ưu tiên: đơn chưa thử lần nào, rồi EXPRESS,
 *   rồi đơn tạo sớm hơn; thứ tự danh sách trả về giữ như đầu vào.
 */
export function selectRecoveryBatch(
  orders: OrderInputDto[],
  meta: Map<string, RecoveryAttemptMeta>,
  now: Date,
  options: RecoveryBatchOptions = DEFAULT_RECOVERY_BATCH_OPTIONS,
  ignoreBackoff = false,
): { selected: OrderInputDto[]; deferred: number; capped: number } {
  const groups = new Map<string, OrderInputDto[]>();
  for (const order of orders) {
    const parent = parentIdOf(order);
    const list = groups.get(parent);
    if (list) list.push(order);
    else groups.set(parent, [order]);
  }

  let deferred = 0;
  const due: { parent: string; units: OrderInputDto[]; attempts: number; express: boolean; createdAt: number }[] = [];
  for (const [parent, units] of groups) {
    const info = meta.get(parent);
    const attempts = info?.attempts ?? 0;
    const last = info?.lastAttemptAt?.getTime();
    if (!ignoreBackoff && attempts > 0 && last !== undefined &&
        now.getTime() - last < recoveryBackoffMs(attempts, options)) {
      deferred++;
      continue;
    }
    due.push({
      parent,
      units,
      attempts,
      express: units.some((unit) => unit.serviceType === 'EXPRESS'),
      createdAt: info?.createdAt?.getTime() ?? now.getTime(),
    });
  }

  due.sort((a, b) =>
    Number(a.attempts > 0) - Number(b.attempts > 0) ||
    Number(b.express) - Number(a.express) ||
    a.createdAt - b.createdAt);
  const chosen = new Set(due.slice(0, options.maxOrders).map((group) => group.parent));
  return {
    // Giữ thứ tự ban đầu: ưu tiên chỉ quyết định đơn nào bị để lượt sau.
    selected: orders.filter((order) => chosen.has(parentIdOf(order))),
    deferred,
    capped: due.length - chosen.size,
  };
}
