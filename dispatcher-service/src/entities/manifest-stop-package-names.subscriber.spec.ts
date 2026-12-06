import { ManifestStopPackageNamesSubscriber } from './manifest-stop-package-names.subscriber';

describe('ManifestStopPackageNamesSubscriber', () => {
  const order = {
    id: 'o1',
    unitItemNames: { u1: 'Áo', u2: 'Giày' },
    unitCodes: { u1: 'ORD-1-P001', u2: 'ORD-1-P002' },
  };

  function eventFor(entity: any, found: any = order) {
    const findOne = jest.fn().mockResolvedValue(found);
    return {
      event: { entity, manager: { getRepository: () => ({ findOne }) } } as any,
      findOne,
    };
  }

  it('gắn tên và mã kiện theo đúng thứ tự shipmentUnitIds của stop', async () => {
    const stop: any = { orderId: 'order-1', shipmentUnitIds: ['u2', 'u1'] };
    const { event } = eventFor(stop);

    await new ManifestStopPackageNamesSubscriber().beforeInsert(event);

    expect(stop.packageNames).toEqual(['Giày', 'Áo']);
    expect(stop.packageCodes).toEqual(['ORD-1-P002', 'ORD-1-P001']);
  });

  it('stop cũ không có shipmentUnitIds lấy mọi kiện của đơn', async () => {
    const stop: any = { orderId: 'order-1', shipmentUnitIds: null };
    const { event } = eventFor(stop);

    await new ManifestStopPackageNamesSubscriber().beforeInsert(event);

    expect(stop.packageCodes).toEqual(['ORD-1-P001', 'ORD-1-P002']);
  });

  it('đơn tạo trước khi có unit_codes thì để packageCodes null', async () => {
    const stop: any = { orderId: 'order-1', shipmentUnitIds: ['u1'] };
    const { event } = eventFor(stop, { ...order, unitCodes: null });

    await new ManifestStopPackageNamesSubscriber().beforeInsert(event);

    expect(stop.packageNames).toEqual(['Áo']);
    expect(stop.packageCodes).toBeNull();
  });

  it('không truy vấn khi stop đã có sẵn cả tên lẫn mã', async () => {
    const stop: any = { orderId: 'order-1', packageNames: ['x'], packageCodes: ['y'] };
    const { event, findOne } = eventFor(stop);

    await new ManifestStopPackageNamesSubscriber().beforeInsert(event);

    expect(findOne).not.toHaveBeenCalled();
  });
});
