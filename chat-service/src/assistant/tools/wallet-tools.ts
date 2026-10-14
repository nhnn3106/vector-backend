import { formatVietnamTime } from '../finance/statement-api';
import { call, dataOf } from '../orders/order-api';
import {
  draftWithdrawal,
  withdrawalFee,
  withdrawalMinAmount,
  WithdrawalClarification,
  WithdrawalDraftError,
} from '../wallet/withdrawal-action';
import type { AssistantTool, ToolContext } from './assistant-tools';

/**
 * Rút tiền ví doanh nghiệp qua trợ lý. Tool chỉ soạn THẺ NHÁP; lệnh rút chỉ
 * được gửi khi người dùng gõ lại đúng số tiền và bấm nút trên thẻ.
 */

const paymentServiceUrl = () => process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';

const caller = (context: ToolContext) => ({ userId: context.userId, authorization: context.authorization });

const WITHDRAWAL_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã chuyển khoản',
  REJECTED: 'Bị từ chối (tiền đã trả lại ví)',
};

const draftWithdrawalTool: AssistantTool = {
  label: 'Soạn lệnh rút tiền',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'draft_withdrawal',
    description:
      `Soạn nháp lệnh rút tiền từ ví doanh nghiệp về tài khoản ngân hàng đã lưu (tối thiểu ${withdrawalMinAmount().toLocaleString('vi-VN')} ₫, phí ${withdrawalFee().toLocaleString('vi-VN')} ₫/lệnh, mỗi lúc chỉ một lệnh chờ duyệt). ` +
      'Server kiểm tra số dư, tài khoản nhận và hiện thẻ xác nhận; lệnh chỉ được gửi khi người dùng tự gõ lại số tiền và bấm nút trên thẻ. ' +
      'Chỉ gọi khi người dùng đã nói rõ số tiền (hoặc "rút hết").',
    parameters: {
      type: 'object',
      properties: {
        amountText: {
          type: 'string',
          description: 'Số tiền NGUYÊN VĂN người dùng nói (VD "200 nghìn", "1tr5", "2.000.000đ") — server tự quy đổi, ưu tiên hơn amount.',
        },
        amount: { type: 'integer', description: 'Số tiền rút đã quy ra đồng (VD "200 nghìn" = 200000, "2 triệu" = 2000000).' },
        withdrawAll: { type: 'boolean', description: 'true khi người dùng muốn rút toàn bộ số dư khả dụng (bỏ trống amount).' },
        bankAccountHint: {
          type: 'string',
          description: 'Ngân hàng / số đuôi tài khoản người dùng nhắc tới (VD "MB", "đuôi 6789"). Bỏ trống = tài khoản mặc định.',
        },
      },
    },
  },
  async execute(context, args) {
    try {
      const draft = await draftWithdrawal(caller(context), args);
      const { actions } = context.services!;
      const action = await actions.create(context.userId, context.conversationId as string, 'CREATE_WITHDRAWAL', draft);
      context.createdActionIds?.push(String(action._id));
      return {
        ...(await actions.summaryForModel(action, caller(context))),
        note: 'Đã hiện thẻ rút tiền. Lệnh CHƯA được gửi — người dùng phải gõ lại số tiền trên thẻ và bấm "Gửi lệnh rút".',
      };
    } catch (error) {
      if (error instanceof WithdrawalClarification) {
        return {
          needsClarification: true,
          question: error.question,
          options: error.options,
          note: 'Chưa soạn thẻ. Hỏi lại người dùng (liệt kê ngân hàng + 4 số cuối), không tự chọn.',
        };
      }
      if (error instanceof WithdrawalDraftError) return { error: error.message };
      throw error;
    }
  },
};

const myWithdrawalsTool: AssistantTool = {
  label: 'Lệnh rút tiền',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'get_my_withdrawals',
    description: 'Xem các lệnh rút tiền gần đây của doanh nghiệp và trạng thái (chờ duyệt / đã chuyển khoản / bị từ chối kèm lý do).',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'Số lệnh (1-10), mặc định 5.' } },
    },
  },
  async execute(context, args) {
    const result = await call(`${paymentServiceUrl()}/api/v1/wallets/withdrawals`, caller(context));
    if (result.status !== 200) return { error: 'Không đọc được danh sách lệnh rút.' };
    const items = dataOf(result.body);
    const list = (Array.isArray(items) ? items : [])
      .slice()
      .sort((a: any, b: any) => String(b.requestedAt ?? '').localeCompare(String(a.requestedAt ?? '')));
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit) || 5), 1), 10);
    return {
      total: list.length,
      withdrawals: list.slice(0, limit).map((item: any) => ({
        requestCode: item.requestCode,
        amount: Number(item.amount ?? 0),
        fee: Number(item.feeAmount ?? 0),
        netAmount: Number(item.netAmount ?? 0),
        status: WITHDRAWAL_STATUS_LABELS[item.status] ?? item.status,
        bank: item.bankName,
        accountEnding: String(item.accountNumber ?? '').slice(-4),
        // Giờ VN dạng "2026-10-11 22:16" — payment trả UTC (hậu tố Z), model không tự đổi múi giờ.
        requestedAt: formatVietnamTime(item.requestedAt),
        processedAt: formatVietnamTime(item.processedAt),
        rejectReason: item.rejectReason ?? undefined,
      })),
    };
  },
};

export const WALLET_WRITE_TOOLS: AssistantTool[] = [draftWithdrawalTool, myWithdrawalsTool];
