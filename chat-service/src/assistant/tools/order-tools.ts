import { OrderApiError, getOrderList, getSavedAddresses } from '../orders/order-api';
import {
  ChatOrderInput,
  draftChatOrders,
  draftFileOrders,
  MAX_BATCH_ORDERS,
  OrderActionDraft,
  OrderClarification,
  OrderDraftError,
  PickupInput,
  pickupInputOf,
} from '../orders/order-action';
import { ColumnMapping, IMPORT_COLUMNS, MAX_IMPORT_ROWS, sanitizeColumnMapping } from '../orders/order-import';
import { confirmedPackageDefaults, packageDefaultProblems, packageDefaultsOf } from '../orders/package-defaults';
import type { AssistantActionType } from '../actions/assistant-action.schema';
import type { AssistantTool, ToolContext } from './assistant-tools';

/**
 * Tool soạn đơn và tổng hợp đơn cho doanh nghiệp. Tool soạn đơn KHÔNG tạo
 * đơn: chúng kiểm tra, tìm vị trí, báo giá rồi lưu một thẻ nháp; đơn chỉ được
 * tạo khi người dùng bấm "Tạo đơn" trên thẻ.
 */

const ITEM_SCHEMA = {
  type: 'object',
  properties: {
    itemName: { type: 'string', description: 'Tên hàng.' },
    quantity: { type: 'integer', description: 'Số kiện cùng quy cách (mặc định 1).' },
    weight: { type: 'number', description: 'Cân nặng MỖI kiện (kg).' },
    length: { type: 'integer', description: 'Dài (cm).' },
    width: { type: 'integer', description: 'Rộng (cm).' },
    height: { type: 'integer', description: 'Cao (cm).' },
    declaredValue: {
      type: 'number',
      description: 'Giá trị khai báo MỖI kiện (VND), BẮT BUỘC > 0 — hỏi người dùng nếu chưa có. Tài xế thu tiền hàng này của người nhận trừ khi goodsPaid = true.',
    },
    isFragile: { type: 'boolean' },
    goodsPaid: {
      type: 'boolean',
      description: 'true nếu người nhận ĐÃ trả tiền hàng cho doanh nghiệp (tài xế không thu tiền hàng kiện này). Mặc định false.',
    },
  },
};

const ORDER_PROPERTIES = {
  receiverName: { type: 'string' },
  receiverPhone: { type: 'string' },
  receiverAddress: { type: 'string', description: 'Địa chỉ giao đầy đủ: số nhà, đường, phường, quận, tỉnh/thành.' },
  receiverSavedAddressLabel: {
    type: 'string',
    description: 'Tên gợi nhớ của người nhận trong sổ địa chỉ (nếu người dùng nhắc tới) — lấy tên, SĐT, vị trí theo sổ.',
  },
  items: { type: 'array', items: ITEM_SCHEMA, description: 'Mỗi phần tử là một loại kiện.' },
  paymentMethod: {
    type: 'string',
    enum: ['COD', 'PREPAID'],
    description: 'COD = người nhận trả phí ship (và tiền hàng nếu có); PREPAID = trừ ví doanh nghiệp.',
  },
  serviceType: { type: 'string', enum: ['STANDARD', 'EXPRESS'], description: 'Mặc định STANDARD; EXPRESS = hoả tốc, chuyến riêng.' },
  note: { type: 'string', description: 'Ghi chú cho tài xế.' },
};

const PICKUP_PROPERTIES = {
  pickupMentioned: {
    type: 'string',
    description:
      'Nguyên văn điểm lấy hàng người dùng nói trong hội thoại (VD "Kho Thủ Đức", "12 Lê Lợi Q1"). Để chuỗi rỗng nếu người dùng KHÔNG nhắc tới điểm lấy.',
  },
  pickupSavedAddressLabel: {
    type: 'string',
    description: 'Tên gợi nhớ của điểm lấy hàng trong sổ địa chỉ. Bỏ trống cả hai trường pickup = địa chỉ lấy mặc định của doanh nghiệp.',
  },
  pickupAddress: { type: 'string', description: 'Địa chỉ lấy hàng gõ tự do (chỉ khi không có trong sổ địa chỉ).' },
};

