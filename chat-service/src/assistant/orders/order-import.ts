/**
 * Đơn nháp của trợ lý AI — phần thuần, không gọi mạng. Chuyển từ chức năng
 * "Tạo đơn hàng loạt" cũ của web (vector-admin-web, commit 926245b^,
 * src/lib/bulk-order-import.ts) sang chat-service để agent dùng chung cho cả
 * đơn soạn qua chat lẫn đơn đọc từ file.
 *
 * Gồm: định nghĩa cột của file mẫu, đọc từng dòng (nhận cả phép ghép cột do
 * AI đề xuất cho file khác mẫu), chuẩn hoá + kiểm tra dữ liệu, gom các dòng
 * cùng "Mã tham chiếu" thành một đơn nhiều kiện, và dựng payload báo giá / tạo
 * đơn cùng hình dạng với luồng tạo đơn lẻ ở /dashboard. Từng đơn vẫn đi qua
 * POST /api/v1/orders như đơn lẻ — không có lối tắt nào bỏ qua kiểm tra, báo
 * giá, giữ tiền ví hay idempotency của order-service.
 */

export const MAX_IMPORT_ROWS = 200;
export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ITEMS_PER_ORDER = 20;
export const MAX_QUANTITY_PER_ITEM = 100;
export const MAX_NOTE_LENGTH = 500;
export const MAX_ADDRESS_LENGTH = 255;

/** Tên sheet dữ liệu trong file mẫu .xlsx (sheet thứ hai là hướng dẫn). */
export const IMPORT_SHEET_NAME = 'Đơn hàng';
export const GUIDE_SHEET_NAME = 'Hướng dẫn';

export type ImportField =
  | 'reference'
  | 'receiverName'
  | 'receiverPhone'
  | 'receiverAddress'
  | 'savedAddressLabel'
  | 'latitude'
  | 'longitude'
  | 'itemName'
  | 'quantity'
  | 'weight'
  | 'length'
  | 'width'
  | 'height'
  | 'dimensions'
  | 'declaredValue'
  | 'fragile'
  | 'goodsPaid'
  | 'paymentMethod'
  | 'serviceType'
  | 'note';

/** Cột do màn tạo đơn hàng loạt ghi thêm vào file kết quả — đọc lại thì bỏ qua (riêng mã đơn dùng để chống tạo trùng). */
export type ResultField = 'resultStatus' | 'resultOrderCode' | 'resultFee' | 'resultDetail';

export interface ImportColumn<F extends string = ImportField> {
  field: F;
  /** Tiêu đề cột trong file mẫu. */
  header: string;
  /** Cột phải có mặt trong file (giá trị bắt buộc hay không kiểm riêng ở từng dòng). */
  required: boolean;
  /** Tên cột khác vẫn nhận ra (so sánh sau khi bỏ dấu, chữ thường, bỏ phần trong ngoặc). */
  aliases: string[];
  example: string | number;
  hint: string;
  /** Cột kiểu Text trong Excel — giữ số 0 đầu của số điện thoại. */
  text?: boolean;
  width?: number;
}

