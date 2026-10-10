import {
  formatVietnamTime,
  getMyStatement,
  ORDER_FLAG_LABELS,
  resolvePeriod,
  STATEMENT_WARNING_LABELS,
  StatementError,
  WALLET_CATEGORY_LABELS,
} from '../finance/statement-api';
import type { AssistantTool, ToolContext } from './assistant-tools';

/**
 * Báo cáo tài chính của doanh nghiệp — chỉ đọc. Mọi con số lấy từ bảng kê đối
 * soát (cùng API với /dashboard/statements). Chỉ gửi AI phần tổng và các dòng
 * biến động ví đã lọc, không gửi danh sách từng đơn kèm người nhận.
 */

const num = (value: unknown) => (value === null || value === undefined ? 0 : Number(value));

const balances = (value: any) =>
  value ? { available: num(value.available), held: num(value.held), total: num(value.total) } : undefined;

const callerOf = (context: ToolContext) => ({ userId: context.userId, authorization: context.authorization });

/** Gắn thẻ báo cáo (có nút tải bảng kê Excel) vào tin trả lời — mỗi kỳ một thẻ. */
function attachReport(context: ToolContext, period: { fromDate: string; toDate: string }) {
  context.reports ??= [];
  if (!context.reports.some((report) => report.fromDate === period.fromDate && report.toDate === period.toDate)) {
    context.reports.push({ kind: 'STATEMENT', ...period });
  }
}

const statementTool: AssistantTool = {
  label: 'Báo cáo tài chính',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'get_my_statement',
    description:
      'Báo cáo tài chính (bảng kê đối soát) của doanh nghiệp trong một kỳ: số đơn đã chốt, tổng cước, ưu đãi, phí trừ ví, hoàn phí, phí hoàn hàng, tiền COD đã thu và đã về ví, ' +
      'số dư ví đầu/cuối kỳ, phát sinh ví theo loại, đơn bất thường. Dùng cho câu hỏi kiểu "tháng 9 tốn bao nhiêu tiền ship", "COD đã về ví chưa", "đối soát tháng này". ' +
      'Mặc định: từ đầu tháng tới hôm nay. Gọi tool này sẽ hiện kèm thẻ báo cáo có nút tải bảng kê Excel.',
    parameters: {
      type: 'object',
      properties: {
        fromDate: { type: 'string', description: 'Ngày đầu kỳ YYYY-MM-DD.' },
        toDate: { type: 'string', description: 'Ngày cuối kỳ YYYY-MM-DD (tối đa 366 ngày).' },
      },
    },
  },
  async execute(context, args) {
    let period: { fromDate: string; toDate: string };
    let statement: any;
    try {
      period = resolvePeriod(args.fromDate, args.toDate);
      statement = await getMyStatement(callerOf(context), period);
    } catch (error) {
      if (error instanceof StatementError) return { error: error.message };
      throw error;
    }
    attachReport(context, period);

    const totals = statement?.orderTotals ?? {};
    const wallet = statement?.wallet ?? {};
    const flagged = (statement?.orders ?? []).filter((line: any) => line.flags?.length);
    return {
      period: { ...period, periodClosed: !!statement?.periodClosed },
      dateBasis:
        'Đơn tính vào kỳ theo ngày chốt (giao xong, hoặc hoàn/huỷ). Đơn còn đang giao chưa có trong bảng kê — xem phần inProgress.',
      orders: {
        total: totals.orders ?? 0,
        delivered: totals.delivered ?? 0,
        partiallyDelivered: totals.partiallyDelivered ?? 0,
        returned: totals.returned ?? 0,
        canceled: totals.canceled ?? 0,
        flagged: totals.flaggedOrders ?? 0,
      },
      shippingFees: {
        note: 'Không tính đơn huỷ. shippingFee = cước sau ưu đãi.',
        listPrice: num(totals.listPrice),
        surcharges: num(totals.peakSurcharge) + num(totals.rainSurcharge) + num(totals.demandSurcharge),
        tierDiscount: num(totals.tierDiscount),
        voucherDiscount: num(totals.voucherDiscount),
        shippingFee: num(totals.shippingFee),
        paidByRecipient: num(totals.recipientPaidShippingFee),
      },
      walletCharges: {
        note: 'Tiền ví doanh nghiệp đã bị trừ cho các đơn trong kỳ.',
        prepaidSettled: num(totals.prepaidSettled),
        prepaidRefunded: num(totals.prepaidRefunded),
        failedDeliveryFee: num(totals.failedDeliveryFee),
        returnFee: num(totals.returnFee),
        walletCharged: num(totals.walletCharged),
        stillHeld: num(totals.stillHeld),
      },
      cod: {
        collected: num(totals.codCollected),
        creditedToWallet: num(totals.codCredited),
        notYetCredited: Math.max(0, num(totals.codCollected) - num(totals.codCredited)),
      },
      inProgress: {
        orders: num(statement?.inProgress?.orders),
        prepaidHeld: num(statement?.inProgress?.prepaidAmount),
      },
      wallet: wallet.walletFound === false
        ? { found: false }
        : {
            opening: balances(wallet.opening),
            closing: balances(wallet.closing),
            current: balances(wallet.currentWallet),
            balanced: !!wallet.balanced,
            byCategory: (wallet.categories ?? [])
              .filter((line: any) => line.count > 0)
              .map((line: any) => ({
                category: line.category,
                label: WALLET_CATEGORY_LABELS[line.category] ?? line.category,
                count: line.count,
                availableDelta: num(line.availableDelta),
                totalDelta: num(line.totalDelta),
              })),
          },
      crossCheckMismatches: (statement?.crossCheck ?? [])
        .filter((line: any) => Math.abs(num(line.difference)) >= 1)
        .map((line: any) => ({ category: line.category, fromOrders: num(line.fromOrders), fromWallet: num(line.fromWallet), difference: num(line.difference) })),
      warnings: (statement?.warnings ?? []).map((code: string) => STATEMENT_WARNING_LABELS[code] ?? code),
      flaggedOrders: flagged.slice(0, 10).map((line: any) => ({
        orderCode: line.orderCode,
        flags: (line.flags ?? []).map((flag: string) => ORDER_FLAG_LABELS[flag] ?? flag),
      })),
      reportCard: 'Đã hiện thẻ báo cáo kèm nút tải bảng kê Excel/CSV cho người dùng.',
    };
  },
};

