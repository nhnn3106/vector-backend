import { LocationService } from './location.service';

const DRIVER = 'driver-1';

function setup(opts: {
  live?: [string, string] | null;
  lastSeenAt?: number | null;
  silence?: { lat: number; lng: number } | null;
  silenceStartedAt?: number | null;
  history?: any;
  historyFails?: boolean;
}) {
  const hashes: Record<string, string | null> = {
    'drivers:last_seen': opts.lastSeenAt != null ? String(opts.lastSeenAt) : null,
    'drivers:silence_started_at': opts.silenceStartedAt != null ? String(opts.silenceStartedAt) : null,
    'drivers:silence_last_location': opts.silence ? JSON.stringify(opts.silence) : null,
  };
  const redis = {
    geopos: jest.fn().mockResolvedValue([opts.live ?? null]),
    hget: jest.fn((key: string) => Promise.resolve(hashes[key] ?? null)),
  };
  const exec = opts.historyFails
    ? jest.fn().mockRejectedValue(new Error('mongo down'))
    : jest.fn().mockResolvedValue(opts.history ?? null);
  const model = {
    findOne: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnValue({ lean: jest.fn().mockReturnValue({ exec }) }),
    }),
  };
  const service = new LocationService(model as any, redis as any);
  return { service, model };
}

describe('LocationService.getLastKnownLocation', () => {
  it('uses the live Redis point first', async () => {
    const now = Date.now();
    const { service, model } = setup({ live: ['106.70', '10.78'], lastSeenAt: now - 5_000 });

    const result = await service.getLastKnownLocation(DRIVER);

    expect(result).toMatchObject({ latitude: 10.78, longitude: 106.7, source: 'LIVE' });
    expect(result!.ageSeconds).toBeLessThanOrEqual(6);
    expect(model.findOne).not.toHaveBeenCalled();
  });

  it('falls back to the point stashed when the soft timeout wiped the live one', async () => {
    const now = Date.now();
    const { service } = setup({ silence: { lat: 10.79, lng: 106.72 }, silenceStartedAt: now - 120_000 });

    const result = await service.getLastKnownLocation(DRIVER);

    expect(result).toMatchObject({ latitude: 10.79, longitude: 106.72, source: 'SILENCE' });
    expect(result!.ageSeconds).toBeGreaterThanOrEqual(119);
  });

  it('falls back to the latest Mongo history record', async () => {
    const recorded = new Date(Date.now() - 600_000);
    const { service } = setup({
      history: { location: { coordinates: [106.71, 10.77] }, timestamp: recorded },
    });

    const result = await service.getLastKnownLocation(DRIVER);

    expect(result).toMatchObject({ latitude: 10.77, longitude: 106.71, source: 'HISTORY' });
    expect(result!.recordedAt).toBe(recorded.toISOString());
  });

  it('rejects a fix older than maxAgeSeconds', async () => {
    const { service } = setup({
      history: { location: { coordinates: [106.71, 10.77] }, timestamp: new Date(Date.now() - 3_600_000) },
    });

    await expect(service.getLastKnownLocation(DRIVER, 1800)).resolves.toBeNull();
  });

  it('returns null when nothing is known, even if Mongo is down', async () => {
    const { service } = setup({ historyFails: true });

    await expect(service.getLastKnownLocation(DRIVER)).resolves.toBeNull();
  });
});