export const IMPORT_COLUMNS: ImportColumn[] = [
  {
    field: 'reference',
    header: 'Mã tham chiếu',
    required: false,
    aliases: ['ma tham chieu', 'ma don cua ban', 'ma don noi bo', 'reference', 'ref'],
    example: 'VÍ DỤ - xoá dòng này',
    hint: 'Tuỳ chọn. Các dòng cùng mã được gộp thành MỘT đơn nhiều loại kiện (mỗi dòng là một loại hàng). Để trống: mỗi dòng là một đơn riêng.',
    text: true,
    width: 18,
  },
  {
    field: 'receiverName',
    header: 'Tên người nhận *',
    required: true,
    aliases: ['ten nguoi nhan', 'nguoi nhan', 'ho ten nguoi nhan', 'ten khach hang', 'receiver name'],
    example: 'Nguyễn Văn An',
    hint: 'Bắt buộc, 2–100 ký tự. Có thể để trống nếu đã điền "Tên gợi nhớ trong sổ địa chỉ" (lấy theo sổ).',
    width: 22,
  },
  {
    field: 'receiverPhone',
    header: 'SĐT người nhận *',
    required: true,
    aliases: ['sdt nguoi nhan', 'so dien thoai nguoi nhan', 'so dien thoai', 'dien thoai', 'sdt', 'receiver phone', 'phone'],
    example: '0912345678',
    hint: 'Bắt buộc. Số di động 10 số (03/05/07/08/09…) hoặc số bàn 11 số (02…); nhận cả dạng +84.',
    text: true,
    width: 16,
  },
  {
    field: 'receiverAddress',
    header: 'Địa chỉ giao hàng *',
    required: true,
    aliases: ['dia chi giao hang', 'dia chi giao', 'dia chi nguoi nhan', 'dia chi', 'receiver address', 'address'],
    example: '45 Lê Lợi, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh',
    hint: 'Bắt buộc (trừ khi dùng sổ địa chỉ). Ghi đủ số nhà, đường, phường, quận/thành phố — hệ thống tự tìm vị trí trên bản đồ, vị trí gần đúng sẽ cần bạn xác nhận.',
    width: 48,
  },
  {
    field: 'savedAddressLabel',
    header: 'Tên gợi nhớ trong sổ địa chỉ',
    required: false,
    aliases: ['ten goi nho trong so dia chi', 'ten goi nho', 'so dia chi'],
    example: '',
    hint: 'Tuỳ chọn. Ghi đúng tên gợi nhớ đã lưu ở Tài khoản › Sổ địa chỉ để dùng vị trí đã lưu (không cần tìm lại trên bản đồ).',
    width: 24,
  },
  {
    field: 'latitude',
    header: 'Vĩ độ',
    required: false,
    aliases: ['vi do', 'latitude', 'lat'],
    example: '',
    hint: 'Tuỳ chọn, đi cùng Kinh độ (VD 10.7741). Có toạ độ thì dùng thẳng, không tìm theo địa chỉ.',
    width: 12,
  },
  {
    field: 'longitude',
    header: 'Kinh độ',
    required: false,
    aliases: ['kinh do', 'longitude', 'lng', 'lon'],
    example: '',
    hint: 'Tuỳ chọn, đi cùng Vĩ độ (VD 106.7009).',
    width: 12,
  },
  {
    field: 'itemName',
    header: 'Tên hàng *',
    required: true,
    aliases: ['ten hang', 'ten hang hoa', 'ten kien', 'san pham', 'item name'],
    example: 'Thùng nước suối',
    hint: 'Bắt buộc, tối đa 100 ký tự.',
    width: 22,
  },
  {
    field: 'quantity',
    header: 'Số kiện *',
    required: true,
    aliases: ['so kien', 'so luong', 'so luong kien', 'quantity', 'qty'],
    example: 2,
    hint: `Bắt buộc. Số nguyên 1–${MAX_QUANTITY_PER_ITEM}: số kiện vật lý cùng quy cách.`,
    width: 10,
  },
  {
    field: 'weight',
    header: 'Cân nặng mỗi kiện (kg) *',
    required: true,
    aliases: ['can nang moi kien', 'can nang', 'khoi luong', 'trong luong', 'weight'],
    example: 12.5,
    hint: 'Bắt buộc, tối thiểu 0,1 kg. Dùng dấu phẩy hoặc dấu chấm thập phân đều được.',
    width: 14,
  },
  {
    field: 'length',
    header: 'Dài (cm) *',
    required: true,
    aliases: ['dai', 'chieu dai', 'length'],
    example: 40,
    hint: 'Bắt buộc, số nguyên từ 1.',
    width: 10,
  },
  {
    field: 'width',
    header: 'Rộng (cm) *',
    required: true,
    aliases: ['rong', 'chieu rong', 'width'],
    example: 30,
    hint: 'Bắt buộc, số nguyên từ 1.',
    width: 10,
  },
  {
    field: 'height',
    header: 'Cao (cm) *',
    required: true,
    aliases: ['cao', 'chieu cao', 'height'],
    example: 30,
    hint: 'Bắt buộc, số nguyên từ 1.',
    width: 10,
  },
  {
    field: 'dimensions',
    header: 'Kích thước DxRxC (cm)',
    required: false,
    aliases: ['kich thuoc', 'kich thuoc dxrxc', 'kich thuoc thung', 'quy cach', 'dimensions', 'size'],
    example: '',
    hint: 'Tuỳ chọn, thay cho 3 cột Dài/Rộng/Cao khi file ghi gộp một ô, VD 40x30x30 (nhận x, ×, *).',
    width: 16,
  },
  {
    field: 'declaredValue',
    header: 'Giá trị khai báo mỗi kiện (đ)',
    required: false,
    aliases: ['gia tri khai bao moi kien', 'gia tri khai bao', 'khai gia', 'gia tri hang', 'declared value'],
    example: 150000,
    hint: 'Bắt buộc, lớn hơn 0 — giá trị hàng, căn cứ giữ ký quỹ và đền bù. Tài xế thu tiền hàng (× số kiện) của các kiện chưa đánh dấu "Đã thanh toán".',
    width: 18,
  },
  {
    field: 'fragile',
    header: 'Hàng dễ vỡ (Có/Không)',
    required: false,
    aliases: ['hang de vo', 'de vo', 'fragile'],
    example: 'Không',
    hint: 'Tuỳ chọn: Có / Không (mặc định Không).',
    width: 14,
  },
  {
    field: 'goodsPaid',
    header: 'Đã thanh toán tiền hàng (Có/Không)',
    required: false,
    aliases: ['da thanh toan tien hang', 'da thanh toan', 'goods paid', 'paid'],
    example: 'Không',
    hint: 'Tuỳ chọn: Có = người nhận đã trả tiền hàng, tài xế không thu. Mặc định Không (tài xế thu tiền hàng).',
    width: 16,
  },
  {
    field: 'paymentMethod',
    header: 'Thanh toán phí ship (COD/VÍ) *',
    required: true,
    aliases: ['thanh toan phi ship', 'thanh toan', 'hinh thuc thanh toan', 'payment method', 'payment'],
    example: 'COD',
    hint: 'Bắt buộc: COD (người nhận trả phí ship) hoặc VÍ (trừ ví doanh nghiệp, hệ thống giữ tiền lúc tạo đơn).',
    width: 16,
  },
  {
    field: 'serviceType',
    header: 'Dịch vụ (Tiêu chuẩn/Hỏa tốc)',
    required: false,
    aliases: ['dich vu', 'loai dich vu', 'service type', 'service'],
    example: 'Tiêu chuẩn',
    hint: 'Tuỳ chọn: Tiêu chuẩn (mặc định) hoặc Hỏa tốc (chuyến riêng, giá cao hơn).',
    width: 16,
  },
  {
    field: 'note',
    header: 'Ghi chú',
    required: false,
    aliases: ['ghi chu', 'ghi chu giao hang', 'note', 'notes'],
    example: 'Gọi trước khi giao',
    hint: `Tuỳ chọn, tối đa ${MAX_NOTE_LENGTH} ký tự — tài xế đọc được.`,
    width: 28,
  },
];

export const RESULT_COLUMNS: ImportColumn<ResultField>[] = [
  { field: 'resultStatus', header: 'Kết quả', required: false, aliases: ['ket qua'], example: '', hint: '', width: 18 },
  { field: 'resultOrderCode', header: 'Mã đơn Vector', required: false, aliases: ['ma don vector'], example: '', hint: '', width: 20 },
  { field: 'resultFee', header: 'Phí ship (đ)', required: false, aliases: ['phi ship'], example: '', hint: '', width: 14 },
  { field: 'resultDetail', header: 'Chi tiết', required: false, aliases: ['chi tiet'], example: '', hint: '', width: 48 },
];

/** Các trường cấp đơn: dòng tiếp theo cùng mã tham chiếu được bỏ trống, điền thì phải khớp dòng đầu. */
const ORDER_LEVEL_FIELDS: ImportField[] = [
  'receiverName', 'receiverPhone', 'receiverAddress', 'savedAddressLabel',
  'latitude', 'longitude', 'paymentMethod', 'serviceType', 'note',
];

const FIELD_LABELS: Record<ImportField, string> = {
  reference: 'Mã tham chiếu',
  receiverName: 'Tên người nhận',
  receiverPhone: 'SĐT người nhận',
  receiverAddress: 'Địa chỉ giao hàng',
  savedAddressLabel: 'Tên gợi nhớ',
  latitude: 'Vĩ độ',
  longitude: 'Kinh độ',
  itemName: 'Tên hàng',
  quantity: 'Số kiện',
  weight: 'Cân nặng',
  length: 'Chiều dài',
  width: 'Chiều rộng',
  height: 'Chiều cao',
  dimensions: 'Kích thước',
  declaredValue: 'Giá trị khai báo',
  fragile: 'Hàng dễ vỡ',
  goodsPaid: 'Đã thanh toán tiền hàng',
  paymentMethod: 'Thanh toán phí ship',
  serviceType: 'Dịch vụ',
  note: 'Ghi chú',
};

export type CellValue = string | number | boolean | Date | null | undefined;
export type PaymentMethod = 'COD' | 'PREPAID';
export type ServiceType = 'STANDARD' | 'EXPRESS';

/** Vị trí điểm giao của một đơn. NEEDS_CONFIRM: tìm được nhưng chỉ gần đúng, chưa cho tạo tới khi doanh nghiệp xác nhận. */
export type LocationStatus = 'PENDING' | 'OK' | 'NEEDS_CONFIRM' | 'FAILED';
export type LocationSource = 'FILE' | 'SAVED_ADDRESS' | 'GEOCODE' | 'MANUAL';

export interface ResolvedLocation {
  status: LocationStatus;
  source: LocationSource;
  lng?: number;
  lat?: number;
  /** Địa chỉ mà bản đồ/sổ địa chỉ khớp được — hiển thị để đối chiếu với địa chỉ trong file. */
  matchedAddress?: string;
  message?: string;
}

