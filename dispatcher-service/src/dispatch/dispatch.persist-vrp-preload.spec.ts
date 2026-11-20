jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));
jest.mock('amqplib', () => ({
  connect: jest.fn().mockRejectedValue(new Error('Offline test: broker disabled')),
}));

import { DispatchService } from './dispatch.service';

/**
 * MT 8.7: persistVrpResult nạp trước manifest đang chạy + offer PENDING của các xe trong kết quả VRP
 * (thay cho 2 findOne mỗi plan). Xe xuất hiện >= 2 lần quay về cách tra cũ trong vòng lặp.
 */
const repo = () => ({ find: jest.fn().mockResolvedValue([]), findOne: jest.fn().mockResolvedValue(null) });

function build() {
  const manifestRepo = repo();
  const addonOfferRepo = repo();
  const service = new DispatchService(
    manifestRepo as any, {} as any, {} as any, addonOfferRepo as any, {} as any, {} as any, {} as any, {} as any,
  ) as any;
  const persistNew = jest.spyOn(service, 'persistNewManifest')
    .mockImplementation(async (plan: any) => ({ id: `new-${plan.vehicleId}`, manifestCode: `NEW-${plan.vehicleId}` }));
  jest.spyOn(service, 'notifyCommittedManifestOffer').mockImplementation(() => undefined);
  jest.spyOn(service, 'markOrdersDispatched').mockResolvedValue(undefined);
  jest.spyOn(service, 'markOrdersWaitingForDriver').mockResolvedValue(undefined);
  jest.spyOn(service, 'buildStopSnapshots').mockReturnValue([]);
  jest.spyOn(service, 'buildAddonOfferMetrics').mockReturnValue({});
  jest.spyOn(service, 'announceAddonOffer').mockImplementation(() => undefined);
  const persistOffer = jest.spyOn(service, 'persistReservedAddonOffer')
    .mockImplementation(async (offer: any) => ({ ...offer, id: `offer-${offer.manifestId}` }));
  (service as any).dispatchGateway = { emitManifestAddonOffered: jest.fn() };
  addonOfferRepo.findOne.mockResolvedValue(null);
  (addonOfferRepo as any).create = jest.fn((value: any) => value);
  return { service, manifestRepo, addonOfferRepo, persistNew, persistOffer };
}

const ORDERS = ['u1', 'u2', 'u3', 'u4'].map(orderId => ({ orderId, parentOrderId: `p-${orderId}` })) as any[];
const plan = (vehicleId: string, orderId: string) => ({ vehicleId, driverId: `drv-${vehicleId}`, orderIds: [orderId] });
const active = (vehicleId: string, status = 'IN_PROGRESS') => ({
  id: `mnf-${vehicleId}`, manifestCode: `MNF-${vehicleId}`, vehicleId, driverId: `drv-${vehicleId}`,
  status, version: 1, serviceType: 'STANDARD',
});
const retry = { attempt: 1, excludedVehicleIds: [], excludedDriverIds: [] } as any;
const noAddon = () => ({ offers: [], acceptedOrderIds: new Set<string>() });
const run = (f: ReturnType<typeof build>, manifests: any[]) =>
  f.service.persistVrpResult({ manifests, unassignedOrders: [] }, ORDERS, [], {} as any, retry, false, noAddon());

describe('persistVrpResult preload (MT 8.7)', () => {
  it('uses one manifest query and one pending-offer query for distinct vehicles, same outcomes as per-plan lookups', async () => {
    const f = build();
    f.manifestRepo.find.mockResolvedValue([active('v1'), active('v3', 'ASSIGNED')]);
    f.addonOfferRepo.find.mockResolvedValue([{ id: 'pending-1', manifestId: 'mnf-v1', status: 'PENDING' }]);

    const result = await run(f, [plan('v1', 'u1'), plan('v2', 'u2'), plan('v3', 'u3')]);

    expect(f.manifestRepo.find).toHaveBeenCalledTimes(1);
    expect(f.manifestRepo.findOne).not.toHaveBeenCalled();
    expect(f.addonOfferRepo.find).toHaveBeenCalledTimes(1);
    expect(f.addonOfferRepo.findOne).not.toHaveBeenCalled();
    const where = f.manifestRepo.find.mock.calls[0][0].where;
    expect(where.vehicleId.value).toEqual(['v1', 'v2', 'v3']);
    // v1: đã có offer PENDING -> bỏ; v2: không có manifest -> manifest mới; v3: tạo offer add-on.
    expect(f.persistNew.mock.calls.map((call: any[]) => call[0].vehicleId)).toEqual(['v2']);
    expect(f.persistOffer).toHaveBeenCalledTimes(1);
    expect(f.persistOffer.mock.calls[0][0]).toMatchObject({ manifestId: 'mnf-v3', newOrderIds: ['u3'] });
    expect(result.manifests.map((m: any) => m.id)).toEqual(['new-v2']);
    expect(result.addonOffers.map((o: any) => o.id)).toEqual(['offer-mnf-v3']);
  });

  it('falls back to per-plan lookups for a vehicle that appears twice and preloads only the others', async () => {
    const f = build();
    f.manifestRepo.find.mockResolvedValue([active('v2')]);
    // Lượt 1 của v1: chưa có manifest; lượt 2: đã có (lượt trước vừa tạo) -> phải thấy được.
    f.manifestRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(active('v1'));
    f.addonOfferRepo.find.mockResolvedValue([]);

    const result = await run(f, [plan('v1', 'u1'), plan('v2', 'u2'), plan('v1', 'u3')]);

    expect(f.manifestRepo.find).toHaveBeenCalledTimes(1);
    expect(f.manifestRepo.find.mock.calls[0][0].where.vehicleId.value).toEqual(['v2']);
    expect(f.manifestRepo.findOne).toHaveBeenCalledTimes(2);
    expect(f.persistNew.mock.calls.map((call: any[]) => call[0].vehicleId)).toEqual(['v1']);
    expect(f.addonOfferRepo.findOne).toHaveBeenCalledTimes(1); // offer của v1 lượt 2 tra riêng
    expect(f.persistOffer.mock.calls.map((call: any[]) => call[0].manifestId)).toEqual(['mnf-v2', 'mnf-v1']);
    expect(result.manifests).toHaveLength(1);
  });

  it('prefers the IN_PROGRESS manifest when a vehicle has two live manifests', async () => {
    const f = build();
    f.manifestRepo.find.mockResolvedValue([
      { ...active('v1', 'ASSIGNED'), id: 'assigned' }, { ...active('v1'), id: 'running' }]);

    await run(f, [plan('v1', 'u1')]);

    expect(f.persistOffer.mock.calls[0][0]).toMatchObject({ manifestId: 'running' });
  });

  it('queries nothing for add-on offers when no vehicle has a live manifest', async () => {
    const f = build();

    await run(f, [plan('v1', 'u1'), plan('v2', 'u2')]);

    expect(f.manifestRepo.find).toHaveBeenCalledTimes(1);
    expect(f.addonOfferRepo.find).not.toHaveBeenCalled();
    expect(f.persistNew).toHaveBeenCalledTimes(2);
  });
});
