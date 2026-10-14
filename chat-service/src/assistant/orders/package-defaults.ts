import { foldVietnamese, MAX_QUANTITY_PER_ITEM, PackageDefaults } from './order-import';

/**
 * Quy cách kiện chung (OBS-7, PLAN_TroLyAI_FileThieuCot.md giai đoạn 1): file
 * thiếu cột Số kiện / Kích thước / Cân nặng / Tên hàng thì người dùng nói một
 * lần trong chat, server bù cho các dòng thiếu. Sai quy cách là báo giá và
 * điều phối sai xe, nên server không tin model: mặc định phải hợp lệ như ô
 * trong file, và mỗi con số phải xuất hiện trong lời người dùng (model không
 * được tự đặt "giá trị phổ biến" hay suy từ tên hàng) — cùng hướng với
 * wallet/vnd-amount.ts cho số tiền.
 */

const NUMBER_FIELDS = ['quantity', 'weightKg', 'lengthCm', 'widthCm', 'heightCm'] as const;

const toNumber = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : NaN;
};

/** Lấy đúng các trường quy cách từ tham số tool; bỏ mọi trường khác (giá trị hàng/COD không bao giờ được áp chung). */
export function packageDefaultsOf(raw: unknown): PackageDefaults | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const input = raw as Record<string, unknown>;
  const pkg: PackageDefaults = {};
  for (const field of NUMBER_FIELDS) {
    const value = toNumber(input[field]);
    if (value !== undefined) pkg[field] = value;
  }
  if (typeof input.itemName === 'string' && input.itemName.trim()) pkg.itemName = input.itemName.trim();
  return Object.keys(pkg).length ? pkg : undefined;
}

/** Kiểm như ô trong file (parseItem): sai thì trả lỗi cho model, không soạn thẻ. */
export function packageDefaultProblems(pkg: PackageDefaults): string[] {
  const problems: string[] = [];
  if (pkg.quantity !== undefined && (!Number.isInteger(pkg.quantity) || pkg.quantity < 1 || pkg.quantity > MAX_QUANTITY_PER_ITEM)) {
    problems.push(`Số kiện chung phải là số nguyên 1–${MAX_QUANTITY_PER_ITEM}.`);
  }
  if (pkg.weightKg !== undefined && (!Number.isFinite(pkg.weightKg) || pkg.weightKg < 0.1)) {
    problems.push('Cân nặng mỗi kiện chung tối thiểu 0,1 kg.');
  }
  const dimensions = [pkg.lengthCm, pkg.widthCm, pkg.heightCm];
  const given = dimensions.filter((value) => value !== undefined);
  if (given.length > 0 && given.length < 3) {
    problems.push('Kích thước chung phải đủ Dài × Rộng × Cao (cm).');
  } else if (given.some((value) => !Number.isInteger(value) || (value as number) < 1)) {
    problems.push('Dài/Rộng/Cao chung phải là số nguyên (cm) từ 1.');
  }
  if (pkg.itemName !== undefined && pkg.itemName.length > 100) problems.push('Tên hàng chung dài quá 100 ký tự.');
  return problems;
}

const WORD_NUMBERS: Record<string, number> = {
  mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10,
};

/** Mọi con số người dùng đã gõ: "20x15x10cm" → 20, 15, 10; "1,5kg" → 1.5; "một kiện" → 1. */
export function numbersMentioned(texts: string[]): Set<number> {
  const found = new Set<number>();
  for (const text of texts) {
    const folded = foldVietnamese(text ?? '');
    for (const match of folded.matchAll(/\d+(?:[.,]\d+)?/g)) {
      found.add(Number(match[0].replace(',', '.')));
    }
    for (const word of folded.split(/[^a-z]+/)) {
      if (WORD_NUMBERS[word] !== undefined) found.add(WORD_NUMBERS[word]);
    }
  }
  return found;
}

const LABELS: Record<(typeof NUMBER_FIELDS)[number], string> = {
  quantity: 'số kiện',
  weightKg: 'cân nặng',
  lengthCm: 'chiều dài',
  widthCm: 'chiều rộng',
  heightCm: 'chiều cao',
};

/**
 * Các giá trị quy cách KHÔNG thấy trong lời người dùng của hội thoại này. Cân
 * nặng nhận cả khi người dùng nói theo gam ("500g" → 0,5 kg); tên hàng phải có
 * nguyên văn (không dấu, không phân biệt hoa thường).
 */
export function unconfirmedPackageValues(pkg: PackageDefaults, userTexts: string[]): string[] {
  const numbers = numbersMentioned(userTexts);
  const said = (value: number) => numbers.has(value);
  const unconfirmed: string[] = [];
  for (const field of NUMBER_FIELDS) {
    const value = pkg[field];
    if (value === undefined) continue;
    const ok = said(value) || (field === 'weightKg' && said(Math.round(value * 1000)));
    if (!ok) unconfirmed.push(`${LABELS[field]} ${value}`);
  }
  if (pkg.itemName) {
    const wanted = foldVietnamese(pkg.itemName);
    if (!userTexts.some((text) => foldVietnamese(text ?? '').includes(wanted))) unconfirmed.push(`tên hàng "${pkg.itemName}"`);
  }
  return unconfirmed;
}

/**
 * Chỉ giữ các giá trị người dùng đã nói. Model hay điền thêm trường file vốn
 * đã có cột (cân nặng, tên hàng...) — bỏ riêng các trường đó thay vì chặn cả
 * thẻ. Trường bị bỏ mà file lại thiếu cột thì parseImportRows vẫn báo thiếu
 * cột như cũ và AI phải hỏi lại, nên giá trị chưa nói không bao giờ được áp.
 */
export function confirmedPackageDefaults(
  pkg: PackageDefaults,
  userTexts: string[],
): { pkg: PackageDefaults | undefined; dropped: string[] } {
  const kept: PackageDefaults = {};
  const dropped: string[] = [];
  for (const field of NUMBER_FIELDS) {
    if (pkg[field] === undefined) continue;
    const [problem] = unconfirmedPackageValues({ [field]: pkg[field] }, userTexts);
    if (problem) dropped.push(problem);
    else kept[field] = pkg[field];
  }
  // Kích thước là một bộ: thiếu một chiều đã nói thì bỏ cả bộ.
  if (kept.lengthCm === undefined || kept.widthCm === undefined || kept.heightCm === undefined) {
    delete kept.lengthCm;
    delete kept.widthCm;
    delete kept.heightCm;
  }
  if (pkg.itemName) {
    const [problem] = unconfirmedPackageValues({ itemName: pkg.itemName }, userTexts);
    if (problem) dropped.push(problem);
    else kept.itemName = pkg.itemName;
  }
  return { pkg: Object.keys(kept).length ? kept : undefined, dropped };
}