export interface SavedAddressLike {
  label: string | null;
  recipientName: string;
  recipientPhone: string;
  address: string;
  latitude: number;
  longitude: number;
}

export interface DraftItem {
  line: number;
  itemName: string;
  quantity: number;
  weight: number;
  length: number;
  width: number;
  height: number;
  declaredValue: number;
  isFragile: boolean;
  /** Người nhận đã trả tiền hàng — tài xế không thu tiền hàng của quy cách này. */
  goodsPaid: boolean;
  /** Phần của kiện lấy theo quy cách chung người dùng nói trong chat (file thiếu cột / ô trống) — thẻ hiện nhãn "Quy cách chung". */
  defaulted?: PackageDefaultPart[];
}

export interface SourceRow {
  line: number;
  values: Partial<Record<ImportField, string>>;
}

export interface DraftOrder {
  /** Khoá ổn định trong một lần nhập: theo dòng đầu tiên của đơn. */
  id: string;
  lines: number[];
  reference: string;
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  /** Tên gợi nhớ trong sổ — dữ liệu riêng của doanh nghiệp, chỉ đi vào receiverLabel như đơn lẻ. */
  receiverLabel: string;
  paymentMethod: PaymentMethod | null;
  serviceType: ServiceType;
  note: string;
  items: DraftItem[];
  /** Vị trí đã biết ngay khi đọc file (toạ độ trong file / sổ địa chỉ); null = cần tìm theo địa chỉ. */
  location: ResolvedLocation | null;
  errors: string[];
  warnings: string[];
  sourceRows: SourceRow[];
}

export interface ParsedImport {
  orders: DraftOrder[];
  /** Lỗi chặn cả file (thiếu cột, quá số dòng…) — có lỗi này thì không có đơn nào. */
  fileErrors: string[];
  /** Thông báo cấp file (đã bỏ qua dòng ví dụ, cột lạ…). */
  notices: string[];
  dataRowCount: number;
  /** Cột kiện (số kiện/kích thước/cân nặng/tên hàng) file thiếu mà chưa có quy cách chung bù — AI hỏi người dùng một câu. */
  missingPackageFields?: string[];
}

// ---------------------------------------------------------------------------
// Chuẩn hoá chữ
// ---------------------------------------------------------------------------

