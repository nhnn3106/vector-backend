import { Logger } from '@nestjs/common';
import { SavedAddressLike } from './order-import';

/**
 * Gọi API thật để soạn/tạo đơn — luôn bằng token của chính người dùng, nên
 * order-service / payment-service / iam-service tự kiểm quyền như khi bấm trên web.
 */

const logger = new Logger('AssistantOrderApi');

const orderServiceUrl = () => process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
const paymentServiceUrl = () => process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';
const iamServiceUrl = () => process.env.IAM_SERVICE_URL || 'http://localhost:8081';

export type ApiCaller = { userId: string; authorization: string };

export type HttpResult = { status: number | null; body: any };

export async function call(url: string, caller: ApiCaller, init: RequestInit = {}, timeoutMs = 10_000): Promise<HttpResult> {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { Authorization: caller.authorization, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { message: text.slice(0, 300) };
    }
    return { status: response.status, body };
  } catch (error: any) {
    logger.warn(`Request ${init.method ?? 'GET'} ${url} failed: ${error.message}`);
    return { status: null, body: null };
  }
}

export const dataOf = (body: any) => (body?.data !== undefined ? body.data : body);
export const messageOf = (result: HttpResult, fallback: string) =>
  (typeof result.body?.message === 'string' && result.body.message) || fallback;

export class OrderApiError extends Error {}

export type BusinessProfile = {
  customerId: string;
  enterpriseId?: string;
  companyName: string;
  phone: string;
  verifyStatus?: string;
  /** Địa chỉ doanh nghiệp trong hồ sơ — điểm lấy mặc định khi sổ địa chỉ chưa có địa chỉ mặc định. */
  address?: { address: string; lat: number; lng: number };
};

export async function getBusinessProfile(caller: ApiCaller): Promise<BusinessProfile> {
  const result = await call(`${iamServiceUrl()}/v1/auth/me`, caller);
  if (result.status !== 200) throw new OrderApiError(messageOf(result, 'Không đọc được hồ sơ doanh nghiệp.'));
  const user = dataOf(result.body) ?? {};
  const enterprise = user.enterpriseProfile ?? {};
  return {
    customerId: user.id ?? caller.userId,
    enterpriseId: enterprise.id,
    companyName: enterprise.companyLegalName || user.fullName || '',
    phone: user.phoneNumber || '',
    verifyStatus: enterprise.verifyStatus,
    address:
      enterprise.streetAddress && Number.isFinite(enterprise.latitude) && Number.isFinite(enterprise.longitude)
        ? { address: enterprise.streetAddress, lat: enterprise.latitude, lng: enterprise.longitude }
        : undefined,
  };
}

export type SavedAddress = SavedAddressLike & { id: string; isDefault: boolean };

export async function getSavedAddresses(caller: ApiCaller): Promise<SavedAddress[]> {
  const result = await call(`${iamServiceUrl()}/v1/auth/saved-addresses`, caller);
  if (result.status !== 200) return [];
  const items = dataOf(result.body);
  return (Array.isArray(items) ? items : []).map((item: any) => ({
    id: item.id,
    label: item.label ?? null,
    recipientName: item.recipientName ?? '',
    recipientPhone: item.recipientPhone ?? '',
    address: item.address ?? '',
    latitude: Number(item.latitude),
    longitude: Number(item.longitude),
    isDefault: !!(item.isDefault ?? item.default),
  }));
}

/**
 * Số dư khả dụng. payment-service chuyển tiền giữ (phí đơn trả trước, lệnh rút
 * chờ duyệt) từ `balance` sang `holdBalance`, nên `balance` đã là phần dùng được
 * — không trừ `holdBalance` thêm lần nữa.
 */
export async function getAvailableBalance(caller: ApiCaller): Promise<number | null> {
  const result = await call(`${paymentServiceUrl()}/api/v1/wallets/user/${encodeURIComponent(caller.userId)}`, caller);
  if (result.status !== 200) return null;
  const wallet = dataOf(result.body) ?? {};
  return Number(wallet.balance ?? 0);
}

export type Quote = {
  quoteId: string;
  quoteExpiresAt: string;
  shippingFee: number;
  baseShippingFee?: number;
  tierLabel?: string;
  tierDiscountRate?: number;
  tierDiscountAmount?: number;
  surgeMultiplier?: number;
  surgeFee?: number;
  distanceKm?: number;
  durationMinutes?: number;
};

export async function requestQuote(
  caller: ApiCaller,
  payload: unknown,
): Promise<{ ok: boolean; quote?: Quote; message?: string }> {
  const result = await call(`${orderServiceUrl()}/api/v1/orders/quote`, caller, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const data = dataOf(result.body);
  if (result.status !== 200 || !data?.quoteId) {
    return { ok: false, message: messageOf(result, 'Không tính được phí vận chuyển.') };
  }
  const num = (value: unknown) => (value === null || value === undefined ? undefined : Number(value));
  return {
    ok: true,
    quote: {
      quoteId: data.quoteId,
      quoteExpiresAt: data.quoteExpiresAt,
      shippingFee: Number(data.shippingFee),
      baseShippingFee: num(data.baseShippingFee),
      tierLabel: data.tierLabel ?? undefined,
      tierDiscountRate: num(data.tierDiscountRate),
      tierDiscountAmount: num(data.tierDiscountAmount),
      surgeMultiplier: num(data.surgeMultiplier),
      surgeFee: num(data.surgeFee),
      distanceKm: num(data.distanceKm),
      durationMinutes: num(data.durationMinutes),
    },
  };
}

/** POST /api/v1/orders với Idempotency-Key; body gửi nguyên chuỗi để lần gửi lại giống hệt từng byte. */
export function postCreateOrder(caller: ApiCaller, key: string, body: string): Promise<HttpResult> {
  return call(
    `${orderServiceUrl()}/api/v1/orders`,
    caller,
    { method: 'POST', body, headers: { 'Idempotency-Key': key } },
    30_000,
  );
}

export async function getOrderList(caller: ApiCaller, params: URLSearchParams): Promise<any[]> {
  const result = await call(`${orderServiceUrl()}/api/v1/orders?${params}`, caller);
  if (result.status !== 200) throw new OrderApiError(messageOf(result, 'Không đọc được danh sách đơn.'));
  return dataOf(result.body)?.content ?? [];
}
