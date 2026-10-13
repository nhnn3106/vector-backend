import { Logger } from '@nestjs/common';
import { GeminiFunctionDeclaration } from '../llm/gemini.client';
import { AssistantScope } from '../schemas/assistant-conversation.schema';
import type { AssistantFilesService } from '../files/assistant-files.service';
import type { AssistantActionsService } from '../actions/assistant-actions.service';
import { FILE_TOOLS } from './file-tools';
import { ORDER_WRITE_TOOLS } from './order-tools';
import { FINANCE_TOOLS } from './finance-tools';
import { WALLET_WRITE_TOOLS } from './wallet-tools';
import { formatVietnamTime } from '../finance/statement-api';

/** Ngữ cảnh của một lượt gọi tool: tool luôn chạy với chính token của người hỏi. */
export type ToolContext = {
  userId: string;
  scope: AssistantScope;
  /** Header Authorization nguyên vẹn; quyền truy cập do service đích tự kiểm tra. */
  authorization: string;
  conversationId?: string;
  /** Lời người dùng trong hội thoại (cả lượt này) — để tool đối chiếu con số model truyền vào với điều người dùng thật sự nói. */
  userTexts?: string[];
  services?: { files: AssistantFilesService; actions: AssistantActionsService };
  /** Thẻ thao tác / file tải về sinh ra trong lượt này — gắn vào tin trả lời để giao diện hiển thị. */
  createdActionIds?: string[];
  generatedFiles?: { id: string; fileName: string }[];
  /** Thẻ báo cáo tài chính (bảng kê theo kỳ) gắn vào tin trả lời — giao diện tự tải bảng kê và cho xuất Excel. */
  reports?: AssistantReport[];
};

export type AssistantReport = { kind: 'STATEMENT'; fromDate: string; toDate: string };

export type AssistantTool = {
  declaration: GeminiFunctionDeclaration;
  /** Nhãn tiếng Việt hiển thị trên giao diện ("Đã tra cứu: ..."). */
  label: string;
  scopes: AssistantScope[];
  execute: (context: ToolContext, args: Record<string, any>) => Promise<unknown>;
};

const logger = new Logger('AssistantTools');

const ORDER_STATUSES = [
  'PAYMENT_PENDING', 'CREATED', 'PARTIALLY_ASSIGNED', 'ASSIGNED', 'PICKING_UP', 'PARTIALLY_PICKED_UP',
  'PICKED_UP', 'PARTIALLY_IN_TRANSIT', 'IN_TRANSIT', 'PARTIALLY_DELIVERED',
  'DELIVERED', 'DELAYED', 'RETURNING', 'RETURNED', 'CANCELED',
];

const orderServiceUrl = () => process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
const paymentServiceUrl = () => process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';

/**
 * GET tới service nội bộ bằng token của người dùng. Lỗi được trả về như dữ
 * liệu (không ném) để model tự giải thích cho người dùng thay vì cả lượt hỏng.
 */
async function getJson(url: string, context: ToolContext): Promise<{ ok: boolean; data?: any; error?: string }> {
  try {
    const response = await fetch(url, {
      headers: { Authorization: context.authorization },
      signal: AbortSignal.timeout(8_000),
    });
    const payload = await response.json().catch(() => null);
    if (response.status === 404) return { ok: false, error: 'Không tìm thấy dữ liệu.' };
    if (response.status === 403) return { ok: false, error: 'Người dùng không có quyền xem dữ liệu này.' };
    if (!response.ok) return { ok: false, error: payload?.message || `Dịch vụ trả lỗi ${response.status}.` };
    // order-service bọc trong ApiResponse { data }, payment-service trả thẳng entity.
    return { ok: true, data: payload?.data !== undefined ? payload.data : payload };
  } catch (error: any) {
    logger.warn(`Tool request to ${url} failed: ${error.message}`);
    return { ok: false, error: 'Không kết nối được dịch vụ, vui lòng thử lại sau.' };
  }
}

const clampLimit = (value: unknown, fallback = 5) => {
  const limit = Number(value);
  return Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 10) : fallback;
};

