import { foldVietnamese } from '../orders/order-import';

/**
 * Đọc số tiền người dùng gõ kiểu tiếng Việt: "200k", "200 nghìn", "2 triệu",
 * "1tr5", "2 triệu rưỡi", "1,5 triệu", "1.500.000đ". Quy đổi đơn vị ở server
 * thay vì để LLM tự đổi (đã gặp AI hiểu "200 nghìn" thành 2.000.000).
 * Trả null khi không chắc (không có số, hoặc số trần dưới 1.000 không đơn vị).
 */

const UNITS: Record<string, number> = {
  ty: 1e9,
  trieu: 1e6,
  tr: 1e6,
  cu: 1e6,
  m: 1e6,
  nghin: 1e3,
  ngan: 1e3,
  k: 1e3,
  dong: 1,
  vnd: 1,
  d: 1,
};

// Đơn vị dài đặt trước đơn vị ngắn trùng đầu (trieu trước tr, dong trước d).
const AMOUNT_PATTERN = /(\d+(?:[.,]\d+)*)\s*(trieu|tr|ty|cu|nghin|ngan|dong|vnd|k|m|d)?\s*(ruoi|\d{1,3})?/;

export function parseVndAmount(text: string): number | null {
  // "1 500 000" → "1500000" (khoảng trắng làm dấu phân cách hàng nghìn).
  const folded = foldVietnamese(text).replace(/(\d)\s(?=\d{3}(?:\D|$))/g, '$1');
  const match = folded.match(AMOUNT_PATTERN);
  if (!match) return null;
  const [, numberText, unitText, tail] = match;
  const unit = unitText ? UNITS[unitText] : 1;

  // "1,5 triệu" là số thập phân; "1.500.000" là dấu phân cách hàng nghìn.
  const value =
    unit > 1 && /^\d+[.,]\d{1,2}$/.test(numberText)
      ? Number(numberText.replace(',', '.'))
      : Number(numberText.replace(/[.,]/g, ''));
  if (!Number.isFinite(value)) return null;

  let amount = value * unit;
  if (tail && unit >= 1e3) {
    // "2 triệu rưỡi" = 2,5 triệu; "1tr5" = 1,5 triệu; "1tr500" = 1,5 triệu.
    amount += tail === 'ruoi' ? unit / 2 : (Number(tail) * unit) / 10 ** tail.length;
  }
  if (!unitText && amount < 1_000) return null;
  return Math.round(amount);
}
