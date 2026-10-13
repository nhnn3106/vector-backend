"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.IMPORT_FIELDS = exports.RESULT_COLUMNS = exports.IMPORT_COLUMNS = exports.GUIDE_SHEET_NAME = exports.IMPORT_SHEET_NAME = exports.MAX_ADDRESS_LENGTH = exports.MAX_NOTE_LENGTH = exports.MAX_QUANTITY_PER_ITEM = exports.MAX_ITEMS_PER_ORDER = exports.MAX_IMPORT_FILE_BYTES = exports.MAX_IMPORT_ROWS = void 0;
exports.foldVietnamese = foldVietnamese;
exports.aliasCandidates = aliasCandidates;
exports.normalizeHeader = normalizeHeader;
exports.cellToString = cellToString;
exports.normalizeVietnamesePhone = normalizeVietnamesePhone;
exports.parseDecimal = parseDecimal;
exports.parseMoney = parseMoney;
exports.parsePaymentMethod = parsePaymentMethod;
exports.parseServiceType = parseServiceType;
exports.parseYesNo = parseYesNo;
exports.isWithinVietnam = isWithinVietnam;
exports.sanitizeColumnMapping = sanitizeColumnMapping;
exports.describePackageDefaults = describePackageDefaults;
exports.parseImportRows = parseImportRows;
exports.buildDraftOrder = buildDraftOrder;
exports.splitDimensions = splitDimensions;
exports.flagDuplicateOrders = flagDuplicateOrders;
exports.orderPackageSummary = orderPackageSummary;
exports.buildQuotePayload = buildQuotePayload;
exports.buildCreatePayload = buildCreatePayload;
exports.templateHeaderRow = templateHeaderRow;
exports.buildResultTable = buildResultTable;
exports.MAX_IMPORT_ROWS = 200;
exports.MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
exports.MAX_ITEMS_PER_ORDER = 20;
exports.MAX_QUANTITY_PER_ITEM = 100;
exports.MAX_NOTE_LENGTH = 500;
exports.MAX_ADDRESS_LENGTH = 255;
exports.IMPORT_SHEET_NAME = 'Đơn hàng';
exports.GUIDE_SHEET_NAME = 'Hướng dẫn';
exports.IMPORT_COLUMNS = [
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
        hint: `Bắt buộc. Số nguyên 1–${exports.MAX_QUANTITY_PER_ITEM}: số kiện vật lý cùng quy cách.`,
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
        hint: 'Tuỳ chọn, mặc định 0. Đơn COD: người nhận trả tổng giá trị khai báo (× số kiện) cộng phí ship. Đơn trả qua ví: chỉ là mức khai giá, không thu tiền hàng.',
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
        hint: `Tuỳ chọn, tối đa ${exports.MAX_NOTE_LENGTH} ký tự — tài xế đọc được.`,
        width: 28,
    },
];
exports.RESULT_COLUMNS = [
    { field: 'resultStatus', header: 'Kết quả', required: false, aliases: ['ket qua'], example: '', hint: '', width: 18 },
    { field: 'resultOrderCode', header: 'Mã đơn Vector', required: false, aliases: ['ma don vector'], example: '', hint: '', width: 20 },
    { field: 'resultFee', header: 'Phí ship (đ)', required: false, aliases: ['phi ship'], example: '', hint: '', width: 14 },
    { field: 'resultDetail', header: 'Chi tiết', required: false, aliases: ['chi tiet'], example: '', hint: '', width: 48 },
];
const ORDER_LEVEL_FIELDS = [
    'receiverName', 'receiverPhone', 'receiverAddress', 'savedAddressLabel',
    'latitude', 'longitude', 'paymentMethod', 'serviceType', 'note',
];
const FIELD_LABELS = {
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
    paymentMethod: 'Thanh toán phí ship',
    serviceType: 'Dịch vụ',
    note: 'Ghi chú',
};
function foldVietnamese(value) {
    return value
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[đĐ]/g, 'd')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}
const GENERIC_ALIAS_TOKENS = new Set([
    'kho', 'shop', 'cua', 'hang', 'cuahang', 'chi', 'anh', 'em', 'co', 'chu', 'ba', 'ong', 'khach', 'quan', 'phuong',
    'duong', 'tp', 'hcm', 'so', 'nha', 'van', 'phong', 'cong', 'ty', 'cty', 'chi nhanh', 'o', 'tai', 'ben', 'cho',
]);
function aliasCandidates(text, saved, limit = 4) {
    const query = foldVietnamese(text);
    if (!query)
        return [];
    const tokens = (value) => value.split(/[^a-z0-9]+/).filter(Boolean);
    const queryTokens = tokens(query);
    return saved
        .filter((address) => address.label)
        .map((address) => {
        const label = foldVietnamese(address.label);
        if (label === query)
            return { address, score: 0 };
        const labelTokens = tokens(label);
        const common = queryTokens.filter((token) => labelTokens.includes(token));
        const specific = common.filter((token) => !GENERIC_ALIAS_TOKENS.has(token)).length;
        let score = specific * 2 + (common.length - specific) * 0.5;
        if (label.includes(query) || query.includes(label))
            score += 2;
        return { address, score };
    })
        .filter((entry) => entry.score >= 2)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((entry) => entry.address);
}
function normalizeHeader(raw) {
    return foldVietnamese(raw.replace(/\([^)]*\)/g, ' ').replace(/\*/g, ' '))
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}
function cellToString(value) {
    if (value === null || value === undefined)
        return '';
    if (value instanceof Date)
        return Number.isNaN(value.getTime()) ? '' : value.toISOString();
    if (typeof value === 'boolean')
        return value ? 'TRUE' : 'FALSE';
    return String(value).normalize('NFC').replace(/\s+/g, ' ').trim();
}
function normalizeVietnamesePhone(raw) {
    let value = raw.trim().replace(/^'/, '').replace(/[\s.\-()]/g, '');
    if (!value)
        return null;
    if (value.startsWith('+84'))
        value = `0${value.slice(3)}`;
    else if (value.startsWith('0084'))
        value = `0${value.slice(4)}`;
    else if (/^84\d{9,10}$/.test(value))
        value = `0${value.slice(2)}`;
    if (!/^\d+$/.test(value))
        return null;
    if (/^[35789]\d{8}$/.test(value))
        value = `0${value}`;
    if (/^0[35789]\d{8}$/.test(value))
        return value;
    if (/^02\d{9}$/.test(value))
        return value;
    return null;
}
function parseDecimal(raw) {
    const value = raw.trim().replace(/\s/g, '');
    if (!value)
        return { ok: true, value: null };
    if (!/^\d+([.,]\d+)?$/.test(value))
        return { ok: false };
    return { ok: true, value: Number(value.replace(',', '.')) };
}
function parseCoordinate(raw) {
    const value = raw.trim().replace(/\s/g, '');
    if (!value)
        return { ok: true, value: null };
    if (!/^-?\d+([.,]\d+)?$/.test(value))
        return { ok: false };
    return { ok: true, value: Number(value.replace(',', '.')) };
}
function parseMoney(raw) {
    const value = foldVietnamese(raw).replace(/(vnd|d|₫)$/u, '').replace(/\s/g, '');
    if (!value)
        return { ok: true, value: null };
    if (/^\d+$/.test(value))
        return { ok: true, value: Number(value) };
    if (/^\d{1,3}([.,]\d{3})+$/.test(value))
        return { ok: true, value: Number(value.replace(/[.,]/g, '')) };
    if (/^\d+[.,]0+$/.test(value))
        return { ok: true, value: Number(value.split(/[.,]/)[0]) };
    return { ok: false };
}
function parsePaymentMethod(raw) {
    const value = foldVietnamese(raw).replace(/[^a-z ]/g, '').trim();
    if (['cod', 'nguoi nhan tra', 'nguoi nhan thanh toan', 'thu ho'].includes(value))
        return 'COD';
    if (['prepaid', 'vi', 'thanh toan qua vi', 'tra qua vi', 'tra truoc', 'doanh nghiep tra', 'vi doanh nghiep'].includes(value)) {
        return 'PREPAID';
    }
    return null;
}
function parseServiceType(raw) {
    const value = foldVietnamese(raw);
    if (!value || ['standard', 'tieu chuan', 'thuong', 'giao hang tieu chuan'].includes(value))
        return 'STANDARD';
    if (['express', 'hoa toc', 'giao hang hoa toc', 'nhanh'].includes(value))
        return 'EXPRESS';
    return null;
}
function parseYesNo(raw) {
    const value = foldVietnamese(raw);
    if (['', 'khong', 'k', 'no', 'false', '0'].includes(value))
        return false;
    if (['co', 'x', 'yes', 'true', '1'].includes(value))
        return true;
    return null;
}
const VN_LAT = [8, 24];
const VN_LNG = [102, 110];
function isWithinVietnam(lat, lng) {
    return lat >= VN_LAT[0] && lat <= VN_LAT[1] && lng >= VN_LNG[0] && lng <= VN_LNG[1];
}
const IMPORT_ALIAS_INDEX = new Map();
for (const column of exports.IMPORT_COLUMNS) {
    for (const alias of [column.header, ...column.aliases])
        IMPORT_ALIAS_INDEX.set(normalizeHeader(alias), column.field);
}
const RESULT_ALIAS_INDEX = new Map();
for (const column of exports.RESULT_COLUMNS) {
    for (const alias of [column.header, ...column.aliases])
        RESULT_ALIAS_INDEX.set(normalizeHeader(alias), column.field);
}
exports.IMPORT_FIELDS = exports.IMPORT_COLUMNS.map((column) => column.field);
function sanitizeColumnMapping(raw) {
    const entries = Object.entries(raw).filter(([field, header]) => exports.IMPORT_FIELDS.includes(field) && typeof header === 'string' && header.trim());
    const byHeader = new Map();
    for (const [field, header] of entries) {
        const key = normalizeHeader(header);
        byHeader.set(key, [...(byHeader.get(key) ?? []), field]);
    }
    const mapping = {};
    const conflicts = [];
    for (const [field, header] of entries) {
        let fields = byHeader.get(normalizeHeader(header));
        if (fields.length > 1 && fields.includes('savedAddressLabel') && fields.some((f) => f === 'receiverAddress' || f === 'receiverName')) {
            if (field === 'savedAddressLabel')
                continue;
            fields = fields.filter((f) => f !== 'savedAddressLabel');
        }
        if (fields.length > 1) {
            const message = `Cột "${header}" đang được ghép cho nhiều trường: ${fields.map((f) => FIELD_LABELS[f]).join(', ')}.`;
            if (!conflicts.includes(message))
                conflicts.push(message);
            continue;
        }
        mapping[field] = header;
    }
    return { mapping, conflicts };
}
function matchHeaders(row, mapping) {
    const columns = {};
    const ignoredHeaders = [];
    const duplicateFields = [];
    let resultOrderCodeColumn = null;
    const mapped = mapping
        ? new Map(Object.entries(mapping)
            .filter(([field, header]) => exports.IMPORT_FIELDS.includes(field) && typeof header === 'string' && header.trim())
            .map(([field, header]) => [normalizeHeader(header), field]))
        : null;
    row.forEach((cell, index) => {
        const raw = cellToString(cell);
        if (!raw)
            return;
        const key = normalizeHeader(raw);
        const field = mapped ? mapped.get(key) : IMPORT_ALIAS_INDEX.get(key);
        if (field) {
            if (columns[field] !== undefined)
                duplicateFields.push(field);
            else
                columns[field] = index;
            return;
        }
        const resultField = RESULT_ALIAS_INDEX.get(key);
        if (resultField) {
            if (resultField === 'resultOrderCode')
                resultOrderCodeColumn = index;
            return;
        }
        ignoredHeaders.push(raw);
    });
    return { columns, resultOrderCodeColumn, ignoredHeaders, duplicateFields };
}
function isEmptyRow(row) {
    return !row || row.every((cell) => cellToString(cell) === '');
}
function isExampleRow(reference) {
    return foldVietnamese(reference).startsWith('vi du');
}
function linePrefix(order, line) {
    return order.lines.length > 1 ? `Dòng ${line}: ` : '';
}
const hasValue = (value) => value !== undefined && value !== null && value !== '';
function packageDefaultCovers(pkg, field) {
    if (!pkg)
        return false;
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
const PACKAGE_FIELDS = ['itemName', 'quantity', 'weight', 'length', 'width', 'height'];
function describePackageDefaults(pkg, parts) {
    const text = [];
    if (parts.includes('quantity'))
        text.push(`${pkg.quantity} kiện`);
    if (parts.includes('dimensions'))
        text.push(`${pkg.lengthCm}×${pkg.widthCm}×${pkg.heightCm} cm`);
    if (parts.includes('weight'))
        text.push(`${String(pkg.weightKg).replace('.', ',')} kg mỗi kiện`);
    if (parts.includes('itemName'))
        text.push(`tên hàng "${pkg.itemName}"`);
    return text.join(', ');
}
function applyPackageDefaults(row, pkg) {
    if (!pkg)
        return { row, parts: [] };
    const values = { ...row.values };
    const blank = (field) => !(values[field] ?? '').trim();
    const parts = [];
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
    if (packageDefaultCovers(pkg, 'length') && blank('length') && blank('width') && blank('height') && blank('dimensions')) {
        values.length = String(pkg.lengthCm);
        values.width = String(pkg.widthCm);
        values.height = String(pkg.heightCm);
        parts.push('dimensions');
    }
    return { row: parts.length ? { line: row.line, values } : row, parts };
}
function parseImportRows(rows, options = {}) {
    const notices = [];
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
    const fileErrors = [];
    const viaAddressBook = header.columns.savedAddressLabel !== undefined || (options.savedAddresses?.length ?? 0) > 0;
    const viaDimensions = header.columns.dimensions !== undefined;
    const missing = exports.IMPORT_COLUMNS.filter((column) => column.required &&
        header.columns[column.field] === undefined &&
        !(column.field === 'paymentMethod' && options.defaults?.paymentMethod) &&
        !packageDefaultCovers(options.defaults?.package, column.field) &&
        !(viaAddressBook && ['receiverName', 'receiverPhone', 'receiverAddress'].includes(column.field)) &&
        !(viaDimensions && ['length', 'width', 'height'].includes(column.field)));
    if (missing.length > 0) {
        fileErrors.push(`File thiếu cột bắt buộc: ${missing.map((column) => `"${column.header.replace(' *', '')}"`).join(', ')}.`);
    }
    const missingPackageFields = [
        ...new Set(missing
            .filter((column) => PACKAGE_FIELDS.includes(column.field))
            .map((column) => (['length', 'width', 'height'].includes(column.field) ? 'Kích thước' : FIELD_LABELS[column.field]))),
    ];
    if (header.duplicateFields.length > 0) {
        fileErrors.push(`File có cột bị lặp: ${[...new Set(header.duplicateFields)].map((field) => `"${FIELD_LABELS[field]}"`).join(', ')}.`);
    }
    if (header.ignoredHeaders.length > 0) {
        notices.push(`Bỏ qua cột không dùng tới: ${header.ignoredHeaders.map((name) => `"${name}"`).join(', ')}.`);
    }
    const read = (row, field) => {
        const index = header.columns[field];
        return index === undefined ? '' : cellToString(row[index]);
    };
    const dataRows = [];
    const exampleLines = [];
    const alreadyCreated = [];
    for (let index = headerIndex + 1; index < rows.length; index += 1) {
        const row = rows[index] ?? [];
        if (isEmptyRow(row))
            continue;
        const line = index + 1;
        const values = {};
        for (const column of exports.IMPORT_COLUMNS)
            values[column.field] = read(row, column.field);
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
    if (dataRows.length > exports.MAX_IMPORT_ROWS) {
        fileErrors.push(`File có ${dataRows.length} dòng dữ liệu, vượt giới hạn ${exports.MAX_IMPORT_ROWS} dòng mỗi lần nhập. Hãy chia thành nhiều file.`);
    }
    if (fileErrors.length > 0) {
        return { orders: [], fileErrors, notices, dataRowCount: dataRows.length, missingPackageFields };
    }
    const groups = [];
    const byReference = new Map();
    for (const row of dataRows) {
        const reference = (row.values.reference ?? '').toUpperCase();
        if (reference && byReference.has(reference)) {
            groups[byReference.get(reference)].push(row);
        }
        else {
            if (reference)
                byReference.set(reference, groups.length);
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
function sameOrderValue(field, first, other) {
    if (field === 'receiverPhone') {
        return (normalizeVietnamesePhone(first) ?? first) === (normalizeVietnamesePhone(other) ?? other);
    }
    if (field === 'paymentMethod')
        return parsePaymentMethod(first) === parsePaymentMethod(other);
    if (field === 'serviceType')
        return parseServiceType(first) === parseServiceType(other);
    return foldVietnamese(first) === foldVietnamese(other);
}
function buildDraftOrder(group, savedAddresses, defaults = {}) {
    const first = group[0];
    const value = (field) => first.values[field] ?? '';
    const order = {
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
    const error = (message) => order.errors.push(message);
    for (const row of group.slice(1)) {
        for (const field of ORDER_LEVEL_FIELDS) {
            const other = row.values[field] ?? '';
            if (other && !sameOrderValue(field, value(field), other)) {
                error(`Dòng ${row.line}: ${FIELD_LABELS[field]} khác dòng ${first.line} dù cùng mã tham chiếu "${order.reference}". Để trống hoặc ghi giống dòng ${first.line}.`);
            }
        }
    }
    if (group.length > exports.MAX_ITEMS_PER_ORDER) {
        error(`Mã tham chiếu "${order.reference}" có ${group.length} dòng, tối đa ${exports.MAX_ITEMS_PER_ORDER} loại hàng mỗi đơn.`);
    }
    const implicit = value('savedAddressLabel')
        ? undefined
        : ['receiverAddress', 'receiverName']
            .map((field) => ({ field, text: value(field) }))
            .find(({ text }) => text && savedAddresses.some((address) => address.label && foldVietnamese(address.label) === foldVietnamese(text)));
    if (implicit) {
        order.warnings.push(`Nhận ra "${implicit.text}" là tên gợi nhớ trong sổ địa chỉ — dùng tên, SĐT và vị trí đã lưu.`);
        if (implicit.field === 'receiverAddress')
            order.receiverAddress = '';
        if (implicit.field === 'receiverName')
            order.receiverName = '';
    }
    const label = value('savedAddressLabel') || implicit?.text || '';
    const latRaw = value('latitude');
    const lngRaw = value('longitude');
    let saved;
    if (label) {
        const wanted = foldVietnamese(label);
        saved = savedAddresses.find((address) => address.label && foldVietnamese(address.label) === wanted);
        if (!saved) {
            const similar = aliasCandidates(label, savedAddresses).map((address) => `"${address.label}"`);
            error(`Không tìm thấy "${label}" trong sổ địa chỉ của doanh nghiệp${similar.length ? ` (gần giống: ${similar.join(', ')})` : ''}.`);
        }
        else {
            order.receiverLabel = saved.label ?? '';
            if (!order.receiverName)
                order.receiverName = saved.recipientName;
            if (!order.receiverPhone)
                order.receiverPhone = saved.recipientPhone;
            const conflicting = !!order.receiverAddress && foldVietnamese(order.receiverAddress) !== foldVietnamese(saved.address);
            if (!order.receiverAddress)
                order.receiverAddress = saved.address;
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
        }
        else if (!lat.ok || !lng.ok || lat.value === null || lng.value === null) {
            error('Vĩ độ/Kinh độ phải là số, VD 10.7741 và 106.7009.');
        }
        else if (!isWithinVietnam(lat.value, lng.value)) {
            error(isWithinVietnam(lng.value, lat.value)
                ? 'Vĩ độ và Kinh độ có vẻ bị đảo cột (Vĩ độ ~8–24, Kinh độ ~102–110).'
                : 'Toạ độ nằm ngoài lãnh thổ Việt Nam.');
        }
        else if (saved) {
            order.warnings.push(`Dùng vị trí đã lưu của "${saved.label}" trong sổ địa chỉ, bỏ qua Vĩ độ/Kinh độ trong file.`);
        }
        else {
            order.location = { status: 'OK', source: 'FILE', lat: lat.value, lng: lng.value };
        }
    }
    if (!order.receiverName) {
        error('Thiếu tên người nhận.');
    }
    else if (order.receiverName.length < 2 || order.receiverName.length > 100) {
        error('Tên người nhận phải từ 2 đến 100 ký tự.');
    }
    if (!order.receiverPhone) {
        error('Thiếu SĐT người nhận.');
    }
    else {
        const phone = normalizeVietnamesePhone(order.receiverPhone);
        if (!phone) {
            error(`SĐT người nhận "${order.receiverPhone}" không hợp lệ — cần số di động 10 số (VD 0912345678) hoặc số bàn 11 số bắt đầu bằng 02.`);
        }
        else {
            order.receiverPhone = phone;
        }
    }
    if (!order.receiverAddress) {
        error('Thiếu địa chỉ giao hàng.');
    }
    else if (order.receiverAddress.length > exports.MAX_ADDRESS_LENGTH) {
        error(`Địa chỉ giao hàng dài quá ${exports.MAX_ADDRESS_LENGTH} ký tự.`);
    }
    const paymentRaw = value('paymentMethod') || defaults.paymentMethod || '';
    if (!paymentRaw) {
        error('Thiếu cách thanh toán phí ship (COD hoặc VÍ).');
    }
    else {
        order.paymentMethod = parsePaymentMethod(paymentRaw);
        if (!order.paymentMethod)
            error(`Thanh toán phí ship "${paymentRaw}" không hợp lệ — chỉ nhận COD hoặc VÍ.`);
    }
    const serviceRaw = value('serviceType') || defaults.serviceType || '';
    const service = parseServiceType(serviceRaw);
    if (service)
        order.serviceType = service;
    else
        error(`Dịch vụ "${serviceRaw}" không hợp lệ — chỉ nhận Tiêu chuẩn hoặc Hỏa tốc.`);
    if (order.note.length > exports.MAX_NOTE_LENGTH)
        error(`Ghi chú dài quá ${exports.MAX_NOTE_LENGTH} ký tự.`);
    for (const source of group) {
        const { row, parts } = applyPackageDefaults(source, defaults.package);
        const item = parseItem(row, order, error);
        if (!parts.length) {
            if (item)
                order.items.push(item);
            continue;
        }
        order.warnings.push(`${linePrefix(order, row.line)}Lấy theo quy cách chung: ${describePackageDefaults(defaults.package, parts)}.`);
        if (item)
            order.items.push({ ...item, defaulted: parts });
    }
    return order;
}
function splitDimensions(raw) {
    const match = /^(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(cm)?$/i.exec(raw.trim());
    if (!match)
        return null;
    const [length, width, height] = match.slice(1, 4).map((part) => Math.ceil(Number(part.replace(',', '.'))));
    return length >= 1 && width >= 1 && height >= 1 ? { length, width, height } : null;
}
function parseItem(row, order, error) {
    const prefix = linePrefix(order, row.line);
    const get = (field) => row.values[field] ?? '';
    let valid = true;
    const fail = (message) => {
        valid = false;
        error(`${prefix}${message}`);
    };
    const itemName = get('itemName');
    if (!itemName)
        fail('Thiếu tên hàng.');
    else if (itemName.length > 100)
        fail('Tên hàng dài quá 100 ký tự.');
    const quantity = parseDecimal(get('quantity'));
    if (!quantity.ok || quantity.value === null)
        fail('Số kiện phải là số nguyên từ 1.');
    else if (!Number.isInteger(quantity.value) || quantity.value < 1)
        fail('Số kiện phải là số nguyên từ 1.');
    else if (quantity.value > exports.MAX_QUANTITY_PER_ITEM)
        fail(`Số kiện tối đa ${exports.MAX_QUANTITY_PER_ITEM} mỗi dòng.`);
    const weight = parseDecimal(get('weight'));
    if (!weight.ok || weight.value === null)
        fail('Cân nặng mỗi kiện phải là số (kg), VD 2,5.');
    else if (weight.value < 0.1)
        fail('Cân nặng mỗi kiện tối thiểu 0,1 kg.');
    const dimensions = { length: 0, width: 0, height: 0 };
    const combined = splitDimensions(get('dimensions'));
    if (get('dimensions') && !combined && !(get('length') && get('width') && get('height'))) {
        fail(`Kích thước "${get('dimensions')}" không đọc được — ghi dạng Dài x Rộng x Cao, VD 40x30x30.`);
    }
    for (const field of ['length', 'width', 'height']) {
        const parsed = get(field) ? parseDecimal(get(field)) : combined ? { ok: true, value: combined[field] } : parseDecimal('');
        if (!parsed.ok || parsed.value === null || !Number.isInteger(parsed.value) || parsed.value < 1) {
            fail(`${FIELD_LABELS[field]} phải là số nguyên (cm) từ 1.`);
        }
        else {
            dimensions[field] = parsed.value;
        }
    }
    const declared = parseMoney(get('declaredValue'));
    if (!declared.ok)
        fail(`Giá trị khai báo "${get('declaredValue')}" không hợp lệ — ghi số tiền nguyên, VD 150000.`);
    const fragile = parseYesNo(get('fragile'));
    if (fragile === null)
        fail(`Hàng dễ vỡ "${get('fragile')}" không hợp lệ — ghi Có hoặc Không.`);
    if (!valid)
        return null;
    return {
        line: row.line,
        itemName,
        quantity: quantity.ok && quantity.value !== null ? quantity.value : 0,
        weight: weight.ok && weight.value !== null ? weight.value : 0,
        ...dimensions,
        declaredValue: declared.ok && declared.value !== null ? declared.value : 0,
        isFragile: fragile === true,
    };
}
function flagDuplicateOrders(orders) {
    const seen = new Map();
    for (const order of orders) {
        if (order.errors.length > 0)
            continue;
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
        }
        else {
            seen.set(signature, order);
        }
    }
}
function orderPackageSummary(order) {
    return order.items.reduce((sum, item) => ({
        packageCount: sum.packageCount + item.quantity,
        totalWeightKg: sum.totalWeightKg + item.weight * item.quantity,
        declaredTotal: sum.declaredTotal + item.declaredValue * item.quantity,
    }), { packageCount: 0, totalWeightKg: 0, declaredTotal: 0 });
}
function buildQuotePayload(order, location, pickup, enterpriseId) {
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
function buildCreatePayload(params) {
    const { order, location, pickup, sender } = params;
    return {
        customerId: params.customerId,
        enterpriseId: params.enterpriseId,
        paymentMethod: order.paymentMethod,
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
            receiverAddress: order.receiverAddress,
            receiverLat: location.lat,
            receiverLng: location.lng,
        },
    };
}
function templateHeaderRow() {
    return exports.IMPORT_COLUMNS.map((column) => column.header);
}
function buildResultTable(orders, resultFor) {
    const header = [...templateHeaderRow(), ...exports.RESULT_COLUMNS.map((column) => column.header)];
    const rows = [];
    for (const order of orders) {
        const result = resultFor(order.id);
        for (const source of order.sourceRows) {
            rows.push({
                line: source.line,
                cells: [
                    ...exports.IMPORT_COLUMNS.map((column) => source.values[column.field] ?? ''),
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
