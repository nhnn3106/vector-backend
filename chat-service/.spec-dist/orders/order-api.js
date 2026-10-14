"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OrderApiError = exports.messageOf = exports.dataOf = void 0;
exports.call = call;
exports.getBusinessProfile = getBusinessProfile;
exports.getSavedAddresses = getSavedAddresses;
exports.getAvailableBalance = getAvailableBalance;
exports.requestQuote = requestQuote;
exports.postCreateOrder = postCreateOrder;
exports.getOrderList = getOrderList;
const common_1 = require("@nestjs/common");
const logger = new common_1.Logger('AssistantOrderApi');
const orderServiceUrl = () => process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
const paymentServiceUrl = () => process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';
const iamServiceUrl = () => process.env.IAM_SERVICE_URL || 'http://localhost:8081';
async function call(url, caller, init = {}, timeoutMs = 10_000) {
    try {
        const response = await fetch(url, {
            ...init,
            headers: { Authorization: caller.authorization, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
            signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await response.text();
        let body = null;
        try {
            body = text ? JSON.parse(text) : null;
        }
        catch {
            body = { message: text.slice(0, 300) };
        }
        return { status: response.status, body };
    }
    catch (error) {
        logger.warn(`Request ${init.method ?? 'GET'} ${url} failed: ${error.message}`);
        return { status: null, body: null };
    }
}
const dataOf = (body) => (body?.data !== undefined ? body.data : body);
exports.dataOf = dataOf;
const messageOf = (result, fallback) => (typeof result.body?.message === 'string' && result.body.message) || fallback;
exports.messageOf = messageOf;
class OrderApiError extends Error {
}
exports.OrderApiError = OrderApiError;
async function getBusinessProfile(caller) {
    const result = await call(`${iamServiceUrl()}/v1/auth/me`, caller);
    if (result.status !== 200)
        throw new OrderApiError((0, exports.messageOf)(result, 'Không đọc được hồ sơ doanh nghiệp.'));
    const user = (0, exports.dataOf)(result.body) ?? {};
    const enterprise = user.enterpriseProfile ?? {};
    return {
        customerId: user.id ?? caller.userId,
        enterpriseId: enterprise.id,
        companyName: enterprise.companyLegalName || user.fullName || '',
        phone: user.phoneNumber || '',
        verifyStatus: enterprise.verifyStatus,
        address: enterprise.streetAddress && Number.isFinite(enterprise.latitude) && Number.isFinite(enterprise.longitude)
            ? { address: enterprise.streetAddress, lat: enterprise.latitude, lng: enterprise.longitude }
            : undefined,
    };
}
async function getSavedAddresses(caller) {
    const result = await call(`${iamServiceUrl()}/v1/auth/saved-addresses`, caller);
    if (result.status !== 200)
        return [];
    const items = (0, exports.dataOf)(result.body);
    return (Array.isArray(items) ? items : []).map((item) => ({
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
async function getAvailableBalance(caller) {
    const result = await call(`${paymentServiceUrl()}/api/v1/wallets/user/${encodeURIComponent(caller.userId)}`, caller);
    if (result.status !== 200)
        return null;
    const wallet = (0, exports.dataOf)(result.body) ?? {};
    return Number(wallet.balance ?? 0);
}
async function requestQuote(caller, payload) {
    const result = await call(`${orderServiceUrl()}/api/v1/orders/quote`, caller, {
        method: 'POST',
        body: JSON.stringify(payload),
    });
    const data = (0, exports.dataOf)(result.body);
    if (result.status !== 200 || !data?.quoteId) {
        return { ok: false, message: (0, exports.messageOf)(result, 'Không tính được phí vận chuyển.') };
    }
    const num = (value) => (value === null || value === undefined ? undefined : Number(value));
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
function postCreateOrder(caller, key, body) {
    return call(`${orderServiceUrl()}/api/v1/orders`, caller, { method: 'POST', body, headers: { 'Idempotency-Key': key } }, 30_000);
}
async function getOrderList(caller, params) {
    const result = await call(`${orderServiceUrl()}/api/v1/orders?${params}`, caller);
    if (result.status !== 200)
        throw new OrderApiError((0, exports.messageOf)(result, 'Không đọc được danh sách đơn.'));
    return (0, exports.dataOf)(result.body)?.content ?? [];
}