/** Bỏ dấu tiếng Việt, chữ thường, gộp khoảng trắng — để so tên cột/giá trị gõ tay. */
export function foldVietnamese(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Từ chung chung trong tên gợi nhớ ("kho", "shop", "chị"...) — trùng những từ này không đủ để coi là cùng một chỗ. */
const GENERIC_ALIAS_TOKENS = new Set([
  'kho', 'shop', 'cua', 'hang', 'cuahang', 'chi', 'anh', 'em', 'co', 'chu', 'ba', 'ong', 'khach', 'quan', 'phuong',
  'duong', 'tp', 'hcm', 'so', 'nha', 'van', 'phong', 'cong', 'ty', 'cty', 'chi nhanh', 'o', 'tai', 'ben', 'cho',
]);

/**
 * Tên gợi nhớ gần giống chữ người dùng ghi (không khớp chính xác) — để agent
 * HỎI LẠI "ý bạn là …?" thay vì tự chọn hoặc bỏ qua.
 */
export function aliasCandidates<T extends { label: string | null }>(text: string, saved: T[], limit = 4): T[] {
  const query = foldVietnamese(text);
  if (!query) return [];
  const tokens = (value: string) => value.split(/[^a-z0-9]+/).filter(Boolean);
  const queryTokens = tokens(query);
  return saved
    .filter((address) => address.label)
    .map((address) => {
      const label = foldVietnamese(address.label as string);
      if (label === query) return { address, score: 0 };
      const labelTokens = tokens(label);
      const common = queryTokens.filter((token) => labelTokens.includes(token));
      const specific = common.filter((token) => !GENERIC_ALIAS_TOKENS.has(token)).length;
      let score = specific * 2 + (common.length - specific) * 0.5;
      if (label.includes(query) || query.includes(label)) score += 2;
      return { address, score };
    })
    .filter((entry) => entry.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.address);
}

export function normalizeHeader(raw: string): string {
  return foldVietnamese(raw.replace(/\([^)]*\)/g, ' ').replace(/\*/g, ' '))
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function cellToString(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  // NFC: CSV xuất từ vài phần mềm dùng dấu tổ hợp (e + ◌́) — so khớp và hiển thị phải về một dạng.
  return String(value).normalize('NFC').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Đọc giá trị từng ô
// ---------------------------------------------------------------------------

/**
 * Chuẩn hoá SĐT Việt Nam về dạng 0xxxxxxxxx. Trả null nếu không hợp lệ.
 *
 * Excel hay tự bỏ số 0 đầu khi ô ở dạng số (0912345678 → 912345678), nên số
 * di động 9 chữ số bắt đầu bằng đầu số di động được coi là thiếu số 0.
 */
export function normalizeVietnamesePhone(raw: string): string | null {
  // Dấu ' đầu ô là tiền tố "giữ dạng chữ" của Excel.
  let value = raw.trim().replace(/^'/, '').replace(/[\s.\-()]/g, '');
  if (!value) return null;
  if (value.startsWith('+84')) value = `0${value.slice(3)}`;
  else if (value.startsWith('0084')) value = `0${value.slice(4)}`;
  else if (/^84\d{9,10}$/.test(value)) value = `0${value.slice(2)}`;
  if (!/^\d+$/.test(value)) return null;
  if (/^[35789]\d{8}$/.test(value)) value = `0${value}`;
  if (/^0[35789]\d{8}$/.test(value)) return value;
  if (/^02\d{9}$/.test(value)) return value;
  return null;
}

type NumberParse = { ok: true; value: number | null } | { ok: false };

/** Số thập phân: chấp nhận "1.5" hoặc "1,5" (một dấu thập phân, không dấu phân cách hàng nghìn). */
export function parseDecimal(raw: string): NumberParse {
  const value = raw.trim().replace(/\s/g, '');
  if (!value) return { ok: true, value: null };
  if (!/^\d+([.,]\d+)?$/.test(value)) return { ok: false };
  return { ok: true, value: Number(value.replace(',', '.')) };
}

/** Toạ độ: như parseDecimal nhưng nhận dấu âm. */
function parseCoordinate(raw: string): NumberParse {
  const value = raw.trim().replace(/\s/g, '');
  if (!value) return { ok: true, value: null };
  if (!/^-?\d+([.,]\d+)?$/.test(value)) return { ok: false };
  return { ok: true, value: Number(value.replace(',', '.')) };
}

/** Số tiền VND: "150000", "150.000", "150,000", "150.000 đ", "150000.0". */
export function parseMoney(raw: string): NumberParse {
  const value = foldVietnamese(raw).replace(/(vnd|d|₫)$/u, '').replace(/\s/g, '');
  if (!value) return { ok: true, value: null };
  if (/^\d+$/.test(value)) return { ok: true, value: Number(value) };
  if (/^\d{1,3}([.,]\d{3})+$/.test(value)) return { ok: true, value: Number(value.replace(/[.,]/g, '')) };
  if (/^\d+[.,]0+$/.test(value)) return { ok: true, value: Number(value.split(/[.,]/)[0]) };
  return { ok: false };
}

export function parsePaymentMethod(raw: string): PaymentMethod | null {
  const value = foldVietnamese(raw).replace(/[^a-z ]/g, '').trim();
  if (['cod', 'nguoi nhan tra', 'nguoi nhan thanh toan', 'thu ho'].includes(value)) return 'COD';
  if (['prepaid', 'vi', 'thanh toan qua vi', 'tra qua vi', 'tra truoc', 'doanh nghiep tra', 'vi doanh nghiep'].includes(value)) {
    return 'PREPAID';
  }
  return null;
}

export function parseServiceType(raw: string): ServiceType | null {
  const value = foldVietnamese(raw);
  if (!value || ['standard', 'tieu chuan', 'thuong', 'giao hang tieu chuan'].includes(value)) return 'STANDARD';
  if (['express', 'hoa toc', 'giao hang hoa toc', 'nhanh'].includes(value)) return 'EXPRESS';
  return null;
}

export function parseYesNo(raw: string): boolean | null {
  const value = foldVietnamese(raw);
  if (['', 'khong', 'k', 'no', 'false', '0'].includes(value)) return false;
  if (['co', 'x', 'yes', 'true', '1'].includes(value)) return true;
  return null;
}

// Khung toạ độ lãnh thổ Việt Nam (gần đúng) — bắt nhầm cột hoặc toạ độ nước ngoài.
const VN_LAT = [8, 24] as const;
const VN_LNG = [102, 110] as const;

export function isWithinVietnam(lat: number, lng: number): boolean {
  return lat >= VN_LAT[0] && lat <= VN_LAT[1] && lng >= VN_LNG[0] && lng <= VN_LNG[1];
}

// ---------------------------------------------------------------------------
// Đọc bảng
// ---------------------------------------------------------------------------

interface HeaderMatch {
  columns: Partial<Record<ImportField, number>>;
  resultOrderCodeColumn: number | null;
  ignoredHeaders: string[];
  duplicateFields: ImportField[];
}

const IMPORT_ALIAS_INDEX = new Map<string, ImportField>();
for (const column of IMPORT_COLUMNS) {
  for (const alias of [column.header, ...column.aliases]) IMPORT_ALIAS_INDEX.set(normalizeHeader(alias), column.field);
}
const RESULT_ALIAS_INDEX = new Map<string, ResultField>();
for (const column of RESULT_COLUMNS) {
  for (const alias of [column.header, ...column.aliases]) RESULT_ALIAS_INDEX.set(normalizeHeader(alias), column.field);
}

/** Phép ghép cột cho file khác mẫu: trường của mẫu → tiêu đề cột trong file. */
export type ColumnMapping = Partial<Record<ImportField, string>>;

export const IMPORT_FIELDS = IMPORT_COLUMNS.map((column) => column.field);

/**
 * Kiểm phép ghép cột AI đề xuất: mỗi cột của file chỉ được ghép cho một
 * trường. Ngoại lệ: cột địa chỉ/tên người nhận kiêm tên gợi nhớ — bỏ phần ghép
 * tên gợi nhớ vì buildDraftOrder tự nhận ra ô ghi tên gợi nhớ.
 */
export function sanitizeColumnMapping(raw: Record<string, unknown>): { mapping: ColumnMapping; conflicts: string[] } {
  const entries = Object.entries(raw).filter(
    ([field, header]) => IMPORT_FIELDS.includes(field as ImportField) && typeof header === 'string' && header.trim(),
  ) as [ImportField, string][];
  const byHeader = new Map<string, ImportField[]>();
  for (const [field, header] of entries) {
    const key = normalizeHeader(header);
    byHeader.set(key, [...(byHeader.get(key) ?? []), field]);
  }
  const mapping: ColumnMapping = {};
  const conflicts: string[] = [];
  for (const [field, header] of entries) {
    let fields = byHeader.get(normalizeHeader(header)) as ImportField[];
    if (fields.length > 1 && fields.includes('savedAddressLabel') && fields.some((f) => f === 'receiverAddress' || f === 'receiverName')) {
      if (field === 'savedAddressLabel') continue;
      fields = fields.filter((f) => f !== 'savedAddressLabel');
    }
    if (fields.length > 1) {
      const message = `Cột "${header}" đang được ghép cho nhiều trường: ${fields.map((f) => FIELD_LABELS[f]).join(', ')}.`;
      if (!conflicts.includes(message)) conflicts.push(message);
      continue;
    }
    mapping[field] = header;
  }
  return { mapping, conflicts };
}

function matchHeaders(row: CellValue[], mapping?: ColumnMapping): HeaderMatch {
  const columns: Partial<Record<ImportField, number>> = {};
  const ignoredHeaders: string[] = [];
  const duplicateFields: ImportField[] = [];
  let resultOrderCodeColumn: number | null = null;
  // Có phép ghép thì chỉ dùng đúng phép ghép đó (không đoán thêm theo tên cột mẫu).
  const mapped = mapping
    ? new Map(
        Object.entries(mapping)
          .filter(
            ([field, header]) =>
              IMPORT_FIELDS.includes(field as ImportField) && typeof header === 'string' && header.trim(),
          )
          .map(([field, header]) => [normalizeHeader(header as string), field as ImportField]),
      )
    : null;

  row.forEach((cell, index) => {
    const raw = cellToString(cell);
    if (!raw) return;
    const key = normalizeHeader(raw);
    const field = mapped ? mapped.get(key) : IMPORT_ALIAS_INDEX.get(key);
    if (field) {
      if (columns[field] !== undefined) duplicateFields.push(field);
      else columns[field] = index;
      return;
    }
    const resultField = RESULT_ALIAS_INDEX.get(key);
    if (resultField) {
      if (resultField === 'resultOrderCode') resultOrderCodeColumn = index;
      return;
    }
    ignoredHeaders.push(raw);
  });

  return { columns, resultOrderCodeColumn, ignoredHeaders, duplicateFields };
}

function isEmptyRow(row: CellValue[] | undefined): boolean {
  return !row || row.every((cell) => cellToString(cell) === '');
}

/** Dòng ví dụ của file mẫu: mã tham chiếu bắt đầu bằng "VÍ DỤ". */
function isExampleRow(reference: string): boolean {
  return foldVietnamese(reference).startsWith('vi du');
}

function linePrefix(order: { lines: number[] }, line: number): string {
  return order.lines.length > 1 ? `Dòng ${line}: ` : '';
}

/**
 * Quy cách kiện chung người dùng nói trong chat ("1 kiện, 20x15x10cm, 2kg"), bù cho file thiếu
 * cột hoặc ô trống. Cố ý KHÔNG có giá trị hàng/COD: đó là tiền thu hộ, phải lấy từ file từng đơn.
 */
export type PackageDefaults = {
  quantity?: number;
  weightKg?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  itemName?: string;
};

export type PackageDefaultPart = 'itemName' | 'quantity' | 'weight' | 'dimensions';

/** Giá trị dùng chung cho mọi dòng khi file không có cột đó hoặc ô để trống (người dùng nói "COD hết"). */
export type OrderDefaults = { paymentMethod?: string; serviceType?: string; package?: PackageDefaults };

const hasValue = (value: unknown) => value !== undefined && value !== null && value !== '';

/** Quy cách chung có bù được cột này không (Dài/Rộng/Cao đi cùng nhau). */
function packageDefaultCovers(pkg: PackageDefaults | undefined, field: ImportField): boolean {
  if (!pkg) return false;
  switch (field) {
    case 'itemName':
      return hasValue(pkg.itemName);
    case 'quantity':
      return hasValue(pkg.quantity);
    case 'weight':
      return hasValue(pkg.weightKg);
    case 'length':
    case 'width':
    case 'height':
      return hasValue(pkg.lengthCm) && hasValue(pkg.widthCm) && hasValue(pkg.heightCm);
    default:
      return false;
  }
}

const PACKAGE_FIELDS: ImportField[] = ['itemName', 'quantity', 'weight', 'length', 'width', 'height'];

/** "1 kiện, 20×15×10 cm, 2 kg mỗi kiện" — mô tả phần đã bù để in lên thẻ. */
export function describePackageDefaults(pkg: PackageDefaults, parts: PackageDefaultPart[]): string {
  const text: string[] = [];
  if (parts.includes('quantity')) text.push(`${pkg.quantity} kiện`);
  if (parts.includes('dimensions')) text.push(`${pkg.lengthCm}×${pkg.widthCm}×${pkg.heightCm} cm`);
  if (parts.includes('weight')) text.push(`${String(pkg.weightKg).replace('.', ',')} kg mỗi kiện`);
  if (parts.includes('itemName')) text.push(`tên hàng "${pkg.itemName}"`);
  return text.join(', ');
}

/** Điền quy cách chung vào các ô kiện còn trống của một dòng; ô có giá trị trong file luôn được giữ. */
function applyPackageDefaults(
  row: SourceRow,
  pkg: PackageDefaults | undefined,
): { row: SourceRow; parts: PackageDefaultPart[] } {
  if (!pkg) return { row, parts: [] };
  const values = { ...row.values };
  const blank = (field: ImportField) => !(values[field] ?? '').trim();
  const parts: PackageDefaultPart[] = [];
  if (hasValue(pkg.itemName) && blank('itemName')) {
    values.itemName = String(pkg.itemName);
    parts.push('itemName');
  }
  if (hasValue(pkg.quantity) && blank('quantity')) {
    values.quantity = String(pkg.quantity);
    parts.push('quantity');
  }
  if (hasValue(pkg.weightKg) && blank('weight')) {
    values.weight = String(pkg.weightKg);
    parts.push('weight');
  }
  // Kích thước là một bộ: chỉ bù khi dòng không ghi chiều nào (kể cả cột gộp), không trộn D của file với R/C chung.
  if (packageDefaultCovers(pkg, 'length') && blank('length') && blank('width') && blank('height') && blank('dimensions')) {
    values.length = String(pkg.lengthCm);
    values.width = String(pkg.widthCm);
    values.height = String(pkg.heightCm);
    parts.push('dimensions');
  }
  return { row: parts.length ? { line: row.line, values } : row, parts };
}

interface ParseOptions {
  savedAddresses?: SavedAddressLike[];
  columnMapping?: ColumnMapping;
  defaults?: OrderDefaults;
}

/**
 * Đọc bảng (hàng đầu có tên cột) thành danh sách đơn nháp đã kiểm tra.
 * Số dòng hiển thị = số dòng trong Excel (hàng tiêu đề là dòng 1 nếu ở trên cùng).
 */
export function parseImportRows(rows: CellValue[][], options: ParseOptions = {}): ParsedImport {
  const notices: string[] = [];
  const mapping = options.columnMapping;
  const headerIndex = rows.findIndex((row) => {
    const { columns } = matchHeaders(row ?? [], mapping);
    return Object.keys(columns).length >= 3;
  });
  if (headerIndex < 0) {
    return {
      orders: [],
      fileErrors: [
        mapping
          ? 'Không tìm thấy hàng tiêu đề khớp với phép ghép cột — kiểm tra lại tên cột trong phép ghép.'
          : 'Không nhận ra hàng tiêu đề theo file mẫu. Cần ghép cột của file vào các trường của mẫu.',
      ],
      notices,
      dataRowCount: 0,
    };
  }

  const header = matchHeaders(rows[headerIndex], mapping);
  const fileErrors: string[] = [];
  // Thiếu cột tên/SĐT/địa chỉ vẫn được nếu có cột tên gợi nhớ, hoặc doanh nghiệp có sổ địa chỉ
  // (ô địa chỉ/tên có thể ghi thẳng tên gợi nhớ) — từng dòng vẫn bị kiểm riêng ở buildDraftOrder.
  const viaAddressBook = header.columns.savedAddressLabel !== undefined || (options.savedAddresses?.length ?? 0) > 0;
  // Cột kích thước gộp thay được cho ba cột Dài/Rộng/Cao.
  const viaDimensions = header.columns.dimensions !== undefined;
  const missing = IMPORT_COLUMNS.filter(
    (column) =>
      column.required &&
      header.columns[column.field] === undefined &&
      !(column.field === 'paymentMethod' && options.defaults?.paymentMethod) &&
      !packageDefaultCovers(options.defaults?.package, column.field) &&
      !(viaAddressBook && ['receiverName', 'receiverPhone', 'receiverAddress'].includes(column.field)) &&
      !(viaDimensions && ['length', 'width', 'height'].includes(column.field)),
  );
  if (missing.length > 0) {
    fileErrors.push(`File thiếu cột bắt buộc: ${missing.map((column) => `"${column.header.replace(' *', '')}"`).join(', ')}.`);
  }
  const missingPackageFields = [
    ...new Set(
      missing
        .filter((column) => PACKAGE_FIELDS.includes(column.field))
        .map((column) => (['length', 'width', 'height'].includes(column.field) ? 'Kích thước' : FIELD_LABELS[column.field])),
    ),
  ];
  if (header.duplicateFields.length > 0) {
    fileErrors.push(`File có cột bị lặp: ${[...new Set(header.duplicateFields)].map((field) => `"${FIELD_LABELS[field]}"`).join(', ')}.`);
  }
  if (header.ignoredHeaders.length > 0) {
    notices.push(`Bỏ qua cột không dùng tới: ${header.ignoredHeaders.map((name) => `"${name}"`).join(', ')}.`);
  }

  const read = (row: CellValue[], field: ImportField): string => {
    const index = header.columns[field];
    return index === undefined ? '' : cellToString(row[index]);
  };

  // Dòng dữ liệu thật: bỏ dòng trống, dòng ví dụ và dòng đã có mã đơn (file kết quả nhập lại).
  const dataRows: { line: number; values: Partial<Record<ImportField, string>> }[] = [];
  const exampleLines: number[] = [];
  const alreadyCreated: string[] = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    if (isEmptyRow(row)) continue;
    const line = index + 1;
    const values: Partial<Record<ImportField, string>> = {};
    for (const column of IMPORT_COLUMNS) values[column.field] = read(row, column.field);
    if (isExampleRow(values.reference ?? '')) {
      exampleLines.push(line);
      continue;
    }
    const existingCode = header.resultOrderCodeColumn === null ? '' : cellToString(row[header.resultOrderCodeColumn]);
    if (existingCode) {
      alreadyCreated.push(`${line} (${existingCode})`);
      continue;
    }
    dataRows.push({ line, values });
  }
  if (exampleLines.length > 0) {
    notices.push(`Đã bỏ qua dòng ví dụ của file mẫu (dòng ${exampleLines.join(', ')}).`);
  }
  if (alreadyCreated.length > 0) {
    notices.push(`Bỏ qua ${alreadyCreated.length} dòng đã có mã đơn từ lần nhập trước để tránh tạo trùng: dòng ${alreadyCreated.join(', ')}.`);
  }

  if (fileErrors.length === 0 && dataRows.length === 0) {
    fileErrors.push('File không có dòng dữ liệu nào.');
  }
  if (dataRows.length > MAX_IMPORT_ROWS) {
    fileErrors.push(`File có ${dataRows.length} dòng dữ liệu, vượt giới hạn ${MAX_IMPORT_ROWS} dòng mỗi lần nhập. Hãy chia thành nhiều file.`);
  }
  if (fileErrors.length > 0) {
    return { orders: [], fileErrors, notices, dataRowCount: dataRows.length, missingPackageFields };
  }

  // Gom dòng theo mã tham chiếu (không phân biệt hoa thường); không có mã → một dòng một đơn.
  const groups: { line: number; values: Partial<Record<ImportField, string>> }[][] = [];
  const byReference = new Map<string, number>();
  for (const row of dataRows) {
    const reference = (row.values.reference ?? '').toUpperCase();
    if (reference && byReference.has(reference)) {
      groups[byReference.get(reference)!].push(row);
    } else {
      if (reference) byReference.set(reference, groups.length);
      groups.push([row]);
    }
  }

  const orders = groups.map((group) => buildDraftOrder(group, options.savedAddresses ?? [], options.defaults));
  flagDuplicateOrders(orders);
  const defaulted = orders.filter((order) => order.items.some((item) => item.defaulted?.length)).length;
  if (defaulted > 0) {
    notices.push(`Áp quy cách chung cho ${defaulted}/${orders.length} đơn (phần file thiếu cột hoặc để trống) — kiểm tra lại trước khi tạo.`);
  }
  return { orders, fileErrors, notices, dataRowCount: dataRows.length, missingPackageFields: [] };
}

function sameOrderValue(field: ImportField, first: string, other: string): boolean {
  if (field === 'receiverPhone') {
    return (normalizeVietnamesePhone(first) ?? first) === (normalizeVietnamesePhone(other) ?? other);
  }
  if (field === 'paymentMethod') return parsePaymentMethod(first) === parsePaymentMethod(other);
  if (field === 'serviceType') return parseServiceType(first) === parseServiceType(other);
  return foldVietnamese(first) === foldVietnamese(other);
}

export function buildDraftOrder(
  group: SourceRow[],
  savedAddresses: SavedAddressLike[],
  defaults: OrderDefaults = {},
): DraftOrder {
  const first = group[0];
  const value = (field: ImportField) => first.values[field] ?? '';
  const order: DraftOrder = {
    id: `L${first.line}`,
    lines: group.map((row) => row.line),
    reference: value('reference'),
    receiverName: value('receiverName'),
    receiverPhone: value('receiverPhone'),
    receiverAddress: value('receiverAddress'),
    receiverLabel: '',
    paymentMethod: null,
    serviceType: 'STANDARD',
    note: value('note'),
    items: [],
    location: null,
    errors: [],
    warnings: [],
    sourceRows: group,
  };
  const error = (message: string) => order.errors.push(message);

  // Dòng tiếp theo cùng mã: trường cấp đơn để trống thì theo dòng đầu, điền khác thì báo lỗi.
  for (const row of group.slice(1)) {
    for (const field of ORDER_LEVEL_FIELDS) {
      const other = row.values[field] ?? '';
      if (other && !sameOrderValue(field, value(field), other)) {
        error(`Dòng ${row.line}: ${FIELD_LABELS[field]} khác dòng ${first.line} dù cùng mã tham chiếu "${order.reference}". Để trống hoặc ghi giống dòng ${first.line}.`);
      }
    }
  }
  if (group.length > MAX_ITEMS_PER_ORDER) {
    error(`Mã tham chiếu "${order.reference}" có ${group.length} dòng, tối đa ${MAX_ITEMS_PER_ORDER} loại hàng mỗi đơn.`);
  }

  // Điểm giao: sổ địa chỉ > toạ độ trong file > tìm theo địa chỉ. Không có cột tên gợi nhớ thì
  // nhận cả trường hợp ô địa chỉ hoặc ô tên người nhận ghi đúng một tên gợi nhớ ("Shop Chị Lan").
  const implicit = value('savedAddressLabel')
    ? undefined
    : (['receiverAddress', 'receiverName'] as const)
        .map((field) => ({ field, text: value(field) }))
        .find(({ text }) => text && savedAddresses.some((address) => address.label && foldVietnamese(address.label) === foldVietnamese(text)));
  if (implicit) {
    order.warnings.push(`Nhận ra "${implicit.text}" là tên gợi nhớ trong sổ địa chỉ — dùng tên, SĐT và vị trí đã lưu.`);
    if (implicit.field === 'receiverAddress') order.receiverAddress = '';
    if (implicit.field === 'receiverName') order.receiverName = '';
  }
  const label = value('savedAddressLabel') || implicit?.text || '';
  const latRaw = value('latitude');
  const lngRaw = value('longitude');
  let saved: SavedAddressLike | undefined;
  if (label) {
    const wanted = foldVietnamese(label);
    saved = savedAddresses.find((address) => address.label && foldVietnamese(address.label) === wanted);
    if (!saved) {
      const similar = aliasCandidates(label, savedAddresses).map((address) => `"${address.label}"`);
      error(
        `Không tìm thấy "${label}" trong sổ địa chỉ của doanh nghiệp${similar.length ? ` (gần giống: ${similar.join(', ')})` : ''}.`,
      );
    } else {
      order.receiverLabel = saved.label ?? '';
      if (!order.receiverName) order.receiverName = saved.recipientName;
      if (!order.receiverPhone) order.receiverPhone = saved.recipientPhone;
      // Ghi cả tên gợi nhớ lẫn một địa chỉ KHÁC địa chỉ đã lưu: không biết giao chỗ nào (tài xế đọc
      // địa chỉ ghi, toạ độ lại theo sổ) — không tự chọn, bắt người dùng xác nhận vị trí trên bản đồ.
      const conflicting =
        !!order.receiverAddress && foldVietnamese(order.receiverAddress) !== foldVietnamese(saved.address);
      if (!order.receiverAddress) order.receiverAddress = saved.address;
      order.location = {
        status: conflicting ? 'NEEDS_CONFIRM' : 'OK',
        source: 'SAVED_ADDRESS',
        lat: saved.latitude,
        lng: saved.longitude,
        matchedAddress: saved.address,
        ...(conflicting
          ? {
              message: `Địa chỉ ghi "${order.receiverAddress}" khác địa chỉ đã lưu của "${saved.label}" (${saved.address}) — xác nhận vị trí giao trên bản đồ.`,
            }
          : {}),
      };
    }
  }

  if (latRaw || lngRaw) {
    const lat = parseCoordinate(latRaw);
    const lng = parseCoordinate(lngRaw);
    if (!latRaw || !lngRaw) {
      error('Vĩ độ và Kinh độ phải điền cùng nhau (hoặc để trống cả hai).');
    } else if (!lat.ok || !lng.ok || lat.value === null || lng.value === null) {
      error('Vĩ độ/Kinh độ phải là số, VD 10.7741 và 106.7009.');
    } else if (!isWithinVietnam(lat.value, lng.value)) {
      error(isWithinVietnam(lng.value, lat.value)
        ? 'Vĩ độ và Kinh độ có vẻ bị đảo cột (Vĩ độ ~8–24, Kinh độ ~102–110).'
        : 'Toạ độ nằm ngoài lãnh thổ Việt Nam.');
    } else if (saved) {
      order.warnings.push(`Dùng vị trí đã lưu của "${saved.label}" trong sổ địa chỉ, bỏ qua Vĩ độ/Kinh độ trong file.`);
    } else {
      order.location = { status: 'OK', source: 'FILE', lat: lat.value, lng: lng.value };
    }
  }

  // Người nhận.
  if (!order.receiverName) {
    error('Thiếu tên người nhận.');
  } else if (order.receiverName.length < 2 || order.receiverName.length > 100) {
    error('Tên người nhận phải từ 2 đến 100 ký tự.');
  }
  if (!order.receiverPhone) {
    error('Thiếu SĐT người nhận.');
  } else {
    const phone = normalizeVietnamesePhone(order.receiverPhone);
    if (!phone) {
      error(`SĐT người nhận "${order.receiverPhone}" không hợp lệ — cần số di động 10 số (VD 0912345678) hoặc số bàn 11 số bắt đầu bằng 02.`);
    } else {
      order.receiverPhone = phone;
    }
  }
  if (!order.receiverAddress) {
    error('Thiếu địa chỉ giao hàng.');
  } else if (order.receiverAddress.length > MAX_ADDRESS_LENGTH) {
    error(`Địa chỉ giao hàng dài quá ${MAX_ADDRESS_LENGTH} ký tự.`);
  }

  // Thanh toán + dịch vụ.
  const paymentRaw = value('paymentMethod') || defaults.paymentMethod || '';
  if (!paymentRaw) {
    error('Thiếu cách thanh toán phí ship (COD hoặc VÍ).');
  } else {
    order.paymentMethod = parsePaymentMethod(paymentRaw);
    if (!order.paymentMethod) error(`Thanh toán phí ship "${paymentRaw}" không hợp lệ — chỉ nhận COD hoặc VÍ.`);
  }
  const serviceRaw = value('serviceType') || defaults.serviceType || '';
  const service = parseServiceType(serviceRaw);
  if (service) order.serviceType = service;
  else error(`Dịch vụ "${serviceRaw}" không hợp lệ — chỉ nhận Tiêu chuẩn hoặc Hỏa tốc.`);

  if (order.note.length > MAX_NOTE_LENGTH) error(`Ghi chú dài quá ${MAX_NOTE_LENGTH} ký tự.`);

  // Kiện hàng: mỗi dòng một loại hàng. Ô trống lấy theo quy cách chung (nếu người dùng đã nói) và ghi rõ trên đơn.
  for (const source of group) {
    const { row, parts } = applyPackageDefaults(source, defaults.package);
    const item = parseItem(row, order, error);
    if (!parts.length) {
      if (item) order.items.push(item);
      continue;
    }
    order.warnings.push(`${linePrefix(order, row.line)}Lấy theo quy cách chung: ${describePackageDefaults(defaults.package!, parts)}.`);
    if (item) order.items.push({ ...item, defaulted: parts });
  }

  return order;
}

/** "40x30x30", "40 × 30 × 30 cm", "40*30*30" → số nguyên cm (làm tròn lên để không khai thiếu thể tích). */
export function splitDimensions(raw: string): Record<'length' | 'width' | 'height', number> | null {
  const match = /^(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(cm)?$/i.exec(raw.trim());
  if (!match) return null;
  const [length, width, height] = match.slice(1, 4).map((part) => Math.ceil(Number(part.replace(',', '.'))));
  return length >= 1 && width >= 1 && height >= 1 ? { length, width, height } : null;
}

function parseItem(row: SourceRow, order: DraftOrder, error: (message: string) => void): DraftItem | null {
  const prefix = linePrefix(order, row.line);
  const get = (field: ImportField) => row.values[field] ?? '';
  let valid = true;
  const fail = (message: string) => {
    valid = false;
    error(`${prefix}${message}`);
  };

  const itemName = get('itemName');
  if (!itemName) fail('Thiếu tên hàng.');
  else if (itemName.length > 100) fail('Tên hàng dài quá 100 ký tự.');

  const quantity = parseDecimal(get('quantity'));
  if (!quantity.ok || quantity.value === null) fail('Số kiện phải là số nguyên từ 1.');
  else if (!Number.isInteger(quantity.value) || quantity.value < 1) fail('Số kiện phải là số nguyên từ 1.');
  else if (quantity.value > MAX_QUANTITY_PER_ITEM) fail(`Số kiện tối đa ${MAX_QUANTITY_PER_ITEM} mỗi dòng.`);

  const weight = parseDecimal(get('weight'));
  if (!weight.ok || weight.value === null) fail('Cân nặng mỗi kiện phải là số (kg), VD 2,5.');
  else if (weight.value < 0.1) fail('Cân nặng mỗi kiện tối thiểu 0,1 kg.');

  const dimensions: Record<'length' | 'width' | 'height', number> = { length: 0, width: 0, height: 0 };
  const combined = splitDimensions(get('dimensions'));
  if (get('dimensions') && !combined && !(get('length') && get('width') && get('height'))) {
    fail(`Kích thước "${get('dimensions')}" không đọc được — ghi dạng Dài x Rộng x Cao, VD 40x30x30.`);
  }
  for (const field of ['length', 'width', 'height'] as const) {
    const parsed = get(field) ? parseDecimal(get(field)) : combined ? { ok: true as const, value: combined[field] } : parseDecimal('');
    if (!parsed.ok || parsed.value === null || !Number.isInteger(parsed.value) || parsed.value < 1) {
      fail(`${FIELD_LABELS[field]} phải là số nguyên (cm) từ 1.`);
    } else {
      dimensions[field] = parsed.value;
    }
  }

  const declared = parseMoney(get('declaredValue'));
  if (!declared.ok) fail(`Giá trị khai báo "${get('declaredValue')}" không hợp lệ — ghi số tiền nguyên, VD 150000.`);
  else if (declared.value === null || declared.value <= 0) fail('Giá trị khai báo mỗi kiện là bắt buộc và phải lớn hơn 0đ.');

  const goodsPaid = parseYesNo(get('goodsPaid'));
  if (goodsPaid === null) fail(`Đã thanh toán tiền hàng "${get('goodsPaid')}" không hợp lệ — ghi Có hoặc Không.`);

  const fragile = parseYesNo(get('fragile'));
  if (fragile === null) fail(`Hàng dễ vỡ "${get('fragile')}" không hợp lệ — ghi Có hoặc Không.`);

  if (!valid) return null;
  return {
    line: row.line,
    itemName,
    quantity: quantity.ok && quantity.value !== null ? quantity.value : 0,
    weight: weight.ok && weight.value !== null ? weight.value : 0,
    ...dimensions,
    declaredValue: declared.ok && declared.value !== null ? declared.value : 0,
    isFragile: fragile === true,
    goodsPaid: goodsPaid === true,
  };
}

/** Hai đơn giống hệt nhau (người nhận, địa chỉ, hàng) thường là dán trùng dòng — cảnh báo, không chặn. */
export function flagDuplicateOrders(orders: DraftOrder[]) {
  const seen = new Map<string, DraftOrder>();
  for (const order of orders) {
    if (order.errors.length > 0) continue;
    const signature = JSON.stringify([
      order.receiverPhone,
      foldVietnamese(order.receiverAddress),
      order.paymentMethod,
      order.serviceType,
      order.items.map((item) => [foldVietnamese(item.itemName), item.quantity, item.weight, item.length, item.width, item.height, item.declaredValue]),
    ]);
    const previous = seen.get(signature);
    if (previous) {
      order.warnings.push(`Giống hệt đơn ở dòng ${previous.lines[0]} — kiểm tra có bị trùng dòng không.`);
    } else {
      seen.set(signature, order);
    }
  }
}

// ---------------------------------------------------------------------------
// Payload — cùng hình dạng với luồng tạo đơn lẻ ở /dashboard
// ---------------------------------------------------------------------------

export interface PickupPoint {
  lng: number;
  lat: number;
  address: string;
  /** Tên gợi nhớ của điểm lấy trong sổ — riêng của doanh nghiệp, chỉ đi vào senderLabel như đơn lẻ. */
  label?: string;
}

export interface SenderInfo {
  name: string;
  phone: string;
}

export function orderPackageSummary(order: Pick<DraftOrder, 'items'>) {
  return order.items.reduce(
    (sum, item) => ({
      packageCount: sum.packageCount + item.quantity,
      totalWeightKg: sum.totalWeightKg + item.weight * item.quantity,
      declaredTotal: sum.declaredTotal + item.declaredValue * item.quantity,
      // Tiền hàng tài xế thu: quy cách chưa "Đã thanh toán", ở mọi phương thức trả ship.
      codTotal: sum.codTotal + (item.goodsPaid ? 0 : item.declaredValue * item.quantity),
    }),
    { packageCount: 0, totalWeightKg: 0, declaredTotal: 0, codTotal: 0 },
  );
}

export function buildQuotePayload(
  order: Pick<DraftOrder, 'serviceType' | 'items'>,
  location: { lng: number; lat: number },
  pickup: PickupPoint,
  enterpriseId?: string,
) {
  return {
    pickup: { latitude: pickup.lat, longitude: pickup.lng },
    dropoff: { latitude: location.lat, longitude: location.lng },
    serviceType: order.serviceType,
    packages: order.items.map((item) => ({
      weight: Number(item.weight),
      length: Number(item.length),
      width: Number(item.width),
      height: Number(item.height),
      quantity: Number(item.quantity),
    })),
    ...(enterpriseId ? { enterpriseId } : {}),
  };
}

/**
 * Payload tạo đơn — cùng hình dạng với handleCreateOrder ở /dashboard: kèm
 * quoteId để giữ đúng giá đã hiển thị, không gửi shippingFee (server tự tính).
 * Đơn do trợ lý soạn không áp voucher (voucher dùng một lần, chọn tay ở đơn lẻ).
 */
export function buildCreatePayload(params: {
  order: DraftOrder;
  location: { lng: number; lat: number };
  pickup: PickupPoint;
  sender: SenderInfo;
  customerId: string;
  enterpriseId?: string;
  quoteId: string;
}) {
  const { order, location, pickup, sender } = params;
  return {
    customerId: params.customerId,
    enterpriseId: params.enterpriseId,
    paymentMethod: order.paymentMethod as PaymentMethod,
    serviceType: order.serviceType,
    priorityType: 'NORMAL',
    notes: order.note || undefined,
    quoteId: params.quoteId,
    items: order.items.map((item) => ({
      itemName: item.itemName,
      quantity: item.quantity,
      weight: item.weight,
      length: item.length,
      width: item.width,
      height: item.height,
      isFragile: item.isFragile,
      declaredValue: item.declaredValue,
      goodsPaid: item.goodsPaid,
    })),
    contact: {
      senderLabel: pickup.label?.trim() || undefined,
      senderName: sender.name,
      senderPhone: sender.phone,
      senderAddress: pickup.address,
      senderLat: pickup.lat,
      senderLng: pickup.lng,
      receiverLabel: order.receiverLabel || undefined,
      receiverName: order.receiverName,
      receiverPhone: order.receiverPhone,
      // Giữ nguyên địa chỉ doanh nghiệp ghi (có số nhà/hẻm) cho tài xế đọc;
      // toạ độ lấy từ vị trí đã xác nhận.
      receiverAddress: order.receiverAddress,
      receiverLat: location.lat,
      receiverLng: location.lng,
    },
  };
}

// ---------------------------------------------------------------------------
// File kết quả (bảng thuần — ghi CSV ở files/table-file.ts)
// ---------------------------------------------------------------------------

export function templateHeaderRow(): string[] {
  return IMPORT_COLUMNS.map((column) => column.header);
}

export interface ResultCells {
  status: string;
  orderCode: string;
  fee: number | null;
  detail: string;
}

/** Bảng kết quả: giữ nguyên các cột gốc (sửa rồi tải lên lại được) + 4 cột kết quả. */
export function buildResultTable(
  orders: Pick<DraftOrder, 'id' | 'sourceRows'>[],
  resultFor: (orderId: string) => ResultCells,
): (string | number)[][] {
  const header = [...templateHeaderRow(), ...RESULT_COLUMNS.map((column) => column.header)];
  const rows: { line: number; cells: (string | number)[] }[] = [];
  for (const order of orders) {
    const result = resultFor(order.id);
    for (const source of order.sourceRows) {
      rows.push({
        line: source.line,
        cells: [
          ...IMPORT_COLUMNS.map((column) => source.values[column.field] ?? ''),
          result.status,
          result.orderCode,
          result.fee ?? '',
          result.detail,
        ],
      });
    }
  }
  rows.sort((a, b) => a.line - b.line);
  return [header, ...rows.map((row) => row.cells)];
}
