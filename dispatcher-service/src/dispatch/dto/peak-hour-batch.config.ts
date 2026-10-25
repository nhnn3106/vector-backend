import { z } from 'zod';

export const PEAK_HOUR_TIME_ZONE = 'Asia/Ho_Chi_Minh';

export const PeakHourWindowSchema = z.object({
  startHour: z.number().int().min(0).max(23),
  startMinute: z.number().int().min(0).max(59),
  endHour: z.number().int().min(0).max(23),
  endMinute: z.number().int().min(0).max(59),
});

export type PeakHourWindow = z.infer<typeof PeakHourWindowSchema>;

const DEFAULT_WINDOWS: PeakHourWindow[] = [
  { startHour: 11, startMinute: 0, endHour: 13, endMinute: 0 },
  { startHour: 17, startMinute: 0, endHour: 20, endMinute: 0 },
];

const toMinutes = (hour: number, minute: number) => hour * 60 + minute;

/** Half-open [start, end) minute ranges; a window past midnight becomes two. */
const windowRanges = (w: PeakHourWindow): Array<[number, number]> => {
  const start = toMinutes(w.startHour, w.startMinute);
  const end = toMinutes(w.endHour, w.endMinute);
  return start < end
    ? [[start, end]]
    : [
        [start, 1440],
        [0, end],
      ];
};

export const PeakHourBatchConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    windows: z.array(PeakHourWindowSchema).min(1).default(DEFAULT_WINDOWS),
    accumulationWindowSeconds: z.number().int().min(30).max(600).default(120),
    minOrdersForBatch: z.number().int().min(2).default(5),
    maxOrdersPerBatch: z.number().int().min(10).max(500).default(200),
    useDemandPressure: z.boolean().default(false),
    demandPressureThreshold: z.number().min(1).default(3),
    vrpBatchTimeoutMs: z.number().int().min(5000).max(120000).default(60000),
  })
  .superRefine((config, ctx) => {
    config.windows.forEach((w, index) => {
      if (
        toMinutes(w.startHour, w.startMinute) ===
        toMinutes(w.endHour, w.endMinute)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['windows', index],
          message: 'EMPTY_WINDOW',
        });
      }
    });
    const ranges = config.windows
      .flatMap(windowRanges)
      .sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i++) {
      if (ranges[i][0] < ranges[i - 1][1]) {
        ctx.addIssue({
          code: 'custom',
          path: ['windows'],
          message: 'OVERLAPPING_WINDOWS',
        });
        return;
      }
    }
  });

export type PeakHourBatchConfig = z.infer<typeof PeakHourBatchConfigSchema>;

const WINDOW_PATTERN = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/;

/** "11:00-13:00,17:00-20:00" → windows. Throws on malformed input. */
export function parseWindowList(raw: string): PeakHourWindow[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = WINDOW_PATTERN.exec(part);
      if (!match) throw new Error(`INVALID_WINDOW: ${part}`);
      const [startHour, startMinute, endHour, endMinute] = match
        .slice(1)
        .map(Number);
      return PeakHourWindowSchema.parse({
        startHour,
        startMinute,
        endHour,
        endMinute,
      });
    });
}

const readNumber = (value: string | undefined) =>
  value === undefined || value.trim() === '' ? undefined : Number(value);

const readBoolean = (value: string | undefined) =>
  value === undefined || value.trim() === ''
    ? undefined
    : value.trim().toLowerCase() === 'true';

export type PeakHourConfigReadResult = {
  config: PeakHourBatchConfig;
  error?: string;
};

/** Invalid env never half-enables the feature: any error yields enabled=false. */
export function readPeakHourBatchConfig(
  env: NodeJS.ProcessEnv,
): PeakHourConfigReadResult {
  const fallback = { ...PeakHourBatchConfigSchema.parse({}), enabled: false };
  try {
    const result = PeakHourBatchConfigSchema.safeParse({
      enabled: readBoolean(env.PEAK_HOUR_BATCH_ENABLED),
      windows: env.PEAK_HOUR_BATCH_WINDOWS?.trim()
        ? parseWindowList(env.PEAK_HOUR_BATCH_WINDOWS)
        : undefined,
      accumulationWindowSeconds: readNumber(
        env.PEAK_HOUR_BATCH_ACCUMULATION_SECONDS,
      ),
      minOrdersForBatch: readNumber(env.PEAK_HOUR_BATCH_MIN_ORDERS),
      maxOrdersPerBatch: readNumber(env.PEAK_HOUR_BATCH_MAX_ORDERS),
      useDemandPressure: readBoolean(env.PEAK_HOUR_BATCH_USE_DEMAND_PRESSURE),
      demandPressureThreshold: readNumber(env.PEAK_HOUR_BATCH_DEMAND_THRESHOLD),
      vrpBatchTimeoutMs: readNumber(env.PEAK_HOUR_BATCH_VRP_TIMEOUT_MS),
    });
    if (!result.success)
      return { config: fallback, error: result.error.message };
    return { config: result.data };
  } catch (error) {
    return { config: fallback, error: (error as Error).message };
  }
}

const clockFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: PEAK_HOUR_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Minute of day in the given time zone (Asia/Ho_Chi_Minh by default). */
export function minuteOfDay(now: Date, timeZone = PEAK_HOUR_TIME_ZONE): number {
  const formatter =
    timeZone === PEAK_HOUR_TIME_ZONE
      ? clockFormatter
      : new Intl.DateTimeFormat('en-GB', {
          timeZone,
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        });
  const parts = formatter.formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value);
  return toMinutes(hour, minute);
}

export function isWithinWindows(
  now: Date,
  windows: PeakHourWindow[],
  timeZone = PEAK_HOUR_TIME_ZONE,
): boolean {
  const current = minuteOfDay(now, timeZone);
  return windows.some((w) =>
    windowRanges(w).some(([start, end]) => current >= start && current < end),
  );
}
