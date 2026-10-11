import { TableSheet } from './table-file';

/**
 * Truy vấn bảng tổng quát trên file người dùng đính kèm: chọn cột, lọc, gom
 * nhóm + tổng hợp, sắp xếp, phân trang. Đây là "đôi mắt" chung của agent với
 * mọi file — tạo đơn, tổng hợp, đối chiếu... đều đi qua đây thay vì mỗi skill
 * tự đọc file. Kết quả luôn bị giới hạn số dòng để không đẩy cả file lên LLM.
 */

export const MAX_QUERY_ROWS = 50;
const MAX_CELL_CHARS = 200;

export type FilterOp =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'not_contains'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'empty'
  | 'not_empty';
export type AggregateOp = 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';

export interface TableQuery {
  /** Dòng tiêu đề (đánh số từ 1 như Excel); mặc định là dòng không trống đầu tiên. */
  headerRow?: number;
  select?: string[];
  where?: { column: string; op: FilterOp; value?: string | number }[];
  groupBy?: string[];
  aggregates?: { op: AggregateOp; column?: string; as?: string }[];
  sort?: { column: string; desc?: boolean };
  limit?: number;
  offset?: number;
}

export class TableQueryError extends Error {}

/** Bỏ dấu, chữ thường — so tên cột và chuỗi lọc không phân biệt dấu/hoa thường. */
export function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Đọc số kiểu Việt Nam: "1.250.000", "1,5", "150.000 đ", "12,5kg" → số; không phải số → null. */
export function parseLooseNumber(raw: string): number | null {
  const text = fold(raw).replace(/(vnd|đ|d|kg|cm|g)$/u, '').replace(/[\s₫]/g, '');
  if (!text) return null;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(text)) return Number(text.replace(/[.,]/g, ''));
  if (/^-?\d+[.,]\d+$/.test(text)) return Number(text.replace(',', '.'));
  return null;
}

export function detectHeaderRow(rows: string[][]): number {
  const index = rows.findIndex((row) => row.filter((cell) => cell).length >= 2);
  return index < 0 ? 0 : index;
}

/** Tên cột duy nhất cho từng ô tiêu đề (trống → "Cột N", trùng → thêm hậu tố). */
export function headerNames(row: string[], width: number): string[] {
  const seen = new Map<string, number>();
  return Array.from({ length: width }, (_, index) => {
    const base = row[index]?.trim() || `Cột ${index + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base} (${count + 1})` : base;
  });
}

export function tableShape(sheet: TableSheet, headerRow?: number) {
  const headerIndex = headerRow ? Math.max(0, headerRow - 1) : detectHeaderRow(sheet.rows);
  const width = Math.max(0, ...sheet.rows.map((row) => row.length));
  const columns = headerNames(sheet.rows[headerIndex] ?? [], width);
  const dataRows = sheet.rows
    .slice(headerIndex + 1)
    .map((cells, offset) => ({ line: headerIndex + 2 + offset, cells }))
    .filter((row) => row.cells.some((cell) => cell));
  return { headerIndex, columns, dataRows };
}

const clip = (value: string) => (value.length > MAX_CELL_CHARS ? `${value.slice(0, MAX_CELL_CHARS)}…` : value);

