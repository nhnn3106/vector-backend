import { IgnoredEventsHandler } from './ignored-events.handler';

describe('IgnoredEventsHandler', () => {
  it('khai báo driver.assigned và manifest.created, không làm gì', async () => {
    const handler = new IgnoredEventsHandler();
    expect(handler.routingKeys).toEqual(['driver.assigned', 'manifest.created']);
    await expect(handler.handle({ driverId: 'd1' })).resolves.toBeUndefined();
  });
});
