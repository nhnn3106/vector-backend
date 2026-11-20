import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { getMetadataArgsStorage } from 'typeorm';

// Snapshot ánh xạ ORM: khoá mọi thay đổi vô tình ở decorator của entity.
// KHÔNG chạy `jest -u` trừ khi chủ ý đổi ánh xạ (kèm migration).

function findEntityFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...findEntityFiles(full));
    else if (name.endsWith('.entity.ts')) out.push(full);
  }
  return out;
}

const srcRoot = join(__dirname, '..');
const entityClasses = new Set<Function>();
for (const file of findEntityFiles(srcRoot)) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(file) as Record<string, unknown>;
  for (const value of Object.values(mod)) {
    if (typeof value === 'function') entityClasses.add(value);
  }
}

function nameOf(target: unknown): string {
  return typeof target === 'function' ? (target as Function).name : String(target);
}

function norm(value: unknown, depth = 0): unknown {
  if (value === undefined) return '[undefined]';
  if (value === null) return null;
  if (typeof value === 'function') {
    return `[function ${(value as Function).name || 'anonymous'}]`;
  }
  if (typeof value !== 'object') return value;
  if (depth > 6) return '[deep]';
  if (Array.isArray(value)) return value.map((v) => norm(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as object).sort()) {
    out[key] = norm((value as Record<string, unknown>)[key], depth + 1);
  }
  return out;
}

function resolveType(type: unknown): unknown {
  if (typeof type !== 'function') return norm(type);
  const fn = type as Function;
  // `() => Class` (quan hệ) hoặc constructor (String, Number, ...)
  if (fn.prototype === undefined) {
    try {
      return `() => ${nameOf((fn as () => unknown)())}`;
    } catch {
      return '[function]';
    }
  }
  return fn.name;
}

function describeArg(arg: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(arg).sort()) {
    const value = arg[key];
    if (key === 'target') out[key] = nameOf(value);
    else if (key === 'type' || key === 'inverseSide')
      out[key] = key === 'type' ? resolveType(value) : norm(value);
    else if (key === 'options') {
      const o = norm(value) as Record<string, unknown>;
      out[key] = o;
    } else out[key] = norm(value);
  }
  return out;
}

function pick(list: object[]): Record<string, unknown>[] {
  return list
    .filter((a) => entityClasses.has((a as { target: Function }).target))
    .map((a) => describeArg(a as Record<string, unknown>))
    .sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
}

describe('ORM mapping snapshot', () => {
  it('khớp ánh xạ entity đã chốt', () => {
    const s = getMetadataArgsStorage();
    const snapshot = {
      tables: pick(s.tables),
      columns: pick(s.columns),
      relations: pick(s.relations),
      joinColumns: pick(s.joinColumns),
      joinTables: pick(s.joinTables),
      indices: pick(s.indices),
      uniques: pick(s.uniques),
      checks: pick(s.checks),
      generations: pick(s.generations),
    };
    expect(snapshot.tables.length).toBeGreaterThan(10);
    expect(snapshot).toMatchSnapshot();
  });
});