/**
 * Chỉ đưa cho model những trường cần để trả lời. Bỏ SĐT và nhãn sổ địa chỉ
 * (alias là dữ liệu riêng của doanh nghiệp) để không gửi ra nhà cung cấp LLM.
 */
const summarizeOrder = (order: any, withTimeline = false) => ({
  orderCode: order.orderCode,
  status: order.status,
  serviceType: order.serviceType,
  paymentMethod: order.paymentMethod,
  paymentStatus: order.paymentStatus,
  shippingFee: order.shippingFee,
  finalAmount: order.finalAmount,
  // totalAmount của order-service là phí ship; tiền thu hộ = giá trị khai báo × số kiện (đơn COD).
  codAmount:
    order.paymentMethod === 'COD'
      ? (order.items ?? []).reduce((sum: number, item: any) => sum + Number(item.declaredValue ?? 0) * Number(item.quantity ?? 1), 0)
      : 0,
  createdAt: order.createdAt,
  deliveredAt: order.deliveredAt,
  from: order.contact ? [order.contact.senderDistrict, order.contact.senderProvince].filter(Boolean).join(', ') : undefined,
  to: order.contact
    ? { name: order.contact.receiverName, address: order.contact.receiverAddress }
    : undefined,
  items: (order.items ?? []).map((item: any) => item.itemName).filter(Boolean),
  timeline: withTimeline
    ? (order.histories ?? [])
        .slice()
        .sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
        .slice(-8)
        .map((history: any) => ({ at: history.createdAt, status: history.status, note: history.description }))
    : undefined,
});

const searchOrdersTool = (name: string, description: string, scopes: AssistantScope[]): AssistantTool => ({
  label: 'Danh sách đơn hàng',
  scopes,
  declaration: {
    name,
    description,
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ORDER_STATUSES, description: 'Lọc theo trạng thái đơn.' },
        keyword: { type: 'string', description: 'Từ khoá: mã đơn, tên hoặc địa chỉ người nhận.' },
        fromDate: { type: 'string', description: 'Ngày bắt đầu, định dạng YYYY-MM-DD.' },
        toDate: { type: 'string', description: 'Ngày kết thúc, định dạng YYYY-MM-DD.' },
        limit: { type: 'integer', description: 'Số đơn tối đa trả về (1-10), mặc định 5.' },
      },
    },
  },
  async execute(context, args) {
    const params = new URLSearchParams({ page: '0', size: String(clampLimit(args.limit)) });
    if (args.status && ORDER_STATUSES.includes(args.status)) params.append('statuses', args.status);
    if (args.keyword) params.set('keyword', String(args.keyword));
    if (args.fromDate) params.set('fromDate', String(args.fromDate));
    if (args.toDate) params.set('toDate', String(args.toDate));
    // order-service tự khoá người gọi không đặc quyền vào đơn của chính họ.
    const result = await getJson(`${orderServiceUrl()}/api/v1/orders?${params}`, context);
    if (!result.ok) return { error: result.error };
    return {
      totalMatching: result.data?.totalElements ?? 0,
      orders: (result.data?.content ?? []).map((order: any) => summarizeOrder(order)),
    };
  },
});

const orderDetailTool: AssistantTool = {
  label: 'Chi tiết đơn hàng',
  scopes: ['BUSINESS', 'ADMIN'],
  declaration: {
    name: 'get_order_detail',
    description: 'Xem chi tiết và lịch sử trạng thái của một đơn theo mã đơn (orderCode).',
    parameters: {
      type: 'object',
      properties: { orderCode: { type: 'string', description: 'Mã đơn hàng.' } },
      required: ['orderCode'],
    },
  },
  async execute(context, args) {
    const code = String(args.orderCode ?? '').trim();
    if (!code) return { error: 'Thiếu mã đơn.' };
    const result = await getJson(`${orderServiceUrl()}/api/v1/orders/code/${encodeURIComponent(code)}`, context);
    return result.ok ? summarizeOrder(result.data, true) : { error: result.error };
  },
};

