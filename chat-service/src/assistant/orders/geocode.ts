/**
 * Tìm toạ độ cho địa chỉ giao của đơn nháp (Mapbox Geocoding v5 — cùng họ API
 * mà bản đồ ở /dashboard dùng). Chạy ở chat-service để agent biết kết quả;
 * chuyển từ bulk-order-import-geocode.ts của web cũ.
 *
 * Mapbox ở Việt Nam thường chỉ khớp tới tên đường/phường, không tới số nhà,
 * và có lúc khớp nhầm đoạn đường cùng tên ở quận khác. Vì vậy kết quả không
 * đủ chắc chắn bị đánh dấu NEEDS_CONFIRM: đơn đó chỉ được tạo sau khi doanh
 * nghiệp xem lại vị trí trên bản đồ — giá và điều phối tính theo toạ độ này,
 * đoán sai là báo giá sai và tài xế chạy sai chỗ.
 */

import type { ResolvedLocation } from './order-import';

export interface GeocodeFeature {
  center: [number, number];
  place_name: string;
  place_type?: string[];
  relevance?: number;
  properties?: { accuracy?: string };
}

// Giới hạn truy vấn của Mapbox (giống LocationInput).
const MAX_QUERY_LENGTH = 256;
const MAX_QUERY_TOKENS = 20;

const COARSE_TYPES = new Set(['country', 'region', 'postcode', 'district', 'place']);
const PRECISE_ACCURACY = new Set(['rooftop', 'parcel', 'point', 'interpolated']);
const MIN_CONFIDENT_RELEVANCE = 0.8;

export function geocodeQueryProblem(address: string): string | null {
  const query = address.trim();
  const tokens = query.split(/[\s,./#-]+/u).filter(Boolean).length;
  if (query.length > MAX_QUERY_LENGTH || tokens > MAX_QUERY_TOKENS) {
    return `Địa chỉ quá dài để tự tìm vị trí (tối đa ${MAX_QUERY_TOKENS} từ) — hãy chọn vị trí trên bản đồ.`;
  }
  return null;
}

/** Đánh giá độ tin cậy của kết quả geocode → trạng thái vị trí của đơn. */
export function assessGeocodeFeature(feature: GeocodeFeature | null | undefined): ResolvedLocation {
  if (!feature || !Array.isArray(feature.center) || feature.center.length !== 2) {
    return {
      status: 'FAILED',
      source: 'GEOCODE',
      message: 'Không tìm thấy vị trí cho địa chỉ này — chọn vị trí trên bản đồ hoặc điền Vĩ độ/Kinh độ.',
    };
  }
  const [lng, lat] = feature.center;
  const types = feature.place_type ?? [];
  const base = { source: 'GEOCODE' as const, lng, lat, matchedAddress: feature.place_name };

  if (types.length > 0 && types.every((type) => COARSE_TYPES.has(type))) {
    return {
      ...base,
      status: 'FAILED',
      message: 'Địa chỉ chỉ khớp tới cấp quận/tỉnh — cần ghi chi tiết hơn hoặc chọn vị trí trên bản đồ.',
    };
  }

  const precise = types.includes('poi') || PRECISE_ACCURACY.has(feature.properties?.accuracy ?? '');
  if (precise && (feature.relevance ?? 0) >= MIN_CONFIDENT_RELEVANCE) {
    return { ...base, status: 'OK' };
  }
  return {
    ...base,
    status: 'NEEDS_CONFIRM',
    message: 'Chỉ tìm được vị trí gần đúng (theo tên đường/phường) — xem lại trên bản đồ trước khi tạo đơn.',
  };
}

export async function geocodeAddress(
  address: string,
  options: {
    token: string;
    /** Ưu tiên kết quả gần điểm lấy hàng [lng, lat]. */
    proximity?: [number, number];
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<ResolvedLocation> {
  const problem = geocodeQueryProblem(address);
  if (problem) return { status: 'FAILED', source: 'GEOCODE', message: problem };
  if (!options.token) {
    return { status: 'FAILED', source: 'GEOCODE', message: 'Máy chủ thiếu cấu hình bản đồ (MAPBOX_ACCESS_TOKEN) nên không tự tìm được vị trí — hãy chọn vị trí trên bản đồ.' };
  }

  const params = new URLSearchParams({
    access_token: options.token,
    country: 'vn',
    language: 'vi',
    limit: '1',
  });
  if (options.proximity) params.set('proximity', `${options.proximity[0]},${options.proximity[1]}`);
  const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(address.trim())}.json?${params.toString()}`;

  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(url, { signal: options.signal });
  if (!response.ok) {
    return {
      status: 'FAILED',
      source: 'GEOCODE',
      message: response.status === 429
        ? 'Dịch vụ bản đồ đang giới hạn lượt tìm — thử lại sau ít phút.'
        : 'Không tra được vị trí (lỗi dịch vụ bản đồ) — thử lại hoặc chọn vị trí trên bản đồ.',
    };
  }
  const data = await response.json().catch(() => null);
  return assessGeocodeFeature(data?.features?.[0] ?? null);
}

/** Chạy tác vụ bất đồng bộ với số luồng giới hạn, giữ đúng thứ tự kết quả. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}
