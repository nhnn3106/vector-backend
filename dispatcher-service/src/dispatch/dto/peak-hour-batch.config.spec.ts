import {
  isWithinWindows,
  parseWindowList,
  readPeakHourBatchConfig,
} from './peak-hour-batch.config';

// 2026-10-25 hh:mm in Asia/Ho_Chi_Minh (UTC+7, no DST).
const vnTime = (hh: number, mm: number) =>
  new Date(Date.UTC(2026, 9, 25, hh - 7, mm));

describe('peak-hour-batch-dispatch config', () => {
  const defaults = readPeakHourBatchConfig({}).config;

  it('defaults to disabled with the two spec windows', () => {
    expect(defaults.enabled).toBe(false);
    expect(defaults.windows).toHaveLength(2);
    expect(defaults.accumulationWindowSeconds).toBe(120);
    expect(defaults.vrpBatchTimeoutMs).toBe(60000);
  });

  it('reads every PEAK_HOUR_BATCH_* env var', () => {
    const { config, error } = readPeakHourBatchConfig({
      PEAK_HOUR_BATCH_ENABLED: 'true',
      PEAK_HOUR_BATCH_WINDOWS: '07:30-09:00',
      PEAK_HOUR_BATCH_ACCUMULATION_SECONDS: '60',
      PEAK_HOUR_BATCH_MIN_ORDERS: '3',
      PEAK_HOUR_BATCH_MAX_ORDERS: '50',
      PEAK_HOUR_BATCH_USE_DEMAND_PRESSURE: 'true',
      PEAK_HOUR_BATCH_DEMAND_THRESHOLD: '4',
      PEAK_HOUR_BATCH_VRP_TIMEOUT_MS: '30000',
    });
    expect(error).toBeUndefined();
    expect(config).toEqual({
      enabled: true,
      windows: [{ startHour: 7, startMinute: 30, endHour: 9, endMinute: 0 }],
      accumulationWindowSeconds: 60,
      minOrdersForBatch: 3,
      maxOrdersPerBatch: 50,
      useDemandPressure: true,
      demandPressureThreshold: 4,
      vrpBatchTimeoutMs: 30000,
    });
  });

  it.each([
    [
      'overlapping windows',
      { PEAK_HOUR_BATCH_WINDOWS: '11:00-13:00,12:30-14:00' },
    ],
    [
      'overlap through midnight',
      { PEAK_HOUR_BATCH_WINDOWS: '22:00-02:00,01:00-03:00' },
    ],
    ['malformed window', { PEAK_HOUR_BATCH_WINDOWS: '11h-13h' }],
    ['out-of-range number', { PEAK_HOUR_BATCH_ACCUMULATION_SECONDS: '5' }],
    ['non-numeric number', { PEAK_HOUR_BATCH_MAX_ORDERS: 'abc' }],
  ])('turns the feature off on %s', (_label, env) => {
    const { config, error } = readPeakHourBatchConfig({
      PEAK_HOUR_BATCH_ENABLED: 'true',
      ...env,
    });
    expect(config.enabled).toBe(false);
    expect(error).toBeDefined();
  });

  it('accepts adjacent windows', () => {
    const { error } = readPeakHourBatchConfig({
      PEAK_HOUR_BATCH_WINDOWS: '11:00-13:00,13:00-14:00',
    });
    expect(error).toBeUndefined();
  });

  it('parses a comma-separated window list', () => {
    expect(parseWindowList(' 11:00-13:00 , 17:00-20:00 ')).toEqual(
      defaults.windows,
    );
  });

  describe('isWithinWindows (Asia/Ho_Chi_Minh)', () => {
    it.each([
      [11, 0, true],
      [12, 59, true],
      [13, 0, false],
      [10, 59, false],
      [17, 30, true],
      [20, 0, false],
      [15, 0, false],
    ])('%i:%i → %s', (hh, mm, expected) => {
      expect(isWithinWindows(vnTime(hh, mm), defaults.windows)).toBe(expected);
    });

    it('uses Vietnam time, not the host clock', () => {
      // 04:30 UTC = 11:30 in Vietnam.
      expect(
        isWithinWindows(new Date('2026-10-25T04:30:00Z'), defaults.windows),
      ).toBe(true);
    });

    it('supports a window past midnight', () => {
      const windows = parseWindowList('22:00-02:00');
      expect(isWithinWindows(vnTime(23, 0), windows)).toBe(true);
      expect(isWithinWindows(vnTime(1, 59), windows)).toBe(true);
      expect(isWithinWindows(vnTime(2, 0), windows)).toBe(false);
    });
  });
});
