import { readFileSync } from 'fs';
import { join } from 'path';

/** Mẫu hợp đồng event nằm ở contracts/events/ (gốc repo), dùng chung với test Java. */
export function readContractSample(routingKey: string): Record<string, any> {
  const file = join(
    __dirname,
    '..',
    '..',
    '..',
    'contracts',
    'events',
    `${routingKey}.json`,
  );
  return JSON.parse(readFileSync(file, 'utf8'));
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * So hình dạng: cùng tập tên field và cùng loại giá trị (chuỗi / số / mảng / ...),
 * đệ quy. Trả về danh sách chỗ lệch, rỗng nghĩa là khớp.
 */
export function shapeDiff(
  path: string,
  expected: unknown,
  actual: unknown,
): string[] {
  const expectedKind = kindOf(expected);
  const actualKind = kindOf(actual);
  if (expectedKind !== actualKind) {
    return [`${path}: mẫu là ${expectedKind} nhưng bên phát ra ${actualKind}`];
  }
  const diffs: string[] = [];
  if (expectedKind === 'object') {
    const e = expected as Record<string, unknown>;
    const a = actual as Record<string, unknown>;
    for (const key of Object.keys(e)) {
      if (!(key in a)) diffs.push(`${path}.${key}: có trong mẫu, bên phát không ra`);
      else diffs.push(...shapeDiff(`${path}.${key}`, e[key], a[key]));
    }
    for (const key of Object.keys(a)) {
      if (!(key in e))
        diffs.push(
          `${path}.${key}: bên phát ra field không có trong mẫu (cập nhật contracts/events)`,
        );
    }
  } else if (expectedKind === 'array') {
    const e = expected as unknown[];
    const a = actual as unknown[];
    if (e.length > 0 && a.length > 0)
      diffs.push(...shapeDiff(`${path}[0]`, e[0], a[0]));
  }
  return diffs;
}