const orderStatsTool: AssistantTool = {
  label: 'Báo cáo đơn hàng',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'get_my_order_stats',
    description:
      'Thống kê đơn của doanh nghiệp trong khoảng ngày: tổng đơn, đã giao, đang giao, huỷ, hoàn, tổng phí ship, COD, thời gian giao trung bình. Mặc định 30 ngày gần nhất.',
    parameters: {
      type: 'object',
      properties: {
        fromDate: { type: 'string', description: 'YYYY-MM-DD' },
        toDate: { type: 'string', description: 'YYYY-MM-DD' },
      },
    },
  },
  async execute(context, args) {
    const params = new URLSearchParams();
    if (args.fromDate) params.set('fromDate', String(args.fromDate));
    if (args.toDate) params.set('toDate', String(args.toDate));
    const result = await getJson(`${orderServiceUrl()}/api/v1/orders/stats/me?${params}`, context);
    if (!result.ok) return { error: result.error };
    const { daily, ...summary } = result.data ?? {};
    return summary;
  },
};

const walletTool: AssistantTool = {
  label: 'Số dư ví',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'get_my_wallet',
    description:
      'Xem số dư ví của doanh nghiệp đang đăng nhập: số dư khả dụng (dùng được để trả phí đơn / rút tiền) và tiền đang giữ (phí đơn trả trước chưa xong, lệnh rút chờ duyệt).',
    parameters: { type: 'object', properties: {} },
  },
  async execute(context) {
    const result = await getJson(
      `${paymentServiceUrl()}/api/v1/wallets/user/${encodeURIComponent(context.userId)}`,
      context,
    );
    if (!result.ok) return { error: result.error };
    const wallet = result.data ?? {};
    // payment-service đã chuyển tiền giữ sang holdBalance: balance chính là số dư khả dụng.
    return {
      available: Number(wallet.balance ?? 0),
      held: Number(wallet.holdBalance ?? 0),
      total: Number(wallet.balance ?? 0) + Number(wallet.holdBalance ?? 0),
      currency: wallet.currency,
    };
  },
};

const pendingWithdrawalsTool: AssistantTool = {
  label: 'Lệnh rút chờ duyệt',
  scopes: ['ADMIN'],
  declaration: {
    name: 'list_pending_withdrawals',
    description: 'Liệt kê các lệnh rút tiền đang chờ admin duyệt.',
    parameters: { type: 'object', properties: {} },
  },
  async execute(context) {
    const result = await getJson(`${paymentServiceUrl()}/api/v1/wallets/withdrawals/pending`, context);
    if (!result.ok) return { error: result.error };
    const items = Array.isArray(result.data) ? result.data : [];
    return {
      count: items.length,
      withdrawals: items.slice(0, 10).map((item: any) => ({
        requestCode: item.requestCode,
        amount: item.amount,
        netAmount: item.netAmount,
        bankName: item.bankName,
        source: item.source,
        requestedAt: formatVietnamTime(item.requestedAt),
      })),
    };
  },
};

/**
 * Danh sách tool của agent. Thêm khả năng mới = thêm một phần tử ở đây. Tool
 * ghi (tạo đơn...) chỉ được soạn thẻ nháp qua AssistantActionsService — việc
 * thật chỉ chạy khi người dùng bấm xác nhận trên giao diện.
 */
export const ASSISTANT_TOOLS: AssistantTool[] = [
  searchOrdersTool(
    'search_my_orders',
    'Tìm đơn hàng của doanh nghiệp đang đăng nhập, mới nhất trước. Dùng khi hỏi về đơn gần đây, đơn đang giao, đơn bị huỷ...',
    ['BUSINESS'],
  ),
  searchOrdersTool(
    'search_orders',
    'Tìm đơn hàng trên toàn hệ thống (mọi doanh nghiệp), mới nhất trước. Dùng khi admin hỏi đơn trễ, đơn chưa có tài xế, đơn theo trạng thái...',
    ['ADMIN'],
  ),
  orderDetailTool,
  orderStatsTool,
  walletTool,
  pendingWithdrawalsTool,
  ...FILE_TOOLS,
  ...ORDER_WRITE_TOOLS,
  ...FINANCE_TOOLS,
  ...WALLET_WRITE_TOOLS,
];

export const toolsForScope = (scope: AssistantScope) =>
  ASSISTANT_TOOLS.filter((tool) => tool.scopes.includes(scope));
