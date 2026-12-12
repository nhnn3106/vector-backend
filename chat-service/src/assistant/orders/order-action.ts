import { geocodeAddress, mapWithConcurrency } from './geocode';
import {
  ApiCaller,
  BusinessProfile,
  getAvailableBalance,
  getBusinessProfile,
  getSavedAddresses,
  postCreateOrder,
  Quote,
  requestQuote,
  SavedAddress,
} from './order-api';
import {
  buildCreatePayload,
  buildDraftOrder,
  buildQuotePayload,
  buildResultTable,
  ColumnMapping,
  DraftOrder,
  OrderDefaults,
  flagDuplicateOrders,
  aliasCandidates,
  foldVietnamese,
  IMPORT_COLUMNS,
  MAX_ITEMS_PER_ORDER,
  orderPackageSummary,
  parseImportRows,
  PickupPoint,
  ResolvedLocation,
  SenderInfo,
  SourceRow,
} from './order-import';
import {
  applyOutcome,
  canSubmit,
  classifyCreateResponse,
  CREATE_STATUS_LABELS,
  hasUncertainOutcome,
  INITIAL_CREATE_STATE,
  isQuoteFresh,
  markSending,
  mustReplayAttempt,
  prepareAttempt,
  RowCreateState,
  WalletBudget,
} from './order-submit';

/**
 * Hành động "tạo đơn" của trợ lý AI: soạn nháp (CREATE_ORDER — một đơn nhiều
 * kiện soạn qua chat; CREATE_ORDERS_BATCH — nhiều đơn từ file hoặc danh sách),
 * cho người dùng sửa trên thẻ, rồi chỉ tạo thật khi họ bấm xác nhận.
 *
 * Số liệu (phí, số dư) luôn lấy từ API; AI không tự tính. Mỗi đơn đi qua
 * POST /api/v1/orders với Idempotency-Key riêng theo quy tắc ở order-submit.ts.
 */

export const MAX_BATCH_ORDERS = 200;
const GEOCODE_CONCURRENCY = 4;
const QUOTE_CONCURRENCY = 4;

export type OrderState = {
  order: DraftOrder;
  quote?: Quote;
  quoteError?: string;
  /** Đợt nhiều đơn: người dùng có thể bỏ chọn từng đơn trên thẻ. */
  included: boolean;
  create: RowCreateState;
};

export type PickupState = {
  /** Địa chỉ in trên đơn cho tài xế đọc. */
  address: string;
  /** Tên gợi nhớ trong sổ địa chỉ (dữ liệu riêng của doanh nghiệp). */
  label?: string;
  location: ResolvedLocation;
  /**
   * Điểm lấy đến từ đâu: tên gợi nhớ người dùng nêu, địa chỉ gõ tự do, hay địa
   * chỉ mặc định (sổ/hồ sơ) khi người dùng không nói gì. AI phải nói rõ khi
   * đang dùng mặc định để người dùng không bị lấy hàng nhầm chỗ.
   */
  origin?: 'SAVED_LABEL' | 'TYPED' | 'DEFAULT';
  /** Tên người dùng nêu mà sổ địa chỉ không có. */
  notInAddressBook?: string;
};

export type OrderActionDraft = {
  kind: 'SINGLE' | 'BATCH';
  customerId: string;
  enterpriseId?: string;
  sender: SenderInfo;
  pickup: PickupState;
  orders: OrderState[];
  /**
   * Nguồn dữ liệu: bảng Excel/CSV (server tự đọc) hoặc ảnh/PDF (AI đọc — luôn
   * phải đối chiếu với file gốc trước khi tạo).
   */
  source?: { kind?: 'TABLE' | 'DOCUMENT'; fileId: string; fileName: string; sheet?: string; mapping?: ColumnMapping };
  fileErrors: string[];
  notices: string[];
  /** File thiếu cột kiện mà chưa có quy cách chung — chỉ dùng để AI hỏi lại, không lưu vào thẻ. */
  missingPackageFields?: string[];
};

export type Blocker = { code: string; message: string; orderId?: string };