const DIRECTIONS = ['IN', 'OUT'];

const movementsTool: AssistantTool = {
  label: 'Biến động ví',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'get_my_wallet_movements',
    description:
      'Liệt kê các giao dịch làm thay đổi ví doanh nghiệp trong một kỳ (mới nhất trước), có lọc theo loại, chiều cộng/trừ, ngày, khoảng số tiền, mã đơn. ' +
      'Dùng để giải thích "vì sao ví bị trừ 200k ngày 5/10", "tiền COD đơn X về ví chưa", "tuần này nạp bao nhiêu lần". ' +
      'availableDelta là mức thay đổi số dư khả dụng (âm = bị trừ/tạm giữ), heldDelta là phần tiền đang giữ.',
    parameters: {
      type: 'object',
      properties: {
        fromDate: { type: 'string', description: 'YYYY-MM-DD; mặc định đầu tháng.' },
        toDate: { type: 'string', description: 'YYYY-MM-DD; mặc định hôm nay.' },
        onDate: { type: 'string', description: 'Chỉ lấy giao dịch trong đúng ngày này (YYYY-MM-DD, giờ Việt Nam).' },
        category: { type: 'string', enum: Object.keys(WALLET_CATEGORY_LABELS) },
        direction: { type: 'string', enum: DIRECTIONS, description: 'IN = cộng vào số dư khả dụng, OUT = bị trừ/tạm giữ.' },
        minAmount: { type: 'number', description: 'Giá trị tuyệt đối tối thiểu của mức thay đổi.' },
        maxAmount: { type: 'number', description: 'Giá trị tuyệt đối tối đa của mức thay đổi.' },
        orderCode: { type: 'string', description: 'Chỉ lấy giao dịch của đơn này.' },
        limit: { type: 'integer', description: 'Số dòng trả về (1-30), mặc định 15.' },
      },
    },
  },
  async execute(context, args) {
    let period: { fromDate: string; toDate: string };
    let statement: any;
    try {
      const onDate = typeof args.onDate === 'string' && args.onDate.trim() ? args.onDate.trim() : undefined;
      period = resolvePeriod(args.fromDate ?? onDate, args.toDate ?? onDate);
      statement = await getMyStatement(callerOf(context), period);
    } catch (error) {
      if (error instanceof StatementError) return { error: error.message };
      throw error;
    }
    if (statement?.wallet?.walletFound === false) return { period, count: 0, movements: [], note: 'Doanh nghiệp chưa có ví.' };

    const onDate = typeof args.onDate === 'string' ? args.onDate.trim() : '';
    const orderCode = typeof args.orderCode === 'string' ? args.orderCode.trim().toUpperCase() : '';
    const minAmount = Number.isFinite(Number(args.minAmount)) ? Math.abs(Number(args.minAmount)) : null;
    const maxAmount = Number.isFinite(Number(args.maxAmount)) && args.maxAmount !== null && args.maxAmount !== undefined
      ? Math.abs(Number(args.maxAmount))
      : null;
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit) || 15), 1), 30);

    const matches = (statement?.wallet?.movements ?? [])
      .map((movement: any) => ({ ...movement, localAt: formatVietnamTime(movement.at) }))
      .filter((movement: any) => {
        const delta = num(movement.availableDelta);
        const size = Math.abs(delta) || Math.abs(num(movement.amount));
        if (args.category && movement.category !== args.category) return false;
        if (args.direction === 'IN' && !(delta > 0)) return false;
        if (args.direction === 'OUT' && !(delta < 0)) return false;
        if (onDate && !String(movement.localAt ?? '').startsWith(onDate)) return false;
        if (orderCode && String(movement.orderCode ?? '').toUpperCase() !== orderCode) return false;
        if (minAmount !== null && size < minAmount) return false;
        if (maxAmount !== null && size > maxAmount) return false;
        return true;
      })
      .sort((a: any, b: any) => String(b.at).localeCompare(String(a.at)));

    return {
      period,
      count: matches.length,
      sumAvailableDelta: matches.reduce((sum: number, movement: any) => sum + num(movement.availableDelta), 0),
      movements: matches.slice(0, limit).map((movement: any) => ({
        at: movement.localAt,
        category: WALLET_CATEGORY_LABELS[movement.category] ?? movement.category,
        amount: num(movement.amount),
        availableDelta: num(movement.availableDelta),
        heldDelta: num(movement.heldDelta),
        orderCode: movement.orderCode ?? undefined,
        description: movement.description ?? undefined,
        referenceCode: movement.referenceCode ?? undefined,
      })),
      truncated: matches.length > limit,
    };
  },
};

export const FINANCE_TOOLS: AssistantTool[] = [statementTool, movementsTool];