const SOURCE_DOCUMENT_PROPERTY = {
  sourceDocumentId: {
    type: 'string',
    description:
      'fileId của ảnh/PDF (phiếu gửi hàng, hoá đơn, ảnh chụp danh sách...) mà bạn đã đọc ra thông tin đơn. BẮT BUỘC điền khi dữ liệu lấy từ ảnh/PDF — thẻ sẽ bắt người dùng đối chiếu với file gốc.',
  },
};

const pickupOf = (args: Record<string, any>): PickupInput | undefined => pickupInputOf(args);

/** Đánh dấu nháp đọc từ ảnh/PDF: người dùng phải tick "đã đối chiếu" trên thẻ mới tạo được. */
async function markDocumentSource(context: ToolContext, draft: OrderActionDraft, fileId: unknown) {
  if (typeof fileId !== 'string' || !fileId.trim()) return;
  const file = await context.services!.files.findOwned(context.userId, fileId.trim());
  if (file.kind !== 'DOCUMENT') return;
  draft.source = { kind: 'DOCUMENT', fileId: String(file._id), fileName: file.fileName };
  draft.notices.unshift(
    `Thông tin đơn do AI đọc từ "${file.fileName}" — đối chiếu kỹ tên, SĐT, địa chỉ, cân nặng, kích thước với file gốc trước khi tạo.`,
  );
}

const caller = (context: ToolContext) => ({ userId: context.userId, authorization: context.authorization });

async function saveDraft(context: ToolContext, type: AssistantActionType, draft: OrderActionDraft) {
  const { actions } = context.services!;
  const action = await actions.create(context.userId, context.conversationId as string, type, draft);
  context.createdActionIds?.push(String(action._id));
  return {
    ...(await actions.summaryForModel(action, caller(context))),
    note: 'Đã hiện thẻ nháp cho người dùng. Đơn CHƯA được tạo — người dùng phải tự bấm nút trên thẻ.',
  };
}

async function guarded<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof OrderClarification) {
      return {
        needsClarification: true,
        question: error.question,
        options: error.options,
        note: 'Chưa soạn thẻ. Hỏi lại người dùng đúng câu này (liệt kê các lựa chọn), không tự chọn.',
      };
    }
    if (error instanceof OrderDraftError) return { error: error.message, problems: error.problems };
    if (error instanceof OrderApiError) return { error: error.message };
    throw error;
  }
}

const listSavedAddressesTool: AssistantTool = {
  label: 'Sổ địa chỉ',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'list_saved_addresses',
    description: 'Xem các tên gợi nhớ trong sổ địa chỉ của doanh nghiệp (điểm lấy/giao hay dùng) và địa chỉ lấy hàng mặc định.',
    parameters: { type: 'object', properties: {} },
  },
  async execute(context) {
    const saved = await getSavedAddresses(caller(context));
    return {
      addresses: saved.map((item) => ({ label: item.label, address: item.address, isDefault: item.isDefault })),
    };
  },
};

const draftOrderTool: AssistantTool = {
  label: 'Soạn đơn',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'draft_order',
    description:
      'Soạn nháp MỘT đơn giao hàng (một điểm lấy, một người nhận, một hoặc nhiều loại kiện) từ yêu cầu của người dùng. ' +
      'Server kiểm tra dữ liệu, tìm vị trí, báo giá, kiểm tra ví và hiện thẻ nháp; người dùng bấm nút trên thẻ mới tạo đơn. ' +
      'Chỉ gọi khi đã có đủ: người nhận (tên, SĐT, địa chỉ — hoặc tên gợi nhớ trong sổ), mỗi kiện có tên, cân nặng, kích thước, và cách thanh toán. ' +
      'Thiếu thì HỎI người dùng, không tự đoán số liệu.',
    parameters: {
      type: 'object',
      properties: { ...ORDER_PROPERTIES, ...PICKUP_PROPERTIES, ...SOURCE_DOCUMENT_PROPERTY },
      required: ['items', 'paymentMethod', 'pickupMentioned'],
    },
  },
  async execute(context, args) {
    return guarded(async () => {
      const draft = await draftChatOrders(caller(context), [args as ChatOrderInput], pickupOf(args), 'SINGLE');
      await markDocumentSource(context, draft, args.sourceDocumentId);
      return saveDraft(context, 'CREATE_ORDER', draft);
    });
  },
};

