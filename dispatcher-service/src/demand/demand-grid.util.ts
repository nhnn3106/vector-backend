export const CELL_SIZE_DEG = 0.01; // ~1.1km

/**
 * Một ô lưới trên bản đồ: số đơn (cung) và số tài xế đang online trong ô.
 * Màu của ô do client suy từ `orders` theo các khoảng `bands` trả kèm.
 */
export type DemandCell = {
  lat: number;
  lng: number;
  orders: number;
  drivers: number;
};

/** Một khoảng số đơn trên chú thích; max = null là khoảng cuối, không giới hạn trên. */
export type DemandBand = { min: number; max: number | null };

export type DemandPoint = { lat: number; lng: number; weight: number };

/** Cận dưới mặc định của các khoảng sau khoảng đầu (khoảng đầu luôn bắt đầu ở minOrders). */
export const DEFAULT_BAND_STARTS = [4, 7, 10];

export const cellIndex = (lat: number, lng: number): [number, number] => [
  Math.floor(lat / CELL_SIZE_DEG),
  Math.floor(lng / CELL_SIZE_DEG),
];

export const cellKey = (iLat: number, iLng: number) => `${iLat}:${iLng}`;

export const cellCenter = (iLat: number, iLng: number) => ({
  lat: Number(((iLat + 0.5) * CELL_SIZE_DEG).toFixed(5)),
  lng: Number(((iLng + 0.5) * CELL_SIZE_DEG).toFixed(5)),
});

/**
 * Dựng dãy khoảng số đơn cho chú thích. Khoảng đầu bắt đầu ở minOrders (ngưỡng
 * riêng tư), các cận còn lại phải lớn hơn và tăng dần; cận không hợp lệ bị bỏ.
 */
export function buildBands(minOrders: number, starts: number[]): DemandBand[] {
  const lowers = [minOrders];
  for (const start of [...starts].sort((a, b) => a - b)) {
    if (Number.isInteger(start) && start > lowers[lowers.length - 1]) {
      lowers.push(start);
    }
  }
  return lowers.map((min, index) => ({
    min,
    max: index + 1 < lowers.length ? lowers[index + 1] - 1 : null,
  }));
}

/** Aggregated demand per cell: raw order count and weighted demand. */
export type DemandBucket = {
  iLat: number;
  iLng: number;
  orders: number;
  weighted: number;
};

export function bucketDemand(points: DemandPoint[]): DemandBucket[] {
  const buckets = new Map<string, DemandBucket>();
  for (const point of points) {
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) continue;
    const [iLat, iLng] = cellIndex(point.lat, point.lng);
    const key = cellKey(iLat, iLng);
    const bucket = buckets.get(key) ?? { iLat, iLng, orders: 0, weighted: 0 };
    bucket.orders += 1;
    bucket.weighted += point.weight;
    buckets.set(key, bucket);
  }
  return [...buckets.values()];
}

/**
 * Ghép số đơn với số tài xế trong từng ô, xếp ô nhiều đơn lên trước.
 * Ô có ít hơn `minOrders` đơn bị bỏ để tài xế không lần ra được một đơn lẻ.
 */
export function buildCells(
  buckets: DemandBucket[],
  driverPoints: { lat: number; lng: number }[],
  minOrders: number,
): DemandCell[] {
  const drivers = new Map<string, number>();
  for (const driver of driverPoints) {
    const [iLat, iLng] = cellIndex(driver.lat, driver.lng);
    const key = cellKey(iLat, iLng);
    drivers.set(key, (drivers.get(key) ?? 0) + 1);
  }

  return buckets
    .filter((bucket) => bucket.orders >= minOrders)
    .map((bucket) => ({
      ...cellCenter(bucket.iLat, bucket.iLng),
      orders: bucket.orders,
      drivers: drivers.get(cellKey(bucket.iLat, bucket.iLng)) ?? 0,
    }))
    .sort((a, b) => b.orders - a.orders);
}
