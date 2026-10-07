import { LocationCron } from './location.cron';

const MINUTE = 60_000;

function setup(silentForMs: number) {
  const now = Date.now();
  const locationService = {
    getAllDriversLastSeen: jest.fn().mockResolvedValue({}),
    getAllSilenceStartedAt: jest.fn().mockResolvedValue({ 'driver-1': String(now - silentForMs) }),
    hasReportedAccidentSuspicion: jest.fn().mockResolvedValue(false),
    getSilenceLocation: jest.fn().mockResolvedValue({ lat: 10.79, lng: 106.72 }),
    markAccidentSuspicionReported: jest.fn().mockResolvedValue(undefined),
    markSilenceStarted: jest.fn().mockResolvedValue(undefined),
  };
  const cron = new LocationCron(locationService as any);
  const publish = jest
    .spyOn(cron as any, 'publishDriverConnectionLostCritical')
    .mockResolvedValue(undefined);
  return { cron, locationService, publish, now };
}

function mockDispatcher(body: unknown, ok = true) {
  return jest.spyOn(global, 'fetch').mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
  } as any);
}

describe('LocationCron — suspected accident after 5 minutes of GPS silence', () => {
  afterEach(() => jest.restoreAllMocks());

  it('skips the accident check while the driver is ARRIVED at a stop', async () => {
    const { cron, locationService, publish } = setup(6 * MINUTE);
    const fetchMock = mockDispatcher({ atStop: true, lastStopActionAt: null });

    await cron.handleDriverTimeout();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/internal/drivers/driver-1/stop-activity'),
      expect.anything(),
    );
    expect(publish).not.toHaveBeenCalled();
    // Không đánh dấu đã báo: rời điểm dừng mà vẫn im lặng thì vẫn được kiểm.
    expect(locationService.markAccidentSuspicionReported).not.toHaveBeenCalled();
  });

  it('counts silence from the last stop action when the driver acted after GPS went quiet', async () => {
    const { cron, locationService, publish, now } = setup(6 * MINUTE);
    const lastAction = new Date(now - MINUTE).toISOString();
    mockDispatcher({ atStop: false, lastStopActionAt: lastAction });

    await cron.handleDriverTimeout();

    expect(locationService.markSilenceStarted).toHaveBeenCalledWith('driver-1', Date.parse(lastAction));
    expect(publish).not.toHaveBeenCalled();
  });

  it('raises the check when the driver left the stop more than 5 minutes ago and stayed silent', async () => {
    const { cron, locationService, publish, now } = setup(12 * MINUTE);
    mockDispatcher({ atStop: false, lastStopActionAt: new Date(now - 6 * MINUTE).toISOString() });

    await cron.handleDriverTimeout();

    expect(publish).toHaveBeenCalledWith('driver-1', { lat: 10.79, lng: 106.72 });
    expect(locationService.markAccidentSuspicionReported).toHaveBeenCalledWith('driver-1');
  });

  it('still raises the check when dispatcher cannot be reached (fail safe)', async () => {
    const { cron, publish } = setup(6 * MINUTE);
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));

    await cron.handleDriverTimeout();

    expect(publish).toHaveBeenCalled();
  });

  it('does not ask dispatcher before 5 minutes of silence', async () => {
    const { cron, publish } = setup(2 * MINUTE);
    const fetchMock = mockDispatcher({ atStop: false, lastStopActionAt: null });

    await cron.handleDriverTimeout();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});