export function runTableQuery(sheet: TableSheet, query: TableQuery) {
  const { headerIndex, columns, dataRows } = tableShape(sheet, query.headerRow);
  const foldedColumns = columns.map(fold);
  const columnIndex = (name: string): number => {
    const wanted = fold(name ?? '');
    let index = foldedColumns.indexOf(wanted);
    if (index < 0) index = foldedColumns.findIndex((column) => column.includes(wanted) && wanted.length >= 3);
    if (index < 0) {
      throw new TableQueryError(`Không có cột "${name}". Các cột hiện có: ${columns.join(', ')}.`);
    }
    return index;
  };

  const filters = (query.where ?? []).map((filter) => ({ ...filter, index: columnIndex(filter.column) }));
  const matches = (cells: string[]) =>
    filters.every((filter) => {
      const raw = cells[filter.index] ?? '';
      const value = filter.value === undefined || filter.value === null ? '' : String(filter.value);
      switch (filter.op) {
        case 'empty':
          return !raw;
        case 'not_empty':
          return !!raw;
        case 'eq':
          return fold(raw) === fold(value) || (parseLooseNumber(raw) !== null && parseLooseNumber(raw) === parseLooseNumber(value));
        case 'neq':
          return fold(raw) !== fold(value);
        case 'contains':
          return fold(raw).includes(fold(value));
        case 'not_contains':
          return !fold(raw).includes(fold(value));
        case 'gt':
        case 'gte':
        case 'lt':
        case 'lte': {
          const left = parseLooseNumber(raw);
          const right = parseLooseNumber(value);
          if (left === null || right === null) return false;
          if (filter.op === 'gt') return left > right;
          if (filter.op === 'gte') return left >= right;
          if (filter.op === 'lt') return left < right;
          return left <= right;
        }
        default:
          throw new TableQueryError(`Phép lọc "${filter.op}" không hợp lệ.`);
      }
    });

  const matched = dataRows.filter((row) => matches(row.cells));
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit) || 20), 1), MAX_QUERY_ROWS);
  const offset = Math.max(Math.trunc(Number(query.offset) || 0), 0);

  // Gom nhóm + tổng hợp (không có groupBy mà có aggregates = tổng hợp cả bảng).
  if (query.groupBy?.length || query.aggregates?.length) {
    const groupIndexes = (query.groupBy ?? []).map(columnIndex);
    const aggregates = (query.aggregates?.length ? query.aggregates : [{ op: 'count' as AggregateOp }]).map((aggregate) => ({
      ...aggregate,
      index: aggregate.column ? columnIndex(aggregate.column) : -1,
      name: aggregate.as || (aggregate.column ? `${aggregate.op}(${aggregate.column})` : aggregate.op),
    }));
    const groups = new Map<string, { key: string[]; rows: string[][] }>();
    for (const row of matched) {
      const key = groupIndexes.map((index) => row.cells[index] ?? '');
      const id = JSON.stringify(key.map(fold));
      if (!groups.has(id)) groups.set(id, { key, rows: [] });
      groups.get(id)!.rows.push(row.cells);
    }
    let result = [...groups.values()].map((group) => {
      const entry: Record<string, string | number | null> = {};
      groupIndexes.forEach((index, position) => (entry[columns[index]] = clip(group.key[position])));
      for (const aggregate of aggregates) {
        const values = aggregate.index < 0 ? [] : group.rows.map((cells) => cells[aggregate.index] ?? '');
        const numbers = values.map(parseLooseNumber).filter((value): value is number => value !== null);
        switch (aggregate.op) {
          case 'count':
            entry[aggregate.name] = aggregate.index < 0 ? group.rows.length : values.filter(Boolean).length;
            break;
          case 'count_distinct':
            entry[aggregate.name] = new Set(values.filter(Boolean).map(fold)).size;
            break;
          case 'sum':
            entry[aggregate.name] = numbers.reduce((sum, value) => sum + value, 0);
            break;
          case 'avg':
            entry[aggregate.name] = numbers.length ? Math.round((numbers.reduce((s, v) => s + v, 0) / numbers.length) * 100) / 100 : null;
            break;
          case 'min':
            entry[aggregate.name] = numbers.length ? Math.min(...numbers) : null;
            break;
          case 'max':
            entry[aggregate.name] = numbers.length ? Math.max(...numbers) : null;
            break;
          default:
            throw new TableQueryError(`Phép tổng hợp "${aggregate.op}" không hợp lệ.`);
        }
      }
      return entry;
    });
    if (query.sort?.column) {
      const key = query.sort.column;
      result.sort((a, b) => compareValues(a[key], b[key]) * (query.sort?.desc ? -1 : 1));
    }
    const totalGroups = result.length;
    result = result.slice(offset, offset + limit);
    return { headerRow: headerIndex + 1, columns, totalMatchedRows: matched.length, totalGroups, groups: result };
  }

  let ordered = matched;
  if (query.sort?.column) {
    const index = columnIndex(query.sort.column);
    ordered = [...matched].sort(
      (a, b) => compareValues(a.cells[index] ?? '', b.cells[index] ?? '') * (query.sort?.desc ? -1 : 1),
    );
  }
  const selected = query.select?.length ? query.select.map(columnIndex) : columns.map((_, index) => index);
  const rows = ordered.slice(offset, offset + limit).map((row) => {
    const entry: Record<string, string | number> = { 'Dòng': row.line };
    for (const index of selected) entry[columns[index]] = clip(row.cells[index] ?? '');
    return entry;
  });
  return {
    headerRow: headerIndex + 1,
    columns,
    totalMatchedRows: matched.length,
    returnedRows: rows.length,
    hasMore: offset + rows.length < matched.length,
    rows,
  };
}

function compareValues(a: unknown, b: unknown): number {
  const left = typeof a === 'number' ? a : parseLooseNumber(String(a ?? ''));
  const right = typeof b === 'number' ? b : parseLooseNumber(String(b ?? ''));
  if (left !== null && right !== null) return left - right;
  return fold(String(a ?? '')).localeCompare(fold(String(b ?? '')), 'vi');
}
