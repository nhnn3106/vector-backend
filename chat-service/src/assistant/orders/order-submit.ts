import { randomUUID } from 'node:crypto';

/**
 * Vòng đời tạo đơn của từng đơn nháp (chuyển từ bulk-order-import-submit.ts
 * của web cũ) — thuần, không gọi mạng.
 *
 * Mỗi đơn gửi POST /api/v1/orders với Idempotency-Key riêng, như đơn lẻ.
 * Quy tắc giữ/đổi key là chỗ quyết định có tạo trùng (và giữ tiền ví hai lần)
 * hay không:
 *  - Kết quả chưa chắc chắn (mất mạng, 5xx, đang gửi dở, đang chờ giữ tiền)
 *    → lần sau gửi LẠI ĐÚNG key và ĐÚNG body cũ. order-service tra key trước
 *    khi làm gì khác, nên nếu lần trước đã tạo thì chỉ trả lại kết quả cũ.
 *  - Bị từ chối chắc chắn (4xx kiểm tra dữ liệu, báo giá hết hạn, ví từ chối
 *    giữ tiền) → đơn chưa thành/không còn hiệu lực, lần tạo lại dùng key mới.
 *  - Trạng thái không xác định được bên thanh toán (hết lượt thử giữ tiền) hoặc
 *    key bị server báo dùng lại với nội dung khác → dừng hẳn, không tự tạo lại.
 */

export type CreateStatus =
  | 'IDLE'
  | 'SENDING'
  | 'CREATED'
  | 'PAYMENT_PENDING'
  | 'UNKNOWN'
  | 'FAILED'
  | 'PRICE_CHANGED'
  | 'SKIPPED'
  | 'NEEDS_REVIEW';

export interface CreateAttempt {
  key: string;
  /** Body đã gửi kèm key này — gửi lại phải giống hệt từng byte. */
  body: string;
}

export interface RowCreateState {
  status: CreateStatus;
  attempt: CreateAttempt | null;
  orderId?: string;
  orderCode?: string;
  /** Phí ship server đã chốt cho đơn (từ response). */
  chargedFee?: number;
  message?: string;
}

export const INITIAL_CREATE_STATE: RowCreateState = { status: 'IDLE', attempt: null };

export type CreateOutcome =
  | { kind: 'CREATED'; orderId?: string; orderCode?: string; shippingFee?: number }
  | { kind: 'PAYMENT_PENDING'; orderId?: string; orderCode?: string; shippingFee?: number }
  | { kind: 'PAYMENT_REJECTED'; orderCode?: string; message: string }
  | { kind: 'NEEDS_REVIEW'; orderCode?: string; message: string }
  | { kind: 'QUOTE_STALE'; message: string }
  | { kind: 'REJECTED'; message: string; fatal: boolean }
  | { kind: 'UNKNOWN'; message: string };

function messageOf(body: any): string {
  const data = body?.data;
  // Lỗi @Valid trả data = { field: message }.
  if (data && typeof data === 'object' && !Array.isArray(data) && body?.message === 'Validation failed') {
    const details = Object.values(data).filter((value) => typeof value === 'string');
    if (details.length > 0) return `Dữ liệu không hợp lệ: ${details.join('; ')}`;
  }
  return typeof body?.message === 'string' ? body.message : '';
}

function orderFields(body: any) {
  const data = body?.data ?? {};
  const fee = Number(data.shippingFee);
  return {
    orderId: typeof data.id === 'string' ? data.id : typeof data.orderId === 'string' ? data.orderId : undefined,
    orderCode: typeof data.orderCode === 'string' ? data.orderCode : undefined,
    shippingFee: Number.isFinite(fee) ? fee : undefined,
  };
}

/**
 * Phân loại response của POST /api/v1/orders.
 * @param httpStatus null = không nhận được response (mất mạng, bị huỷ, timeout).
 */
