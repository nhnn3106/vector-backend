jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { DispatchService } from './dispatch.service';

function build(publishResult = true) {
  const rabbit = { publish: jest.fn().mockResolvedValue(publishResult) };
  const deps = Array(8).fill({}) as [any, any, any, any, any, any, any, any];
  const service = new DispatchService(...deps, undefined, undefined, rabbit as any);
  return { service: service as any, rabbit };
}

describe('DispatchService publishes events through RabbitPublisher', () => {
  it('dispatch.offer.created keeps routing key and payload', async () => {
    const { service, rabbit } = build();
    await service.publishOfferCreated({ driverId: 'd1' });
    expect(rabbit.publish).toHaveBeenCalledWith(
      'dispatch.offer.created',
      { driverId: 'd1' },
      undefined,
    );
  });

  it('manifest.rejected carries only PICKUP order ids', async () => {
    const { service, rabbit } = build();
    await service.publishManifestRejectedEvent({
      id: 'm1',
      manifestCode: 'MNF-1',
      driverId: 'd1',
      vehicleId: 'v1',
      stops: [
        { stopType: 'PICKUP', orderId: 'o1' },
        { stopType: 'DELIVERY', orderId: 'o1' },
      ],
    });
    expect(rabbit.publish).toHaveBeenCalledTimes(1);
    const [key, payload] = rabbit.publish.mock.calls[0];
    expect(key).toBe('manifest.rejected');
    expect(payload).toMatchObject({
      manifestId: 'm1',
      manifestCode: 'MNF-1',
      driverId: 'd1',
      vehicleId: 'v1',
      orderIds: ['o1'],
    });
    expect(typeof payload.rejectedAt).toBe('string');
  });

  it('does not throw when the broker is unavailable', async () => {
    const { service, rabbit } = build(false);
    await expect(service.publishOfferCreated({})).resolves.toBeUndefined();
    await expect(
      service.publishManifestRejectedEvent({ id: 'm', stops: [] }),
    ).resolves.toBeUndefined();
    expect(rabbit.publish).toHaveBeenCalledTimes(2);
  });

  it('does not throw when RabbitPublisher is not wired', async () => {
    const deps = Array(8).fill({}) as [any, any, any, any, any, any, any, any];
    const service = new DispatchService(...deps) as any;
    await expect(service.publishOfferCreated({})).resolves.toBeUndefined();
  });
});