const draftOrdersTool: AssistantTool = {
  label: 'Soạn nhiều đơn',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'draft_orders',
    description:
      `Soạn nháp NHIỀU đơn cùng lúc từ danh sách người dùng dán/gõ trong chat hoặc đọc từ ảnh/PDF đính kèm (tối đa ${MAX_BATCH_ORDERS} đơn, chung một điểm lấy). ` +
      'Thẻ nháp hiện bảng các đơn, đơn thiếu/sai thông tin bị đánh dấu để người dùng xử lý; đơn cùng người nhận có thể gộp thành một đơn nhiều kiện ngay trên thẻ. ' +
      'Với file Excel/CSV dùng draft_orders_from_file.',
    parameters: {
      type: 'object',
      properties: {
        orders: { type: 'array', items: { type: 'object', properties: ORDER_PROPERTIES } },
        ...PICKUP_PROPERTIES,
        ...SOURCE_DOCUMENT_PROPERTY,
      },
      required: ['orders', 'pickupMentioned'],
    },
  },
  async execute(context, args) {
    return guarded(async () => {
      const orders = Array.isArray(args.orders) ? (args.orders as ChatOrderInput[]) : [];
      const draft = await draftChatOrders(caller(context), orders, pickupOf(args), 'BATCH');
      await markDocumentSource(context, draft, args.sourceDocumentId);
      return saveDraft(context, 'CREATE_ORDERS_BATCH', draft);
    });
  },
};

const MAPPING_PROPERTIES = Object.fromEntries(
  IMPORT_COLUMNS.map((column) => [
    column.field,
    { type: 'string', description: `Tên cột trong file ứng với "${column.header.replace(' *', '')}"${column.required ? ' (bắt buộc)' : ''}. ${column.hint}` },
  ]),
);

