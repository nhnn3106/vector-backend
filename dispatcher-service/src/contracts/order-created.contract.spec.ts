// uuid là ESM thuần, jest không nạp được; các spec khác của dispatcher cũng giả như vậy.
jest.mock('uuid', () => ({ v4: () => '00000000-0000-4000-8000-000000000001' }));

import { AppService } from '../app.service';
import { readContractSample } from './contract-samples';

/**
 * Hợp đồng bên NHẬN của dispatcher-service cho order.created (order-service phát).
 * Cùng mẫu contracts/events/order.created.json với OrderEventContractTest bên
 * order-service. AppService.processNewOrder đọc payload kiểu `any`, nên test này
 * khoá những field mà nó thật sự dùng.
 */
describe('order.created contract (consumer)', () => {
  const sample = readContractSample('order.created');

  function build() {
    const orderRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((value: any) => value),
      save: jest.fn().mockResolvedValue(undefined),
    };
    const dispatchService = {
      dispatchNewOrders: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AppService(
      orderRepo as any,
      {} as any,
      {} as any,
      dispatchService as any,
      {} as any,
    );
    return { service, orderRepo, dispatchService };
  }

  it('lưu đơn của dispatcher với merchant, điểm lấy, tên kiện và mã kiện từ mẫu', async () => {
    const { service, orderRepo } = build();

    await service.processNewOrder(sample);

    expect(orderRepo.create).toHaveBeenCalledWith({
      orderId: sample.orderId,
      merchantId: sample.enterpriseId,
      pickupLat: sample.senderLat,
      pickupLng: sample.senderLng,
      unitItemNames: {
        [sample.shipmentUnits[0].shipmentUnitId]: sample.shipmentUnits[0].itemName,
      },
      unitCodes: {
        [sample.shipmentUnits[0].shipmentUnitId]: sample.shipmentUnits[0].unitCode,
      },
      unitCodValues: {
        [sample.shipmentUnits[0].shipmentUnitId]: sample.shipmentUnits[0].codValue,
      },
    });
    expect(orderRepo.save).toHaveBeenCalledTimes(1);
  });

  it('đẩy mỗi kiện thành một điểm routing với đủ field lấy từ mẫu', async () => {
    const { service, dispatchService } = build();

    await service.processNewOrder(sample);

    expect(dispatchService.dispatchNewOrders).toHaveBeenCalledTimes(1);
    const inputs = dispatchService.dispatchNewOrders.mock.calls[0][0];
    const unit = sample.shipmentUnits[0];
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      orderId: unit.shipmentUnitId,
      parentOrderId: sample.orderId,
      shipmentUnitId: unit.shipmentUnitId,
      orderCode: unit.unitCode,
      weightKg: unit.weightKg,
      volumeCbm: unit.volumeCbm,
      lengthCm: unit.lengthCm,
      widthCm: unit.widthCm,
      heightCm: unit.heightCm,
      paymentMethod: sample.paymentMethod,
      declaredValue: unit.declaredValue,
      businessUserId: sample.customerId,
      serviceType: sample.serviceType,
      shippingFee: sample.shippingFee,
      pickup: {
        lat: sample.senderLat,
        lng: sample.senderLng,
        address: sample.senderAddress,
        contactName: sample.senderName,
        contactPhone: sample.senderPhone,
      },
      delivery: {
        lat: sample.receiverLat,
        lng: sample.receiverLng,
        address: sample.receiverAddress,
        contactName: sample.receiverName,
        contactPhone: sample.receiverPhone,
      },
    });
  });

  it('từ chối đơn thiếu enterpriseId (không có merchant để định tuyến)', async () => {
    const { service, orderRepo, dispatchService } = build();
    const { enterpriseId, ...withoutEnterprise } = sample;

    await service.processNewOrder(withoutEnterprise);

    expect(enterpriseId).toBeDefined();
    expect(orderRepo.save).not.toHaveBeenCalled();
    expect(dispatchService.dispatchNewOrders).not.toHaveBeenCalled();
  });
});