export function classifyCreateResponse(httpStatus: number | null, body: any): CreateOutcome {
  if (httpStatus === null) {
    return { kind: 'UNKNOWN', message: 'Mất kết nối khi đang tạo đơn — chưa rõ đơn đã được tạo hay chưa. Bấm xác nhận lại để hỏi lại đúng yêu cầu này (không tạo trùng).' };
  }
  if (httpStatus === 201 || (httpStatus >= 200 && httpStatus < 300 && httpStatus !== 202 && body?.data?.orderCode)) {
    return { kind: 'CREATED', ...orderFields(body) };
  }
  if (httpStatus === 202) {
    return { kind: 'PAYMENT_PENDING', ...orderFields(body) };
  }

  // Snapshot thất bại cuối cùng của luồng giữ tiền PREPAID: đơn đã có mã nhưng
  // nằm ở PAYMENT_PENDING, không được điều phối.
  if (body?.data?.operationStatus === 'FAILED_TERMINAL') {
    const orderCode = typeof body.data.orderCode === 'string' ? body.data.orderCode : undefined;
    const ofOrder = orderCode ? ` của đơn ${orderCode}` : '';
    const code = String(body?.code ?? '');
    if (code === 'PAYMENT_OUTCOME_UNKNOWN_RETRY_EXHAUSTED') {
      return {
        kind: 'NEEDS_REVIEW',
        orderCode,
        message: `Chưa xác nhận được việc giữ phí ship${ofOrder} sau nhiều lần thử — cần bộ phận hỗ trợ kiểm tra; không tự tạo lại để tránh giữ tiền hai lần.`,
      };
    }
    return {
      kind: 'PAYMENT_REJECTED',
      orderCode,
      message: code === 'INSUFFICIENT_FUNDS'
        ? `Ví không đủ số dư để giữ phí ship${ofOrder} — đơn không được điều phối, ví không bị trừ. Nạp thêm rồi tạo lại.`
        : `Ví từ chối giữ phí ship${ofOrder} — đơn không được điều phối, ví không bị trừ. Có thể tạo lại sau.`,
    };
  }

  const message = messageOf(body);
  if (httpStatus === 409) {
    if (message.includes('IDEMPOTENCY_KEY_REUSED')) {
      return {
        kind: 'NEEDS_REVIEW',
        message: 'Server báo yêu cầu này trùng với một lần tạo trước đó nhưng khác nội dung — kiểm tra Lịch sử đơn hàng trước khi tạo lại.',
      };
    }
    return { kind: 'QUOTE_STALE', message: message || 'Báo giá đã hết hạn hoặc không còn khớp.' };
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return {
      kind: 'REJECTED',
      fatal: true,
      message: message || (httpStatus === 401 ? 'Phiên đăng nhập đã hết hạn — đăng nhập lại rồi tiếp tục.' : 'Tài khoản không có quyền tạo đơn.'),
    };
  }
  if (httpStatus >= 400 && httpStatus < 500) {
    // Ví âm chặn mọi đơn của doanh nghiệp (OrderServiceImpl.assertBusinessWalletNotNegative) — gửi tiếp các dòng sau là vô ích.
    const fatal = message.includes('Ví doanh nghiệp đang âm');
    return { kind: 'REJECTED', fatal, message: message || `Đơn bị từ chối (HTTP ${httpStatus}).` };
  }
  return {
    kind: 'UNKNOWN',
    message: `Máy chủ lỗi (HTTP ${httpStatus}) — chưa rõ đơn đã được tạo hay chưa. Bấm xác nhận lại để hỏi lại đúng yêu cầu này (không tạo trùng).`,
  };
}

/** Kết quả chưa chắc chắn: lần gửi tiếp theo phải dùng lại đúng key + body cũ. */
export function mustReplayAttempt(state: RowCreateState): boolean {
  return Boolean(state.attempt) && ['SENDING', 'UNKNOWN', 'PAYMENT_PENDING'].includes(state.status);
}

/** Dòng này có được gửi (lần đầu hoặc tạo lại) hay không. */
export function canSubmit(state: RowCreateState): boolean {
  return !['CREATED', 'NEEDS_REVIEW', 'SENDING'].includes(state.status);
}

/**
 * Chọn attempt cho lần gửi: dùng lại attempt cũ nếu kết quả trước chưa chắc
 * chắn (bỏ qua body mới), ngược lại tạo key mới cho body mới.
 */