const draftOrdersFromFileTool: AssistantTool = {
  label: 'Soạn đơn từ file',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'draft_orders_from_file',
    description:
      `Soạn nháp đơn hàng loạt từ file Excel/CSV đính kèm (tối đa ${MAX_IMPORT_ROWS} dòng). Mỗi dòng là một loại kiện; các dòng cùng "Mã tham chiếu" gộp thành một đơn nhiều kiện. ` +
      'Gọi describe_file trước. Nếu file theo mẫu (orderTemplateColumnsMatched cao) thì bỏ trống columnMapping; nếu tên cột khác mẫu, truyền columnMapping ghép từng trường với tên cột thật trong file. ' +
      'Mỗi cột chỉ ghép cho MỘT trường. Kích thước ghi gộp một ô (VD 30x20x10) thì ghép vào dimensions và bỏ trống length/width/height. Ô địa chỉ hoặc tên ghi tên gợi nhớ trong sổ thì cứ ghép vào receiverAddress/receiverName — server tự nhận ra. ' +
      'Server tự đọc toàn bộ file, kiểm tra, tìm vị trí, báo giá và hiện thẻ bảng để người dùng duyệt.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string' },
        sheet: { type: 'string' },
        columnMapping: { type: 'object', properties: MAPPING_PROPERTIES, description: 'Chỉ dùng khi file khác mẫu.' },
        defaultPaymentMethod: {
          type: 'string',
          enum: ['COD', 'PREPAID'],
          description: 'Cách thanh toán áp cho mọi dòng thiếu cột/ô thanh toán — chỉ điền khi người dùng đã nói rõ (VD "COD hết").',
        },
        defaultServiceType: { type: 'string', enum: ['STANDARD', 'EXPRESS'], description: 'Dịch vụ cho mọi dòng để trống.' },
        defaultPackage: {
          type: 'object',
          description:
            'Quy cách kiện chung áp cho các dòng file thiếu cột hoặc để trống ô (số kiện, cân nặng, kích thước, tên hàng). ' +
            'CHỈ điền khi người dùng đã nói rõ trong cuộc trò chuyện (VD "tất cả 1 kiện 20x15x10cm"); chỉ điền đúng các con số họ nói, ' +
            'và chỉ các phần file còn thiếu (needsPackageDefaults) — file đã có cột cân nặng/tên hàng thì bỏ trống các trường đó. ' +
            'Không suy ra từ tên hàng, không tự đặt giá trị phổ biến. Không có giá trị hàng/COD — tiền thu hộ luôn lấy từ file.',
          properties: {
            quantity: { type: 'integer', description: 'Số kiện mỗi dòng/đơn.' },
            weightKg: { type: 'number', description: 'Cân nặng MỖI kiện (kg).' },
            lengthCm: { type: 'integer', description: 'Dài (cm).' },
            widthCm: { type: 'integer', description: 'Rộng (cm).' },
            heightCm: { type: 'integer', description: 'Cao (cm).' },
            itemName: { type: 'string', description: 'Tên hàng chung, đúng như người dùng nói.' },
          },
        },
        ...PICKUP_PROPERTIES,
      },
      required: ['fileId'],
    },
  },
  async execute(context, args) {
    return guarded(async () => {
      const { files } = context.services!;
      const file = await files.findOwned(context.userId, String(args.fileId ?? ''));
      if (file.kind === 'DOCUMENT') {
        return { error: 'File này là ảnh/PDF. Tự đọc nội dung rồi dùng draft_order / draft_orders kèm sourceDocumentId.' };
      }
      const sheet = files.pickSheet(file, args.sheet ? String(args.sheet) : undefined);
      let mapping: ColumnMapping | undefined;
      if (args.columnMapping && typeof args.columnMapping === 'object') {
        const checked = sanitizeColumnMapping(args.columnMapping);
        if (checked.conflicts.length) {
          return {
            error: 'Phép ghép cột không hợp lệ: mỗi cột của file chỉ được ghép cho MỘT trường. Sửa columnMapping rồi gọi lại.',
            problems: checked.conflicts,
          };
        }
        mapping = checked.mapping;
      }
      const requested = packageDefaultsOf(args.defaultPackage);
      const { pkg: packageDefaults, dropped } = requested
        ? confirmedPackageDefaults(requested, context.userTexts ?? [])
        : { pkg: undefined, dropped: [] as string[] };
      if (packageDefaults) {
        const problems = packageDefaultProblems(packageDefaults);
        if (problems.length) return { error: 'Quy cách chung không hợp lệ, chưa soạn thẻ.', problems };
      }
      // Giá trị người dùng chưa nói không bao giờ được áp; báo lại để model không khẳng định đã dùng.
      const droppedNote = dropped.length
        ? { ignoredPackageDefaults: dropped, ignoredNote: 'Đã bỏ qua các giá trị quy cách người dùng chưa nói — không nhắc lại như đã áp dụng.' }
        : {};
      const draft = await draftFileOrders(
        caller(context),
        {
          fileId: String(file._id),
          fileName: file.fileName,
          sheet: sheet.name,
          rows: sheet.rows,
          mapping: mapping && Object.keys(mapping).length ? mapping : undefined,
          notices: file.notices ?? [],
        },
        pickupOf(args),
        { paymentMethod: args.defaultPaymentMethod, serviceType: args.defaultServiceType, package: packageDefaults },
      );
      if (draft.fileErrors.length) {
        const needs = draft.missingPackageFields ?? [];
        return {
          error: 'File chưa đọc được thành đơn.',
          problems: draft.fileErrors,
          ...droppedNote,
          ...(needs.length
            ? {
                needsPackageDefaults: needs,
                note:
                  'Đừng bảo người dùng gửi lại file. Hỏi đúng MỘT câu về quy cách chung cho mọi đơn còn thiếu (' +
                  needs.join(', ') +
                  ') rồi gọi lại tool với defaultPackage đúng các số họ nói. Muốn mỗi đơn một quy cách khác thì họ thêm cột vào file (có thể ghi gộp cột "Kích thước" dạng 30x20x10).',
              }
            : {}),
        };
      }
      if (!draft.orders.length) return { error: 'File không có dòng đơn hàng nào.' };
      const saved = await saveDraft(context, 'CREATE_ORDERS_BATCH', draft);
      return dropped.length ? { ...saved, ...droppedNote } : saved;
    });
  },
};

