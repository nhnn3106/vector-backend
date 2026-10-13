"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatVietnamTime = exports.STATEMENT_WARNING_LABELS = exports.ORDER_FLAG_LABELS = exports.WALLET_CATEGORY_LABELS = exports.todayInVietnam = exports.StatementError = void 0;
exports.resolvePeriod = resolvePeriod;
exports.getMyStatement = getMyStatement;
const order_api_1 = require("../orders/order-api");
const orderServiceUrl = () => process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
const VIETNAM_TZ = 'Asia/Ho_Chi_Minh';
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PERIOD_DAYS = 366;
class StatementError extends Error {
}
exports.StatementError = StatementError;
const todayInVietnam = (now = new Date()) => now.toLocaleDateString('sv-SE', { timeZone: VIETNAM_TZ });
exports.todayInVietnam = todayInVietnam;
function resolvePeriod(fromDate, toDate) {
    const today = (0, exports.todayInVietnam)();
    const from = typeof fromDate === 'string' && fromDate.trim() ? fromDate.trim() : `${today.slice(0, 7)}-01`;
    const to = typeof toDate === 'string' && toDate.trim() ? toDate.trim() : today;
    if (!ISO_DAY.test(from) || !ISO_DAY.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
        throw new StatementError('Ngày phải có dạng YYYY-MM-DD.');
    }
    if (from > to)
        throw new StatementError('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.');
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (days > MAX_PERIOD_DAYS)
        throw new StatementError(`Kỳ báo cáo tối đa ${MAX_PERIOD_DAYS} ngày.`);
    return { fromDate: from, toDate: to };
}
async function getMyStatement(caller, period) {
    const params = new URLSearchParams(period);
    const result = await (0, order_api_1.call)(`${orderServiceUrl()}/api/v1/orders/statements/me?${params}`, caller, {}, 20_000);
    if (result.status !== 200)
        throw new StatementError((0, order_api_1.messageOf)(result, 'Không lập được bảng kê đối soát.'));
    return (0, order_api_1.dataOf)(result.body);
}
exports.WALLET_CATEGORY_LABELS = {
    TOP_UP: 'Nạp tiền vào ví',
    PREPAID_HOLD: 'Tạm giữ phí ship (đơn trả trước)',
    FEE_SETTLED: 'Tất toán phí ship',
    FEE_REFUND: 'Hoàn phí ship',
    COD_CREDIT: 'Tiền thu hộ (COD) ghi có',
    FAILED_DELIVERY_FEE: 'Cước đơn COD giao không thành công',
    RETURN_FEE: 'Phí hoàn hàng',
    WITHDRAWAL_REQUEST: 'Tạo lệnh rút tiền',
    WITHDRAWAL_PAID: 'Rút tiền đã chuyển khoản',
    WITHDRAWAL_RETURNED: 'Lệnh rút bị từ chối, trả lại ví',
    UNRECORDED_ADJUSTMENT: 'Biến động số dư không có chứng từ',
    OTHER: 'Giao dịch khác (không tính vào số dư)',
};
exports.ORDER_FLAG_LABELS = {
    PREPAID_STILL_HELD: 'Tiền giữ chưa tất toán/hoàn',
    PREPAID_SETTLEMENT_MISMATCH: 'Số tất toán khác cước của đơn',
    COD_CREDIT_MISMATCH: 'Tiền COD ghi có khác tiền thu hộ',
    RETURN_FEE_MISSING: 'Chưa thu phí hoàn hàng',
};
exports.STATEMENT_WARNING_LABELS = {
    WALLET_NOT_BALANCED: 'Số dư ví không khớp với tổng phát sinh trong kỳ',
    ORDER_FLAGS: 'Có đơn bất thường cần đối soát',
    PERIOD_OPEN: 'Kỳ chưa kết thúc — số cuối kỳ là số tại thời điểm lập',
};
const formatVietnamTime = (iso) => iso
    ? new Date(iso).toLocaleString('sv-SE', { timeZone: VIETNAM_TZ, hour12: false }).slice(0, 16)
    : undefined;
exports.formatVietnamTime = formatVietnamTime;