export function prepareAttempt(
  state: RowCreateState,
  freshBody: () => string,
  newKey: () => string = () => randomUUID(),
): { attempt: CreateAttempt; replay: boolean } {
  if (mustReplayAttempt(state)) {
    return { attempt: state.attempt as CreateAttempt, replay: true };
  }
  return { attempt: { key: newKey(), body: freshBody() }, replay: false };
}

export function markSending(state: RowCreateState, attempt: CreateAttempt): RowCreateState {
  return { ...state, status: 'SENDING', attempt, message: undefined };
}

export function applyOutcome(state: RowCreateState, outcome: CreateOutcome): RowCreateState {
  switch (outcome.kind) {
    case 'CREATED':
      return {
        ...state,
        status: 'CREATED',
        orderId: outcome.orderId ?? state.orderId,
        orderCode: outcome.orderCode ?? state.orderCode,
        chargedFee: outcome.shippingFee ?? state.chargedFee,
        message: undefined,
      };
    case 'PAYMENT_PENDING':
      return {
        ...state,
        status: 'PAYMENT_PENDING',
        orderId: outcome.orderId ?? state.orderId,
        orderCode: outcome.orderCode ?? state.orderCode,
        chargedFee: outcome.shippingFee ?? state.chargedFee,
        message: 'Đơn đã lưu, đang chờ giữ phí ship từ ví.',
      };
    case 'NEEDS_REVIEW':
      return { ...state, status: 'NEEDS_REVIEW', orderCode: outcome.orderCode ?? state.orderCode, message: outcome.message };
    case 'UNKNOWN':
      return { ...state, status: 'UNKNOWN', message: outcome.message };
    case 'PAYMENT_REJECTED':
      return { ...state, status: 'FAILED', orderCode: undefined, message: outcome.message };
    case 'QUOTE_STALE':
    case 'REJECTED':
      return { ...state, status: 'FAILED', message: outcome.message };
  }
}

// ---------------------------------------------------------------------------
// Báo giá & ví
// ---------------------------------------------------------------------------

/** Báo giá còn đủ thời gian để gửi tạo đơn không (chừa biên cho độ trễ mạng). */
export function isQuoteFresh(quoteExpiresAt: string | undefined, nowMs: number, marginMs = 45_000): boolean {
  if (!quoteExpiresAt) return false;
  const expiresAt = Date.parse(quoteExpiresAt);
  return Number.isFinite(expiresAt) && expiresAt - nowMs > marginMs;
}

/**
 * Ngân sách ví cho các đơn trả qua ví trong một lượt chạy. Server vẫn là chốt
 * chặn cuối (giữ tiền thiếu số dư bị từ chối), nhưng chặn trước ở client để
 * không sinh ra loạt đơn treo PAYMENT_PENDING khi ví cạn giữa chừng.
 */
export class WalletBudget {
  private remaining: number;

  constructor(balance: number) {
    this.remaining = Number.isFinite(balance) ? balance : 0;
  }

  get available(): number {
    return this.remaining;
  }

  canAfford(fee: number): boolean {
    return fee <= this.remaining;
  }

  spend(fee: number) {
    this.remaining -= fee;
  }
}

export function isFinalSuccess(state: RowCreateState): boolean {
  return state.status === 'CREATED';
}

export function hasUncertainOutcome(state: RowCreateState): boolean {
  return ['SENDING', 'UNKNOWN', 'PAYMENT_PENDING'].includes(state.status);
}

export const CREATE_STATUS_LABELS: Record<CreateStatus, string> = {
  IDLE: 'Chưa tạo',
  SENDING: 'Đang tạo',
  CREATED: 'Đã tạo',
  PAYMENT_PENDING: 'Chờ giữ tiền ví',
  UNKNOWN: 'Chưa rõ kết quả',
  FAILED: 'Lỗi',
  PRICE_CHANGED: 'Giá đã đổi',
  SKIPPED: 'Bỏ qua',
  NEEDS_REVIEW: 'Cần hỗ trợ kiểm tra',
};