// ---------------------------------------------------------------------------
// Tổng hợp đơn đã tạo
// ---------------------------------------------------------------------------

const STATUS_LABELS: Record<string, string> = {
  PAYMENT_PENDING: 'Chờ thanh toán',
  CREATED: 'Mới tạo',
  PARTIALLY_ASSIGNED: 'Đã gán một phần',
  ASSIGNED: 'Đã có tài xế',
  PICKING_UP: 'Đang lấy hàng',
  PARTIALLY_PICKED_UP: 'Đã lấy một phần',
  PICKED_UP: 'Đã lấy hàng',
  PARTIALLY_IN_TRANSIT: 'Đang giao một phần',
  IN_TRANSIT: 'Đang giao',
  PARTIALLY_DELIVERED: 'Đã giao một phần',
  DELIVERED: 'Đã giao',
  DELAYED: 'Trễ',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  CANCELED: 'Đã huỷ',
};

const MAX_SUMMARY_PAGES = 10;
const PAGE_SIZE = 100;

async function fetchOrders(context: ToolContext, args: Record<string, any>) {
  const orders: any[] = [];
  for (let page = 0; page < MAX_SUMMARY_PAGES; page++) {
    const params = new URLSearchParams({ page: String(page), size: String(PAGE_SIZE) });
    if (args.fromDate) params.set('fromDate', String(args.fromDate));
    if (args.toDate) params.set('toDate', String(args.toDate));
    if (args.status && STATUS_LABELS[args.status]) params.append('statuses', String(args.status));
    const batch = await getOrderList(caller(context), params);
    orders.push(...batch);
    if (batch.length < PAGE_SIZE) return { orders, truncated: false };
  }
  return { orders, truncated: true };
}

/**
 * Tiền hàng tài xế thu của người nhận: order-service trả sẵn codAmount (quy cách
 * chưa "Đã thanh toán", mọi phương thức trả ship). Bản cũ không có thì COD = tổng
 * giá trị khai báo × số kiện. totalAmount của order-service là phí ship.
 */
const codAmountOf = (order: any) =>
  order.codAmount !== undefined && order.codAmount !== null
    ? Number(order.codAmount) || 0
    : order.paymentMethod === 'COD'
      ? (order.items ?? []).reduce((sum: number, item: any) => sum + Number(item.declaredValue ?? 0) * Number(item.quantity ?? 1), 0)
      : 0;

const dayOf = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) : 'Không rõ';

const GROUPERS: Record<string, (order: any) => string> = {
  day: (order) => dayOf(order.createdAt),
  status: (order) => STATUS_LABELS[order.status] ?? order.status,
  receiver: (order) => order.contact?.receiverName || 'Không rõ',
  district: (order) => order.contact?.receiverDistrict || 'Không rõ',
  paymentMethod: (order) => (order.paymentMethod === 'PREPAID' ? 'Trả qua ví' : 'COD'),
  serviceType: (order) => (order.serviceType === 'EXPRESS' ? 'Hoả tốc' : 'Tiêu chuẩn'),
};

