import readXlsxFile from 'read-excel-file/node';

/**
 * Đọc/ghi file bảng (.xlsx / .csv) cho trợ lý AI. Chuyển từ
 * bulk-order-import-files.ts của web cũ, bỏ phần riêng của file mẫu đơn hàng:
 * kết quả là các sheet dạng bảng chuỗi để mọi tool dùng chung.
 */

export const MAX_TABLE_FILE_BYTES = 2 * 1024 * 1024;
/** Đủ cho file đơn hàng (200 dòng) lẫn các bảng tra cứu thông thường; quá thì cắt và báo. */
export const MAX_TABLE_ROWS = 5_000;
export const MAX_TABLE_COLUMNS = 60;
const MAX_CELL_LENGTH = 1_000;

export type TableSheet = { name: string; rows: string[][]; truncated?: boolean };

export class TableFileError extends Error {}

const BOM = '﻿';

/**
 * Giải mã CSV: ưu tiên UTF-8 (có/không BOM); không hợp lệ thì đọc theo
 * windows-1258 — bảng mã mặc định khi Excel tiếng Việt lưu "CSV (Comma delimited)".
 */
export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'windows-1258' } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: text.replace(/^﻿/, '').normalize('NFC'), encoding: 'utf-8' };
  } catch {
    const text = new TextDecoder('windows-1258').decode(bytes);
    return { text: text.normalize('NFC'), encoding: 'windows-1258' };
  }
}

/** Đoán dấu phân cách từ dòng đầu (Excel một số vùng xuất CSV bằng dấu chấm phẩy). */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const counts = [',', ';', '\t'].map((delimiter) => ({ delimiter, count: firstLine.split(delimiter).length - 1 }));
  counts.sort((a, b) => b.count - a.count);
  return counts[0].count > 0 ? counts[0].delimiter : ',';
}

/** CSV theo RFC 4180: ô trong ngoặc kép, "" là một dấu ngoặc kép, xuống dòng trong ô. */
export function parseCsv(input: string, delimiter = detectDelimiter(input)): string[][] {
  const text = input.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  // Chặn CSV injection: ô bắt đầu bằng = @ (hoặc + - không phải số) bị Excel hiểu là công thức.
  const formulaLike = /^[=@\t\r]/.test(text) || (/^[+-]/.test(text) && !/^[+-]?\d+([.,]\d+)?$/.test(text));
  const safe = formulaLike ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV UTF-8 có BOM (Excel đọc đúng tiếng Việt), xuống dòng CRLF. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return BOM + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value).normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, MAX_CELL_LENGTH);
}

/** Bỏ dòng trống cuối, cắt số dòng/cột về giới hạn. */
function normalizeSheet(name: string, raw: unknown[][]): TableSheet {
  const rows = raw.map((row) => (row ?? []).slice(0, MAX_TABLE_COLUMNS).map(cellText));
  while (rows.length && rows[rows.length - 1].every((cell) => !cell)) rows.pop();
  const truncated = rows.length > MAX_TABLE_ROWS;
  return { name, rows: truncated ? rows.slice(0, MAX_TABLE_ROWS) : rows, ...(truncated ? { truncated } : {}) };
}

function extensionOf(fileName: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  return match ? match[1].toLowerCase() : '';
}

export function isTableFileName(fileName: string): boolean {
  return ['xlsx', 'csv', 'txt'].includes(extensionOf(fileName));
}

export async function readTableFile(
  bytes: Buffer,
  fileName: string,
): Promise<{ sheets: TableSheet[]; notices: string[] }> {
  if (bytes.length === 0) throw new TableFileError('File rỗng.');
  if (bytes.length > MAX_TABLE_FILE_BYTES) {
    throw new TableFileError(
      `File nặng ${(bytes.length / 1024 / 1024).toFixed(1)} MB, vượt giới hạn ${MAX_TABLE_FILE_BYTES / 1024 / 1024} MB.`,
    );
  }
  const extension = extensionOf(fileName);
  const notices: string[] = [];

  if (extension === 'xls') {
    throw new TableFileError('File .xls (Excel 97–2003) chưa được hỗ trợ — mở file và lưu lại dưới dạng .xlsx hoặc CSV UTF-8.');
  }
  let sheets: TableSheet[];
  if (extension === 'xlsx') {
    try {
      // Đọc số dưới dạng chuỗi gốc: giữ nguyên chữ số (SĐT, tiền) và tránh sai số dấu phẩy động.
      const raw = await readXlsxFile<string>(bytes, { parseNumber: (value: string) => value });
      sheets = raw.map((sheet) => normalizeSheet(sheet.sheet, sheet.data as unknown[][]));
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'XLS_FILE_NOT_SUPPORTED') {
        throw new TableFileError('Đây là file Excel 97–2003 (.xls) đổi đuôi — hãy lưu lại dưới dạng .xlsx.');
      }
      throw new TableFileError('Không đọc được file Excel. Kiểm tra file không bị hỏng hoặc đặt mật khẩu, rồi lưu lại dưới dạng .xlsx.');
    }
  } else if (extension === 'csv' || extension === 'txt') {
    const { text, encoding } = decodeCsvBytes(new Uint8Array(bytes));
    if (encoding === 'windows-1258') {
      notices.push('File CSV không ở dạng UTF-8 nên đã đọc theo bảng mã Windows tiếng Việt — kiểm tra lại dấu tiếng Việt.');
    }
    sheets = [normalizeSheet('CSV', parseCsv(text))];
  } else {
    throw new TableFileError('Chỉ nhận Excel (.xlsx), CSV, ảnh JPG/PNG/WEBP hoặc PDF.');
  }

  for (const sheet of sheets) {
    if (sheet.truncated) notices.push(`Sheet "${sheet.name}" dài hơn ${MAX_TABLE_ROWS} dòng — chỉ đọc ${MAX_TABLE_ROWS} dòng đầu.`);
  }
  if (sheets.every((sheet) => sheet.rows.length === 0)) throw new TableFileError('File không có dữ liệu.');
  return { sheets, notices };
}