export class OrderDraftError extends Error {
  constructor(
    message: string,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

/** Agent phải hỏi lại người dùng thay vì tự chọn (tên gợi nhớ gần giống, nhiều cách hiểu...). */
export class OrderClarification extends Error {
  constructor(
    readonly question: string,
    readonly options: { label: string; address: string; contact?: string }[] = [],
  ) {
    super(question);
  }
}

const mapboxToken = () => process.env.MAPBOX_ACCESS_TOKEN || process.env.MAPBOX_TOKEN || '';

const exactAlias = (text: string, saved: SavedAddress[]) =>
  saved.find((address) => address.label && foldVietnamese(address.label) === foldVietnamese(text));

const optionOf = (address: SavedAddress) => ({
  label: address.label as string,
  address: address.address,
  contact: address.recipientName || undefined,
});

/**
 * Trước khi soạn: tên gợi nhớ người dùng nêu không khớp chính xác nhưng gần
 * giống tên trong sổ → hỏi lại. Không khớp gì thì để luồng thường xử lý (điểm
 * lấy: tìm theo chữ + ghim; người nhận: báo thiếu thông tin).
 */
function assertNoAmbiguousAlias(inputs: ChatOrderInput[], pickup: PickupInput | undefined, saved: SavedAddress[]) {
  // Agent đã chọn một tên gợi nhớ nhưng chữ người dùng nói khớp được nhiều tên: không cho tự chọn.
  const guessedAmong = (said: string | undefined, chosen: string | undefined) => {
    if (!said?.trim() || !chosen?.trim() || exactAlias(said, saved)) return [];
    const candidates = aliasCandidates(said, saved);
    return candidates.length >= 2 && candidates.some((c) => foldVietnamese(c.label as string) === foldVietnamese(chosen))
      ? candidates
      : [];
  };
  const pickupGuess = guessedAmong(pickup?.mentioned, pickup?.savedAddressLabel);
  if (pickupGuess.length) {
    throw new OrderClarification(
      `"${pickup?.mentioned}" khớp nhiều chỗ trong sổ địa chỉ. Lấy hàng ở đâu?`,
      pickupGuess.map(optionOf),
    );
  }
  for (const input of inputs) {
    // Tên người nhận trùng đúng tên liên hệ đã lưu của tên gợi nhớ được chọn thì không phải đoán.
    const chosen = input.receiverSavedAddressLabel ? exactAlias(input.receiverSavedAddressLabel, saved) : undefined;
    const sameContact = chosen && foldVietnamese(chosen.recipientName) === foldVietnamese(input.receiverName ?? '');
    const receiverGuess = sameContact ? [] : guessedAmong(input.receiverName, input.receiverSavedAddressLabel);
    if (receiverGuess.length) {
      throw new OrderClarification(
        `"${input.receiverName}" khớp nhiều người nhận trong sổ địa chỉ. Giao cho ai?`,
        receiverGuess.map(optionOf),
      );
    }
  }
  const pickupText = pickup?.savedAddressLabel?.trim();
  if (pickupText && !exactAlias(pickupText, saved)) {
    const candidates = aliasCandidates(pickupText, saved);
    if (candidates.length) {
      throw new OrderClarification(
        `Sổ địa chỉ không có đúng "${pickupText}". Điểm lấy hàng là chỗ nào trong các tên sau, hay một địa chỉ khác?`,
        candidates.map(optionOf),
      );
    }
  }
  for (const input of inputs) {
    const label = input.receiverSavedAddressLabel?.trim();
    if (label && !exactAlias(label, saved)) {
      const candidates = aliasCandidates(label, saved);
      if (candidates.length) {
        throw new OrderClarification(
          `Sổ địa chỉ không có đúng "${label}". Người nhận là ai trong các tên sau, hay một người nhận khác?`,
          candidates.map(optionOf),
        );
      }
      continue;
    }
    // Không nêu tên gợi nhớ, thiếu SĐT/địa chỉ, nhưng tên/địa chỉ gần giống một tên trong sổ: hỏi có phải chỗ đó không.
    const incomplete = !input.receiverPhone?.trim() || !input.receiverAddress?.trim();
    const hint = [input.receiverAddress, input.receiverName].map((text) => text?.trim()).find(Boolean);
    if (!label && incomplete && hint && !exactAlias(hint, saved)) {
      const candidates = aliasCandidates(hint, saved);
      if (candidates.length) {
        throw new OrderClarification(
          `Có phải giao cho một chỗ trong sổ địa chỉ không? Nếu không, cho tôi xin SĐT và địa chỉ giao của "${hint}".`,
          candidates.map(optionOf),
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Soạn nháp
// ---------------------------------------------------------------------------

export type PickupInput = {
  savedAddressLabel?: string;
  address?: string;
  /** Nguyên văn người dùng nói — để kiểm agent có tự chọn một trong nhiều tên gợi nhớ gần giống hay không. */
  mentioned?: string;
};

/** Cụm chỉ địa chỉ mặc định ("địa chỉ mặc định", "kho mặc định của mình"...) — không chứa số nhà/tên riêng. */
export const isDefaultPickupPhrase = (value: string) => {
  const folded = foldVietnamese(value);
  return folded.includes('mac dinh') && !/\d/.test(folded) && folded.length <= 40;
};

/**
 * Điểm lấy từ tham số tool. `mentioned` là nguyên văn điểm lấy người dùng nói:
 * có nhắc thì không bao giờ dùng địa chỉ mặc định — thử khớp sổ địa chỉ trước,
 * không khớp thì tìm theo chữ đó (người dùng sẽ phải ghim lại).
 */
export function pickupInputOf(args: { pickupSavedAddressLabel?: string; pickupAddress?: string; pickupMentioned?: string }): PickupInput | undefined {
  // "lấy ở địa chỉ mặc định" = chính địa chỉ lấy mặc định, không phải một tên gợi nhớ cần tìm trong sổ.
  const meaningful = (value?: string) => (value?.trim() && !isDefaultPickupPhrase(value) ? value.trim() : undefined);
  const label = meaningful(args.pickupSavedAddressLabel);
  const address = meaningful(args.pickupAddress);
  const mentioned = meaningful(args.pickupMentioned);
  if (!label && !address && !mentioned) return undefined;
  return { savedAddressLabel: label || mentioned, address: address || mentioned, mentioned };
}

export type ChatOrderInput = {
  receiverName?: string;
  receiverPhone?: string;
  receiverAddress?: string;
  receiverSavedAddressLabel?: string;
  items?: {
    itemName?: string;
    quantity?: number;
    weight?: number;
    length?: number;
    width?: number;
    height?: number;
    declaredValue?: number;
    isFragile?: boolean;
    goodsPaid?: boolean;
  }[];
  paymentMethod?: string;
  serviceType?: string;
  note?: string;
  reference?: string;
};

const asText = (value: unknown) => (value === null || value === undefined ? '' : String(value).trim());

/** Đơn soạn qua chat → các dòng theo cột của file mẫu, để đi qua đúng bộ kiểm tra của file. */
export function chatOrderToRows(input: ChatOrderInput, firstLine = 1): SourceRow[] {
  const items = input.items?.length ? input.items : [{}];
  return items.map((item, index) => ({
    line: firstLine + index,
    values: {
      reference: asText(input.reference),
      ...(index === 0
        ? {
            receiverName: asText(input.receiverName),
            receiverPhone: asText(input.receiverPhone),
            receiverAddress: asText(input.receiverAddress),
            savedAddressLabel: asText(input.receiverSavedAddressLabel),
            paymentMethod: asText(input.paymentMethod),
            serviceType: asText(input.serviceType),
            note: asText(input.note),
          }
        : {}),
      itemName: asText(item.itemName),
      quantity: asText(item.quantity ?? 1),
      weight: asText(item.weight),
      length: asText(item.length),
      width: asText(item.width),
      height: asText(item.height),
      declaredValue: asText(item.declaredValue ?? ''),
      fragile: item.isFragile ? 'Có' : 'Không',
      goodsPaid: item.goodsPaid ? 'Có' : 'Không',
    },
  }));
}

async function loadContext(caller: ApiCaller) {
  const [profile, saved] = await Promise.all([getBusinessProfile(caller), getSavedAddresses(caller)]);
  if (profile.verifyStatus && profile.verifyStatus !== 'APPROVED') {
    throw new OrderDraftError('Hồ sơ doanh nghiệp chưa được duyệt nên chưa tạo đơn được.');
  }
  if (!profile.companyName || !profile.phone) {
    throw new OrderDraftError('Hồ sơ doanh nghiệp thiếu tên hoặc số điện thoại người gửi — cập nhật ở trang Tài khoản trước.');
  }
  return { profile, saved };
}

export async function resolvePickup(
  profile: BusinessProfile,
  saved: SavedAddress[],
  input?: PickupInput,
): Promise<PickupState> {
  const label = input?.savedAddressLabel?.trim();
  if (label) {
    const wanted = foldVietnamese(label);
    const found = saved.find((address) => address.label && foldVietnamese(address.label) === wanted);
    if (!found && input?.address?.trim()) {
      // Người dùng có nói điểm lấy nhưng không khớp sổ: tìm theo đúng chữ họ nói (sẽ phải ghim), không rơi về mặc định.
      const address = input.address.trim();
      const location = await geocodeAddress(address, { token: mapboxToken() });
      return {
        address,
        origin: 'TYPED',
        notInAddressBook: label,
        location:
          location.status === 'OK'
            ? { ...location, status: 'NEEDS_CONFIRM', message: `"${label}" không có trong sổ địa chỉ — xác nhận vị trí lấy hàng trên bản đồ.` }
            : { ...location, message: `"${label}" không có trong sổ địa chỉ — chọn vị trí lấy hàng trên bản đồ.` },
      };
    }
    if (!found) {
      return {
        address: '',
        location: { status: 'FAILED', source: 'SAVED_ADDRESS', message: `Không có "${label}" trong sổ địa chỉ — chọn vị trí lấy hàng trên bản đồ.` },
        origin: 'SAVED_LABEL',
      };
    }
    return {
      address: found.address,
      label: found.label ?? undefined,
      location: { status: 'OK', source: 'SAVED_ADDRESS', lat: found.latitude, lng: found.longitude, matchedAddress: found.address },
      origin: 'SAVED_LABEL',
    };
  }
  const address = input?.address?.trim();
  if (address) {
    const location = await geocodeAddress(address, { token: mapboxToken() });
    return { address, location, origin: 'TYPED' };
  }
  const fallback = saved.find((item) => item.isDefault);
  if (fallback) {
    return {
      address: fallback.address,
      label: fallback.label ?? undefined,
      location: { status: 'OK', source: 'SAVED_ADDRESS', lat: fallback.latitude, lng: fallback.longitude, matchedAddress: fallback.address },
      origin: 'DEFAULT',
    };
  }
  if (profile.address) {
    return {
      address: profile.address.address,
      location: { status: 'OK', source: 'SAVED_ADDRESS', lat: profile.address.lat, lng: profile.address.lng, matchedAddress: profile.address.address },
      origin: 'DEFAULT',
    };
  }
  return {
    address: '',
    location: {
      status: 'FAILED',
      source: 'SAVED_ADDRESS',
      message: 'Chưa có địa chỉ lấy hàng mặc định — cho biết điểm lấy hoặc đặt địa chỉ mặc định trong sổ địa chỉ.',
    },
    origin: 'DEFAULT',
  };
}

const pickupPoint = (pickup: PickupState): PickupPoint | null =>
  pickup.location.status === 'OK' && Number.isFinite(pickup.location.lat) && Number.isFinite(pickup.location.lng)
    ? { lat: pickup.location.lat as number, lng: pickup.location.lng as number, address: pickup.address, label: pickup.label }
    : null;

const isOrderValid = (state: OrderState) => state.order.errors.length === 0;
const isLocated = (state: OrderState) => state.order.location?.status === 'OK';

/** Tìm toạ độ cho các đơn chưa có vị trí (không có trong sổ / file). */
async function geocodeOrders(states: OrderState[], pickup: PickupState) {
  const proximity: [number, number] | undefined =
    Number.isFinite(pickup.location.lng) && Number.isFinite(pickup.location.lat)
      ? [pickup.location.lng as number, pickup.location.lat as number]
      : undefined;
  const pending = states.filter((state) => isOrderValid(state) && !state.order.location);
  await mapWithConcurrency(pending, GEOCODE_CONCURRENCY, async (state) => {
    state.order.location = await geocodeAddress(state.order.receiverAddress, { token: mapboxToken(), proximity }).catch(
      () => ({ status: 'FAILED' as const, source: 'GEOCODE' as const, message: 'Không tra được vị trí — chọn trên bản đồ.' }),
    );
  });
}

/** Báo giá cho các đơn đủ điều kiện mà chưa có giá còn hạn. */
async function quoteOrders(caller: ApiCaller, draft: OrderActionDraft, force = false) {
  const pickup = pickupPoint(draft.pickup);
  const targets = draft.orders.filter(
    (state) =>
      state.included &&
      isOrderValid(state) &&
      isLocated(state) &&
      canEdit(state) &&
      (force || !state.quote || !isQuoteFresh(state.quote.quoteExpiresAt, Date.now())),
  );
  if (!pickup) {
    targets.forEach((state) => {
      state.quote = undefined;
      state.quoteError = undefined;
    });
    return;
  }
  await mapWithConcurrency(targets, QUOTE_CONCURRENCY, async (state) => {
    const result = await requestQuote(
      caller,
      buildQuotePayload(state.order, state.order.location as { lat: number; lng: number }, pickup, draft.enterpriseId),
    );
    if (result.ok) {
      state.quote = result.quote;
      state.quoteError = undefined;
    } else {
      state.quote = undefined;
      state.quoteError = result.message;
    }
  });
}

function newState(order: DraftOrder): OrderState {
  return { order, included: true, create: { ...INITIAL_CREATE_STATE } };
}

export async function draftChatOrders(
  caller: ApiCaller,
  inputs: ChatOrderInput[],
  pickupInput: PickupInput | undefined,
  kind: 'SINGLE' | 'BATCH',
): Promise<OrderActionDraft> {
  if (!inputs.length) throw new OrderDraftError('Chưa có đơn nào để soạn.');
  if (inputs.length > MAX_BATCH_ORDERS) throw new OrderDraftError(`Tối đa ${MAX_BATCH_ORDERS} đơn mỗi lần.`);
  const { profile, saved } = await loadContext(caller);
  assertNoAmbiguousAlias(inputs, pickupInput, saved);
  let line = 1;
  const orders = inputs.map((input) => {
    const rows = chatOrderToRows(input, line);
    line += rows.length;
    if (rows.length > MAX_ITEMS_PER_ORDER) {
      throw new OrderDraftError(`Một đơn tối đa ${MAX_ITEMS_PER_ORDER} loại kiện.`);
    }
    return buildDraftOrder(rows, saved);
  });
  flagDuplicateOrders(orders);

  // Đơn lẻ soạn qua chat mà còn thiếu/sai thông tin: trả lỗi để AI hỏi lại, không tạo thẻ.
  if (kind === 'SINGLE' && orders[0].errors.length) {
    throw new OrderDraftError('Đơn còn thiếu hoặc sai thông tin.', orders[0].errors);
  }

  const draft: OrderActionDraft = {
    kind,
    customerId: profile.customerId,
    enterpriseId: profile.enterpriseId,
    sender: { name: profile.companyName, phone: profile.phone },
    pickup: await resolvePickup(profile, saved, pickupInput),
    orders: orders.map(newState),
    fileErrors: [],
    notices: [],
  };
  await geocodeOrders(draft.orders, draft.pickup);
  await quoteOrders(caller, draft);
  return draft;
}

export async function draftFileOrders(
  caller: ApiCaller,
  source: { fileId: string; fileName: string; sheet: string; rows: string[][]; mapping?: ColumnMapping; notices: string[] },
  pickupInput: PickupInput | undefined,
  defaults?: OrderDefaults,
): Promise<OrderActionDraft> {
  const { profile, saved } = await loadContext(caller);
  const parsed = parseImportRows(source.rows, { savedAddresses: saved, columnMapping: source.mapping, defaults });
  const draft: OrderActionDraft = {
    kind: 'BATCH',
    customerId: profile.customerId,
    enterpriseId: profile.enterpriseId,
    sender: { name: profile.companyName, phone: profile.phone },
    pickup: await resolvePickup(profile, saved, pickupInput),
    orders: parsed.orders.map(newState),
    source: { kind: 'TABLE', fileId: source.fileId, fileName: source.fileName, sheet: source.sheet, mapping: source.mapping },
    fileErrors: parsed.fileErrors,
    notices: [...source.notices, ...parsed.notices],
    missingPackageFields: parsed.missingPackageFields,
  };
  if (draft.fileErrors.length) return draft;
  await geocodeOrders(draft.orders, draft.pickup);
  await quoteOrders(caller, draft);
  return draft;
}

// ---------------------------------------------------------------------------
// Sửa nháp trên thẻ
// ---------------------------------------------------------------------------

/** Đơn đã gửi đi (hoặc chưa rõ kết quả) thì không cho sửa — sửa sẽ làm hỏng việc gửi lại đúng body cũ. */
function canEdit(state: OrderState): boolean {
  return !state.create.attempt || (!hasUncertainOutcome(state.create) && state.create.status !== 'CREATED' && state.create.status !== 'NEEDS_REVIEW');
}

export type OrderPatch =
  | { op: 'set_pickup_location'; lng: number; lat: number; address?: string }
  | { op: 'set_order_location'; orderId: string; lng: number; lat: number; address?: string }
  | { op: 'set_included'; orderId: string; included: boolean }
  | { op: 'merge_same_recipient' }
  | { op: 'requote' };

const validCoordinate = (lat: unknown, lng: unknown) =>
  typeof lat === 'number' && typeof lng === 'number' && lat >= 8 && lat <= 24 && lng >= 102 && lng <= 110;

export async function reviseOrderDraft(caller: ApiCaller, draft: OrderActionDraft, patch: OrderPatch): Promise<OrderActionDraft> {
  const findOrder = (orderId: string) => {
    const state = draft.orders.find((item) => item.order.id === orderId);
    if (!state) throw new OrderDraftError('Không tìm thấy đơn trong thẻ.');
    if (!canEdit(state)) throw new OrderDraftError('Đơn này đã được gửi đi, không sửa được nữa.');
    return state;
  };

  switch (patch?.op) {
    case 'set_pickup_location': {
      if (!validCoordinate(patch.lat, patch.lng)) throw new OrderDraftError('Vị trí lấy hàng không hợp lệ.');
      if (draft.orders.some((state) => !canEdit(state))) {
        throw new OrderDraftError('Đã có đơn được gửi đi nên không đổi điểm lấy được nữa.');
      }
      draft.pickup = {
        address: patch.address?.trim() || draft.pickup.address,
        label: draft.pickup.label,
        location: { status: 'OK', source: 'MANUAL', lat: patch.lat, lng: patch.lng, matchedAddress: patch.address },
      };
      if (!draft.pickup.address) throw new OrderDraftError('Thiếu địa chỉ lấy hàng.');
      draft.orders.forEach((state) => (state.quote = undefined));
      await quoteOrders(caller, draft, true);
      return draft;
    }
    case 'set_order_location': {
      if (!validCoordinate(patch.lat, patch.lng)) throw new OrderDraftError('Vị trí giao không hợp lệ.');
      const state = findOrder(patch.orderId);
      state.order.location = { status: 'OK', source: 'MANUAL', lat: patch.lat, lng: patch.lng, matchedAddress: patch.address };
      state.quote = undefined;
      await quoteOrders(caller, draft);
      return draft;
    }
    case 'set_included': {
      const state = findOrder(patch.orderId);
      state.included = !!patch.included;
      await quoteOrders(caller, draft);
      return draft;
    }
    case 'merge_same_recipient': {
      const groups = mergeSuggestions(draft);
      if (!groups.length) throw new OrderDraftError('Không có đơn nào cùng người nhận để gộp.');
      for (const group of groups) mergeOrders(draft, group.orderIds);
      await quoteOrders(caller, draft, true);
      return draft;
    }
    case 'requote':
      await quoteOrders(caller, draft, true);
      return draft;
    default:
      throw new OrderDraftError('Thao tác sửa không hợp lệ.');
  }
}

// ---------------------------------------------------------------------------
// "Tổng hợp đơn" — gộp các đơn cùng người nhận thành một đơn nhiều kiện
// ---------------------------------------------------------------------------

/** Cùng SĐT + địa chỉ + cách thanh toán + dịch vụ (và chưa gửi đi) thì gộp được thành một đơn nhiều kiện. */
export function mergeSuggestions(draft: OrderActionDraft): { orderIds: string[]; receiverName: string; itemCount: number }[] {
  const groups = new Map<string, OrderState[]>();
  for (const state of draft.orders) {
    if (!state.included || !isOrderValid(state) || !canEdit(state) || state.create.attempt) continue;
    const order = state.order;
    const key = JSON.stringify([
      order.receiverPhone,
      foldVietnamese(order.receiverAddress),
      order.paymentMethod,
      order.serviceType,
      order.location?.status === 'OK' ? [order.location.lat?.toFixed(5), order.location.lng?.toFixed(5)] : null,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), state]);
  }
  return [...groups.values()]
    .filter((states) => states.length > 1)
    .map((states) => ({
      orderIds: states.map((state) => state.order.id),
      receiverName: states[0].order.receiverName,
      itemCount: states.reduce((sum, state) => sum + state.order.items.length, 0),
    }))
    .filter((group) => group.itemCount <= MAX_ITEMS_PER_ORDER);
}

function mergeOrders(draft: OrderActionDraft, orderIds: string[]) {
  const [first, ...rest] = orderIds.map((id) => draft.orders.find((state) => state.order.id === id)).filter(Boolean) as OrderState[];
  if (!first || !rest.length) return;
  const notes = new Set([first.order.note, ...rest.map((state) => state.order.note)].map((note) => note.trim()).filter(Boolean));
  first.order = {
    ...first.order,
    lines: [...first.order.lines, ...rest.flatMap((state) => state.order.lines)].sort((a, b) => a - b),
    items: [...first.order.items, ...rest.flatMap((state) => state.order.items)],
    sourceRows: [...first.order.sourceRows, ...rest.flatMap((state) => state.order.sourceRows)],
    note: [...notes].join('; ').slice(0, 500),
    warnings: [
      ...first.order.warnings.filter((warning) => !warning.startsWith('Giống hệt')),
      `Đã gộp ${rest.length + 1} đơn cùng người nhận thành một đơn nhiều kiện.`,
    ],
  };
  first.quote = undefined;
  const removed = new Set(rest.map((state) => state.order.id));
  draft.orders = draft.orders.filter((state) => !removed.has(state.order.id));
}

// ---------------------------------------------------------------------------
// Xem trước + điều kiện bấm xác nhận
// ---------------------------------------------------------------------------

const money = (value: number) => `${Math.round(value).toLocaleString('vi-VN')} ₫`;

function pendingStates(draft: OrderActionDraft) {
  return draft.orders.filter((state) => state.included && state.create.status !== 'CREATED' && state.create.status !== 'NEEDS_REVIEW');
}

export function orderBlockers(draft: OrderActionDraft, walletAvailable: number | null | undefined): Blocker[] {
  const blockers: Blocker[] = [];
  if (draft.fileErrors.length) {
    blockers.push({ code: 'FILE_INVALID', message: draft.fileErrors.join(' ') });
    return blockers;
  }
  if (draft.pickup.location.status !== 'OK') {
    blockers.push({
      code: 'PICKUP_NEEDS_PIN',
      message: draft.pickup.location.message || 'Cần xác nhận vị trí lấy hàng trên bản đồ.',
    });
  }
  const pending = pendingStates(draft);
  for (const state of pending) {
    const who = draft.kind === 'BATCH' ? `Đơn dòng ${state.order.lines[0]}: ` : '';
    if (!isOrderValid(state)) {
      blockers.push({
        code: 'ORDER_INVALID',
        orderId: state.order.id,
        message:
          draft.kind === 'BATCH'
            ? `${who}${state.order.errors[0]} (bỏ chọn đơn này, hoặc sửa file rồi gửi lại)`
            : state.order.errors[0],
      });
    } else if (!isLocated(state)) {
      blockers.push({
        code: 'DROPOFF_NEEDS_PIN',
        orderId: state.order.id,
        message: `${who}${state.order.location?.message || 'Cần xác nhận vị trí giao trên bản đồ.'}`,
      });
    } else if (!state.quote && draft.pickup.location.status === 'OK' && !hasUncertainOutcome(state.create)) {
      blockers.push({
        code: 'NO_QUOTE',
        orderId: state.order.id,
        message: `${who}${state.quoteError || 'Chưa có báo giá.'}`,
      });
    }
  }
  if (!pending.length) blockers.push({ code: 'NOTHING_TO_CREATE', message: 'Không còn đơn nào cần tạo.' });

  // Đơn trả qua ví: chặn cả đợt khi tổng phí vượt số dư khả dụng, tránh sinh loạt đơn kẹt PAYMENT_PENDING.
  const prepaidFee = pending
    .filter((state) => state.order.paymentMethod === 'PREPAID' && !mustReplayAttempt(state.create))
    .reduce((sum, state) => sum + (state.quote?.shippingFee ?? 0), 0);
  if (prepaidFee > 0 && typeof walletAvailable === 'number' && prepaidFee > walletAvailable) {
    blockers.push({
      code: 'INSUFFICIENT_FUNDS',
      message: `Phí ship trả qua ví là ${money(prepaidFee)} nhưng số dư khả dụng chỉ ${money(walletAvailable)} — cần nạp thêm ${money(prepaidFee - walletAvailable)} hoặc chuyển sang COD.`,
    });
  }
  return blockers;
}

export function orderPreview(draft: OrderActionDraft, walletAvailable: number | null | undefined) {
  const orders = draft.orders.map((state) => {
    const summary = orderPackageSummary(state.order);
    return {
      id: state.order.id,
      lines: state.order.lines,
      reference: state.order.reference,
      receiverName: state.order.receiverName,
      receiverPhone: state.order.receiverPhone,
      receiverAddress: state.order.receiverAddress,
      receiverLabel: state.order.receiverLabel || undefined,
      location: state.order.location,
      paymentMethod: state.order.paymentMethod,
      serviceType: state.order.serviceType,
      note: state.order.note,
      items: state.order.items,
      packageCount: summary.packageCount,
      totalWeightKg: Math.round(summary.totalWeightKg * 100) / 100,
      declaredTotal: summary.declaredTotal,
      // Tiền hàng tài xế thu (không gồm phí ship), ở cả đơn COD lẫn trả ship qua ví.
      codAmount: summary.codTotal,
      quote: state.quote,
      quoteError: state.quoteError,
      errors: state.order.errors,
      warnings: state.order.warnings,
      included: state.included,
      editable: canEdit(state),
      create: {
        status: state.create.status,
        statusLabel: CREATE_STATUS_LABELS[state.create.status],
        orderId: state.create.orderId,
        orderCode: state.create.orderCode,
        chargedFee: state.create.chargedFee,
        message: state.create.message,
      },
    };
  });
  const pending = pendingStates(draft);
  const fee = (states: OrderState[]) => states.reduce((sum, state) => sum + (state.quote?.shippingFee ?? 0), 0);
  const prepaidFee = fee(pending.filter((state) => state.order.paymentMethod === 'PREPAID'));
  return {
    kind: draft.kind,
    pickup: {
      address: draft.pickup.address,
      label: draft.pickup.label,
      location: draft.pickup.location,
      origin: draft.pickup.origin,
    },
    sender: draft.sender,
    source: draft.source
      ? {
          kind: draft.source.kind ?? 'TABLE',
          fileId: draft.source.fileId,
          fileName: draft.source.fileName,
          sheet: draft.source.sheet,
          // Phép ghép cột AI đề xuất cho file khác mẫu — hiện để người dùng soát lại.
          mapping: draft.source.mapping
            ? IMPORT_COLUMNS.filter((column) => draft.source?.mapping?.[column.field]).map((column) => ({
                field: column.header.replace(' *', ''),
                column: draft.source?.mapping?.[column.field] as string,
              }))
            : undefined,
        }
      : undefined,
    fileErrors: draft.fileErrors,
    notices: draft.notices,
    orders,
    totals: {
      orders: draft.orders.length,
      included: draft.orders.filter((state) => state.included).length,
      valid: draft.orders.filter((state) => state.included && isOrderValid(state)).length,
      needPin: draft.orders.filter((state) => state.included && isOrderValid(state) && !isLocated(state)).length,
      invalid: draft.orders.filter((state) => state.included && !isOrderValid(state)).length,
      created: draft.orders.filter((state) => state.create.status === 'CREATED').length,
      pendingFee: fee(pending),
      prepaidFee,
      walletAvailable: walletAvailable ?? null,
    },
    mergeSuggestions: mergeSuggestions(draft),
    blockers: orderBlockers(draft, walletAvailable),
  };
}

/** Tóm tắt gửi lại cho AI — không kèm SĐT/địa chỉ, chỉ con số và vấn đề cần người dùng xử lý. */
export function orderSummaryForModel(draft: OrderActionDraft, walletAvailable: number | null | undefined) {
  const preview = orderPreview(draft, walletAvailable);
  return {
    kind: draft.kind,
    source: preview.source,
    pickupReady: draft.pickup.location.status === 'OK',
    pickup: {
      label: draft.pickup.label,
      address: draft.pickup.address,
      usedDefault: draft.pickup.origin === 'DEFAULT',
      notInAddressBook: draft.pickup.notInAddressBook,
      problem: draft.pickup.location.status === 'OK' ? undefined : draft.pickup.location.message,
    },
    totals: preview.totals,
    mergeableGroups: preview.mergeSuggestions.length,
    problems: preview.blockers.slice(0, 8).map((blocker) => blocker.message),
    fileErrors: draft.fileErrors,
    notices: draft.notices.slice(0, 5),
    orders:
      draft.orders.length <= 3
        ? preview.orders.map((order) => ({
            items: order.items.map((item) => `${item.quantity} × ${item.itemName}`),
            paymentMethod: order.paymentMethod,
            serviceType: order.serviceType,
            shippingFee: order.quote?.shippingFee,
            locationStatus: order.location?.status,
            warnings: order.warnings,
          }))
        : undefined,
  };
}

// ---------------------------------------------------------------------------
// Thực thi sau khi người dùng bấm xác nhận
// ---------------------------------------------------------------------------

export type ExecutionOutcome = {
  status: 'DONE' | 'PARTIAL' | 'PENDING' | 'FAILED';
  error?: string;
  priceChanged?: boolean;
};

/**
 * Tạo lần lượt từng đơn còn lại. `onProgress` lưu nháp sau mỗi bước để thẻ
 * cập nhật tiến độ và để nếu chat-service khởi động lại giữa chừng thì lần
 * xác nhận sau vẫn gửi lại đúng key cũ (không tạo trùng).
 */
export async function executeOrderDraft(
  caller: ApiCaller,
  draft: OrderActionDraft,
  onProgress: () => Promise<void>,
): Promise<ExecutionOutcome> {
  // Báo giá hết hạn (NO_QUOTE) được lấy lại ngay trong vòng lặp bên dưới.
  const available = await getAvailableBalance(caller);
  const blockers = orderBlockers(draft, available).filter((blocker) => blocker.code !== 'NO_QUOTE');
  if (blockers.length) return { status: 'PENDING', error: blockers[0].message };

  const pickup = pickupPoint(draft.pickup) as PickupPoint;
  const budget = new WalletBudget(available ?? 0);
  let priceChanged = false;
  let fatal: string | undefined;

  for (const state of draft.orders) {
    if (!state.included || !canSubmit(state.create) || !isOrderValid(state) || !isLocated(state)) continue;
    const replay = mustReplayAttempt(state.create);

    if (!replay) {
      // Báo giá hết hạn: lấy giá mới; giá đổi thì không tự tạo theo giá mới mà để người dùng xem lại.
      if (!state.quote || !isQuoteFresh(state.quote.quoteExpiresAt, Date.now())) {
        const previousFee = state.quote?.shippingFee;
        const result = await requestQuote(
          caller,
          buildQuotePayload(state.order, state.order.location as { lat: number; lng: number }, pickup, draft.enterpriseId),
        );
        if (!result.ok) {
          state.create = { ...state.create, status: 'FAILED', message: result.message };
          await onProgress();
          continue;
        }
        state.quote = result.quote;
        // Người dùng chỉ đồng ý mức giá đã thấy trên thẻ: chưa thấy giá hoặc giá đổi thì dừng để họ xem lại.
        if (previousFee === undefined || Math.round(previousFee) !== Math.round(result.quote.shippingFee)) {
          state.create = {
            ...state.create,
            status: 'PRICE_CHANGED',
            message:
              previousFee === undefined
                ? `Đã có báo giá ${money(result.quote.shippingFee)} — xem lại rồi xác nhận để tạo.`
                : `Phí ship đổi từ ${money(previousFee)} thành ${money(result.quote.shippingFee)} — xác nhận lại để tạo theo giá mới.`,
          };
          priceChanged = true;
          await onProgress();
          continue;
        }
      }
      if (state.order.paymentMethod === 'PREPAID' && !budget.canAfford(state.quote.shippingFee)) {
        state.create = {
          ...state.create,
          status: 'SKIPPED',
          message: 'Ví không đủ số dư khả dụng cho phí ship của đơn này — nạp thêm rồi xác nhận lại.',
        };
        await onProgress();
        continue;
      }
    }

    const { attempt } = prepareAttempt(state.create, () =>
      JSON.stringify(
        buildCreatePayload({
          order: state.order,
          location: state.order.location as { lat: number; lng: number },
          pickup,
          sender: draft.sender,
          customerId: draft.customerId,
          enterpriseId: draft.enterpriseId,
          quoteId: (state.quote as Quote).quoteId,
        }),
      ),
    );
    state.create = markSending(state.create, attempt);
    await onProgress();

    const response = await postCreateOrder(caller, attempt.key, attempt.body);
    const outcome = classifyCreateResponse(response.status, response.body);
    state.create = applyOutcome(state.create, outcome);
    if (outcome.kind === 'CREATED' && state.order.paymentMethod === 'PREPAID' && !replay) {
      budget.spend(outcome.shippingFee ?? state.quote?.shippingFee ?? 0);
    }
    if (outcome.kind === 'QUOTE_STALE') state.quote = undefined;
    await onProgress();
    if (outcome.kind === 'REJECTED' && outcome.fatal) {
      fatal = outcome.message;
      break;
    }
  }

  const included = draft.orders.filter((state) => state.included);
  const created = included.filter((state) => state.create.status === 'CREATED');
  if (created.length === included.length && included.length) return { status: 'DONE' };
  const firstProblem =
    fatal ?? included.find((state) => state.create.status !== 'CREATED' && state.create.message)?.create.message;
  if (created.length) return { status: 'PARTIAL', error: firstProblem, priceChanged };
  return { status: 'PENDING', error: firstProblem, priceChanged };
}

/** Bảng kết quả đợt tạo đơn (giữ cột gốc + mã đơn) để tải về; tải lên lại thì dòng đã có mã đơn tự bỏ qua. */
export function orderResultTable(draft: OrderActionDraft) {
  const byId = new Map(draft.orders.map((state) => [state.order.id, state]));
  return buildResultTable(
    draft.orders.map((state) => state.order),
    (orderId) => {
      const state = byId.get(orderId) as OrderState;
      return {
        status: state.included ? CREATE_STATUS_LABELS[state.create.status] : 'Bỏ qua',
        orderCode: state.create.status === 'CREATED' ? state.create.orderCode ?? '' : '',
        fee: state.create.chargedFee ?? state.quote?.shippingFee ?? null,
        detail: state.create.message ?? state.order.errors.join(' ') ?? '',
      };
    },
  );
}