const summarizeOrdersTool: AssistantTool = {
  label: 'Tổng hợp đơn',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'summarize_my_orders',
    description:
      'Tổng hợp các đơn đã tạo của doanh nghiệp theo nhóm (ngày, trạng thái, người nhận, quận giao, cách thanh toán, dịch vụ): số đơn, số kiện, tổng phí ship, tổng thu hộ. ' +
      'Dùng cho các câu hỏi kiểu "tổng hợp đơn tuần này theo ngày", "khách nào nhận nhiều đơn nhất". Muốn file Excel thì dùng export_my_orders.',
    parameters: {
      type: 'object',
      properties: {
        groupBy: { type: 'string', enum: Object.keys(GROUPERS) },
        fromDate: { type: 'string', description: 'YYYY-MM-DD' },
        toDate: { type: 'string', description: 'YYYY-MM-DD' },
        status: { type: 'string', enum: Object.keys(STATUS_LABELS) },
      },
      required: ['groupBy'],
    },
  },
  async execute(context, args) {
    return guarded(async () => {
      const grouper = GROUPERS[args.groupBy] ?? GROUPERS.day;
      const { orders, truncated } = await fetchOrders(context, args);
      const groups = new Map<string, { orders: number; packages: number; shippingFee: number; codAmount: number; delivered: number }>();
      for (const order of orders) {
        const key = grouper(order);
        const group = groups.get(key) ?? { orders: 0, packages: 0, shippingFee: 0, codAmount: 0, delivered: 0 };
        group.orders += 1;
        group.packages += (order.items ?? []).reduce((sum: number, item: any) => sum + Number(item.quantity ?? 1), 0);
        group.shippingFee += Number(order.shippingFee ?? 0);
        group.codAmount += codAmountOf(order);
        group.delivered += order.status === 'DELIVERED' ? 1 : 0;
        groups.set(key, group);
      }
      const rows = [...groups.entries()]
        .map(([key, value]) => ({ group: key, ...value }))
        .sort((a, b) => (args.groupBy === 'day' ? a.group.localeCompare(b.group) : b.orders - a.orders));
      return {
        groupBy: args.groupBy,
        totalOrders: orders.length,
        truncated,
        totalShippingFee: rows.reduce((sum, row) => sum + row.shippingFee, 0),
        groups: rows.slice(0, 40),
        moreGroups: Math.max(0, rows.length - 40),
      };
    });
  },
};

const exportOrdersTool: AssistantTool = {
  label: 'Xuất file đơn',
  scopes: ['BUSINESS'],
  declaration: {
    name: 'export_my_orders',
    description:
      'Xuất danh sách đơn đã tạo (theo khoảng ngày/trạng thái) ra file CSV mở bằng Excel; giao diện hiện nút tải file. Không trả nội dung file cho AI.',
    parameters: {
      type: 'object',
      properties: {
        fromDate: { type: 'string', description: 'YYYY-MM-DD' },
        toDate: { type: 'string', description: 'YYYY-MM-DD' },
        status: { type: 'string', enum: Object.keys(STATUS_LABELS) },
      },
    },
  },
  async execute(context, args) {
    return guarded(async () => {
      const { orders, truncated } = await fetchOrders(context, args);
      const table: (string | number)[][] = [
        ['Mã đơn', 'Ngày tạo', 'Trạng thái', 'Người nhận', 'SĐT người nhận', 'Địa chỉ giao', 'Quận', 'Hàng', 'Số kiện', 'Thanh toán', 'Dịch vụ', 'Phí ship (đ)', 'Thu hộ (đ)', 'Ngày giao'],
        ...orders.map((order) => [
          order.orderCode ?? '',
          dayOf(order.createdAt),
          STATUS_LABELS[order.status] ?? order.status ?? '',
          order.contact?.receiverName ?? '',
          order.contact?.receiverPhone ?? '',
          order.contact?.receiverAddress ?? '',
          order.contact?.receiverDistrict ?? '',
          (order.items ?? []).map((item: any) => item.itemName).filter(Boolean).join('; '),
          (order.items ?? []).reduce((sum: number, item: any) => sum + Number(item.quantity ?? 1), 0),
          order.paymentMethod === 'PREPAID' ? 'Ví' : 'COD',
          order.serviceType === 'EXPRESS' ? 'Hoả tốc' : 'Tiêu chuẩn',
          Number(order.shippingFee ?? 0),
          codAmountOf(order),
          order.deliveredAt ? dayOf(order.deliveredAt) : '',
        ]),
      ];
      const range = [args.fromDate, args.toDate].filter(Boolean).join('_') || dayOf(new Date().toISOString());
      const file = await context.services!.files.createGenerated(
        context.userId,
        context.conversationId,
        `tong-hop-don-${range}.csv`,
        table,
      );
      context.generatedFiles?.push(file);
      return { fileName: file.fileName, rowCount: orders.length, truncated, note: 'Giao diện đã hiện nút tải file.' };
    });
  },
};

export const ORDER_WRITE_TOOLS: AssistantTool[] = [
  listSavedAddressesTool,
  draftOrderTool,
  draftOrdersTool,
  draftOrdersFromFileTool,
  summarizeOrdersTool,
  exportOrdersTool,
];
