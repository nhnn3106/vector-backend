import {
  bucketDemand,
  buildBands,
  buildCells,
  cellIndex,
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
    expect(buildCells(buckets, [], 2)).toEqual([]);
  });

  it('counts drivers per cell and sorts busier cells first', () => {
    const points = [
      { lat: 10.7701, lng: 106.7001, weight: 1 },
      { lat: 10.7702, lng: 106.7002, weight: 1 },
      { lat: 10.8701, lng: 106.8001, weight: 1 },
      { lat: 10.8702, lng: 106.8002, weight: 2 },
      { lat: 10.8703, lng: 106.8003, weight: 1 },
    ];
    const drivers = [
      { lat: 10.7703, lng: 106.7003 },
      { lat: 10.7704, lng: 106.7004 },
    ];
    const cells = buildCells(bucketDemand(points), drivers, 2);
    expect(cells).toEqual([
      { lat: expect.any(Number), lng: expect.any(Number), orders: 3, drivers: 0 },
      { lat: expect.any(Number), lng: expect.any(Number), orders: 2, drivers: 2 },
    ]);
  });

  it('places the cell center inside the source cell', () => {
    const [iLat, iLng] = cellIndex(10.7761, 106.7001);
    const [cLat, cLng] = cellIndex(
      buildCells(
        bucketDemand([
          { lat: 10.7761, lng: 106.7001, weight: 1 },
          { lat: 10.7762, lng: 106.7002, weight: 1 },
        ]),
        [],
        2,
      )[0].lat,
      buildCells(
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

  it('builds contiguous order bands starting at the privacy threshold', () => {
    expect(buildBands(2, [4, 7, 10])).toEqual([
      { min: 2, max: 3 },
      { min: 4, max: 6 },
      { min: 7, max: 9 },
      { min: 10, max: null },
    ]);
  });

  it('drops band starts that are not above the previous bound', () => {
    expect(buildBands(3, [10, 2, 3, NaN, 5])).toEqual([
      { min: 3, max: 4 },
      { min: 5, max: 9 },
      { min: 10, max: null },
    ]);
  });
});
