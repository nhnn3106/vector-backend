import {
  bucketDemand,
  cellIndex,
  levelOf,
  scoreCells,
} from './demand-grid.util';

describe('demand-grid util', () => {
  it('buckets points in the same ~1km cell together and sums weights', () => {
    const buckets = bucketDemand([
      { lat: 10.7761, lng: 106.7001, weight: 1 },
      { lat: 10.7769, lng: 106.7009, weight: 2 },
      { lat: 10.8501, lng: 106.7001, weight: 1 },
    ]);
    expect(buckets).toHaveLength(2);
    const hot = buckets.find((b) => b.orders === 2)!;
    expect(hot.weighted).toBe(3);
  });

  it('ignores non-finite coordinates', () => {
    expect(bucketDemand([{ lat: NaN, lng: 1, weight: 1 }])).toEqual([]);
  });

  it('drops cells below the privacy threshold', () => {
    const buckets = bucketDemand([{ lat: 10.77, lng: 106.7, weight: 1 }]);
    expect(scoreCells(buckets, [], 2)).toEqual([]);
  });

  it('lowers the score when more drivers are already in the cell', () => {
    const points = [
      { lat: 10.7701, lng: 106.7001, weight: 1 },
      { lat: 10.7702, lng: 106.7002, weight: 1 },
      { lat: 10.8701, lng: 106.8001, weight: 1 },
      { lat: 10.8702, lng: 106.8002, weight: 1 },
    ];
    const drivers = [
      { lat: 10.7703, lng: 106.7003 },
      { lat: 10.7704, lng: 106.7004 },
    ];
    const cells = scoreCells(bucketDemand(points), drivers, 2);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toMatchObject({
      orders: 2,
      drivers: 0,
      score: 1,
      level: 'HIGH',
    });
    expect(cells[1]).toMatchObject({ orders: 2, drivers: 2, level: 'MEDIUM' });
    expect(cells[1].score).toBeCloseTo(1 / 3, 2);
  });

  it('places the cell center inside the source cell', () => {
    const [iLat, iLng] = cellIndex(10.7761, 106.7001);
    const [cLat, cLng] = cellIndex(
      scoreCells(
        bucketDemand([
          { lat: 10.7761, lng: 106.7001, weight: 1 },
          { lat: 10.7762, lng: 106.7002, weight: 1 },
        ]),
        [],
        2,
      )[0].lat,
      scoreCells(
        bucketDemand([
          { lat: 10.7761, lng: 106.7001, weight: 1 },
          { lat: 10.7762, lng: 106.7002, weight: 1 },
        ]),
        [],
        2,
      )[0].lng,
    );
    expect([cLat, cLng]).toEqual([iLat, iLng]);
  });

  it('maps score to level', () => {
    expect(levelOf(0.1)).toBe('LOW');
    expect(levelOf(0.4)).toBe('MEDIUM');
    expect(levelOf(0.9)).toBe('HIGH');
  });
});
