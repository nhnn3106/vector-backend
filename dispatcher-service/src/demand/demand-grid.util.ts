export const CELL_SIZE_DEG = 0.01; // ~1.1km

export type DemandLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export type DemandCell = {
  lat: number;
  lng: number;
  orders: number;
  drivers: number;
  score: number;
  level: DemandLevel;
};

export type DemandPoint = { lat: number; lng: number; weight: number };

export const cellIndex = (lat: number, lng: number): [number, number] => [
  Math.floor(lat / CELL_SIZE_DEG),
  Math.floor(lng / CELL_SIZE_DEG),
];

export const cellKey = (iLat: number, iLng: number) => `${iLat}:${iLng}`;

export const cellCenter = (iLat: number, iLng: number) => ({
  lat: Number(((iLat + 0.5) * CELL_SIZE_DEG).toFixed(5)),
  lng: Number(((iLng + 0.5) * CELL_SIZE_DEG).toFixed(5)),
});

export const levelOf = (score: number): DemandLevel =>
  score >= 0.66 ? 'HIGH' : score >= 0.33 ? 'MEDIUM' : 'LOW';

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
 * score = weighted demand / (drivers + 1), normalised against the hottest cell.
 * Cells with fewer than `minOrders` orders are dropped so a single order can
 * never be pinpointed by a driver.
 */
export function scoreCells(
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

  const raw = buckets
    .filter((bucket) => bucket.orders >= minOrders)
    .map((bucket) => {
      const driverCount = drivers.get(cellKey(bucket.iLat, bucket.iLng)) ?? 0;
      return { bucket, driverCount, raw: bucket.weighted / (driverCount + 1) };
    });
  const max = Math.max(0, ...raw.map((entry) => entry.raw));
  if (max === 0) return [];

  return raw
    .map(({ bucket, driverCount, raw: value }) => {
      const score = Number((value / max).toFixed(3));
      return {
        ...cellCenter(bucket.iLat, bucket.iLng),
        orders: bucket.orders,
        drivers: driverCount,
        score,
        level: levelOf(score),
      };
    })
    .sort((a, b) => b.score - a.score);
}
