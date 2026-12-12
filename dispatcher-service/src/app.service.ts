import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DispatcherOrder } from './entities/dispatcher-order.entity';
import { Manifest } from './entities/manifest.entity';
import { Merchant } from './entities/merchant.entity';
import { DispatchService } from './dispatch/dispatch.service';
import { DispatchGateway } from './dispatch/dispatch.gateway';
import { shippingFeeShare } from './dispatch/shipping-fee-share';
import { ManifestStop } from './entities/manifest-stop.entity';
import { codAmountFor, packageCodValuesFor } from './entities/manifest-stop-cod-amount.subscriber';
import { StopStatus } from './entities/statuses';

@Injectable()
export class AppService {
  constructor(
    @InjectRepository(DispatcherOrder)
    private orderRepo: Repository<DispatcherOrder>,
    @InjectRepository(Manifest)
    private manifestRepo: Repository<Manifest>,
    @InjectRepository(Merchant)
    private merchantRepo: Repository<Merchant>,
    private readonly dispatchService: DispatchService,
    private readonly dispatchGateway: DispatchGateway,
  ) {}

  async processNewOrder(data: any) {
    try {
      if (!data.enterpriseId) {
        console.error(
          `[Dispatcher] Refusing order ${data.orderId}: enterpriseId is required for merchant routing.`,
        );
        return;
      }

      // 1. Save to DispatcherOrders
      const existingDispatcherOrder = await this.orderRepo.findOne({
        where: { orderId: data.orderId },
      });
      if (existingDispatcherOrder) {
        console.log(
          `[Dispatcher] Ignoring duplicate OrderCreatedEvent for ${data.orderId}.`,
        );
        return;
      }

      if (!existingDispatcherOrder) {
        const dispatcherOrder = this.orderRepo.create({
          orderId: data.orderId,
          merchantId: data.enterpriseId,
          pickupLat: Number.isFinite(data.senderLat) ? data.senderLat : null,
          pickupLng: Number.isFinite(data.senderLng) ? data.senderLng : null,
          unitItemNames: this.unitItemNamesOf(data),
          unitCodes: this.unitCodesOf(data),
          unitCodValues: this.unitCodValuesOf(data),
        });
        await this.orderRepo.save(dispatcherOrder);
        console.log(`[Dispatcher] Saved order ${data.orderId} to local DB.`);
      }

      // 2. Automatically plan and dispatch this single order using AI Routing
      console.log(
        `[Dispatcher] Auto-dispatching order ${data.orderId} via VRP...`,
      );

      const pickup = {
        lat: data.senderLat,
        lng: data.senderLng,
        address: data.senderAddress || 'Unknown Pickup',
        contactName: data.senderName,
        contactPhone: data.senderPhone,
      };
      const delivery = {
        lat: data.receiverLat,
        lng: data.receiverLng,
        address: data.receiverAddress || 'Unknown Delivery',
        contactName: data.receiverName,
        contactPhone: data.receiverPhone,
      };
      const serviceType = data.serviceType === 'EXPRESS' ? 'EXPRESS' : 'STANDARD';
      const unitCount = Array.isArray(data.shipmentUnits) ? data.shipmentUnits.length : 0;
      const orderDeclaredValue = Number(data.totalDeclaredValue) || 0;
      // Tiền của riêng từng kiện: đơn có thể bị chia cho nhiều xe, mỗi điểm dừng
      // chỉ mang tiền hàng + phần phí ship của các kiện trên xe đó. Event cũ
      // (order-service chưa gửi declaredValue từng kiện) thì chia đều theo kiện.
      const unitDeclaredValueOf = (unit: any) =>
        unit.declaredValue != null ? Number(unit.declaredValue) || 0 : orderDeclaredValue / unitCount;
      const orderInputs = unitCount > 0
        ? data.shipmentUnits.map((unit: any) => ({
            // The routing engine needs one node per physical unit. The parent
            // Order UUID remains in parentOrderId and is persisted on stops.
            orderId: unit.shipmentUnitId,
            parentOrderId: data.orderId,
            shipmentUnitId: unit.shipmentUnitId,
            orderCode: unit.unitCode || data.orderCode,
            weightKg: unit.weightKg || 0,
            volumeCbm: unit.volumeCbm || 0,
            lengthCm: unit.lengthCm,
            widthCm: unit.widthCm,
            heightCm: unit.heightCm,
            allowSplit: false,
            pickup,
            delivery,
            shippingFee: shippingFeeShare(data.shippingFee, orderDeclaredValue, unitCount, unitDeclaredValueOf(unit), 1),
            paymentMethod: data.paymentMethod,
            declaredValue: unitDeclaredValueOf(unit),
            businessUserId: data.customerId,
            serviceType,
          }))
        : [{
            orderId: data.orderId,
            orderCode: data.orderCode,
            weightKg: data.totalWeight || 0,
            pickup,
            delivery,
            shippingFee: data.shippingFee || 0,
            paymentMethod: data.paymentMethod,
            declaredValue: data.totalDeclaredValue || 0,
            businessUserId: data.customerId,
            serviceType,
          }];

      await this.dispatchService.dispatchNewOrders(orderInputs);
    } catch (error) {
      console.error(`[Dispatcher] Error processing order:`, error);
    }
  }

  private unitItemNamesOf(data: any): Record<string, string> | null {
    if (!Array.isArray(data.shipmentUnits)) return null;
    const names: Record<string, string> = {};
    for (const unit of data.shipmentUnits) {
      const name =
        typeof unit?.itemName === 'string' ? unit.itemName.trim() : '';
      if (unit?.shipmentUnitId && name) names[unit.shipmentUnitId] = name;
    }
    return Object.keys(names).length > 0 ? names : null;
  }

  /** Tiền hàng tài xế thu của từng kiện; event cũ không có codValue thì null. */
  private unitCodValuesOf(data: any): Record<string, number> | null {
    if (!Array.isArray(data.shipmentUnits)) return null;
    const values: Record<string, number> = {};
    for (const unit of data.shipmentUnits) {
      if (!unit?.shipmentUnitId || unit.codValue === undefined || unit.codValue === null) return null;
      const value = Number(unit.codValue);
      if (!Number.isFinite(value) || value < 0) return null;
      values[unit.shipmentUnitId] = value;
    }
    return Object.keys(values).length > 0 ? values : null;
  }

  /**
   * Doanh nghiệp sửa cờ "Đã thanh toán" trước khi lấy hàng: cập nhật tiền hàng
   * từng kiện và cod_amount của các điểm giao chưa xong.
   */
  async processGoodsPaidChanged(data: any) {
    if (!data?.orderId || !data.unitCodValues || typeof data.unitCodValues !== 'object') {
      console.error('[Dispatcher] Ignoring goods-paid change without orderId/unitCodValues.');
      return;
    }
    const values: Record<string, number> = {};
    for (const [unitId, raw] of Object.entries(data.unitCodValues)) {
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        console.error(`[Dispatcher] Invalid codValue for unit ${unitId} of order ${data.orderId}.`);
        return;
      }
      values[unitId] = value;
    }
    await this.orderRepo.manager.transaction(async (manager) => {
      await manager.getRepository(DispatcherOrder).update(
        { orderId: data.orderId },
        { unitCodValues: values },
      );
      const stops = await manager.getRepository(ManifestStop).find({
        where: { orderId: data.orderId, stopType: 'DELIVERY' },
      });
      const done: string[] = [
        StopStatus.SUCCESS,
        StopStatus.COMPLETED,
        StopStatus.FAILED,
        StopStatus.CANCELED,
      ];
      for (const stop of stops) {
        if (done.includes(stop.status)) continue;
        await manager.getRepository(ManifestStop).update(
          { id: stop.id },
          {
            codAmount: codAmountFor(stop.shipmentUnitIds, values),
            packageCodValues: packageCodValuesFor(stop.shipmentUnitIds, values),
          },
        );
      }
    });
    console.log(`[Dispatcher] Updated goods-paid amounts for order ${data.orderId}.`);
  }

  private unitCodesOf(data: any): Record<string, string> | null {
    if (!Array.isArray(data.shipmentUnits)) return null;
    const codes: Record<string, string> = {};
    for (const unit of data.shipmentUnits) {
      const code =
        typeof unit?.unitCode === 'string' ? unit.unitCode.trim() : '';
      if (unit?.shipmentUnitId && code) codes[unit.shipmentUnitId] = code;
    }
    return Object.keys(codes).length > 0 ? codes : null;
  }

  async processOrderCancellation(data: any) {
    if (!data?.orderId) {
      console.error(
        '[Dispatcher] Ignoring cancellation event without an orderId.',
      );
      return;
    }

    await this.dispatchService.applyOrderCancellation({
      orderId: data.orderId,
      cancelShipmentUnitIds: data.cancelShipmentUnitIds || [],
      returnShipmentUnitIds: data.returnShipmentUnitIds || [],
      cancelWholeOrder: Boolean(data.cancelWholeOrder),
      returnWholeOrder: Boolean(data.returnWholeOrder),
      reason: data.reason,
    });
  }

  async handleEnterpriseCreated(data: any) {
    if (!data?.enterpriseId) {
      console.error(
        '[Dispatcher] Ignoring enterprise-created event without an enterpriseId.',
      );
      return;
    }
    try {
      // Idempotent: một verification event bị RabbitMQ giao lại (hoặc Neon giữ
      // dữ liệu qua `down -v`) không được ném duplicate key. INSERT ... ON
      // CONFLICT DO NOTHING vừa chống trùng vừa không hạ cấp một merchant đã
      // ACTIVE (verified đến trước) trở lại INACTIVE.
      const result = await this.merchantRepo
        .createQueryBuilder()
        .insert()
        .values({
          id: data.enterpriseId,
          merchantName: data.companyLegalName,
          phoneNumber: data.phoneNumber,
          status: 'INACTIVE', // Step 1: Create as INACTIVE
          address: data.streetAddress ?? null,
          lat: data.latitude ?? null,
          lng: data.longitude ?? null,
        })
        .orIgnore()
        .execute();

      if (result.identifiers.length > 0) {
        console.log(
          `[Dispatcher] Created INACTIVE Merchant from enterprise ${data.enterpriseId}`,
        );
      } else {
        console.log(
          `[Dispatcher] Merchant ${data.enterpriseId} is already projected; skipping.`,
        );
      }
    } catch (error) {
      console.error(`[Dispatcher] Error creating merchant:`, error);
    }
  }

  async handleEnterpriseVerified(data: any) {
    try {
      if (data.verifyStatus !== 'APPROVED') {
        console.log(
          `[Dispatcher] Enterprise ${data.enterpriseId} verifyStatus is ${data.verifyStatus}, ignoring.`,
        );
        return;
      }

      const merchant = await this.merchantRepo.findOne({
        where: { id: data.enterpriseId },
      });
      if (merchant) {
        merchant.status = 'ACTIVE'; // Step 2: Update to ACTIVE
        merchant.merchantName = data.companyLegalName || merchant.merchantName;
        merchant.phoneNumber = data.phoneNumber || merchant.phoneNumber;
        merchant.address = data.streetAddress ?? merchant.address;
        merchant.lat = data.latitude ?? merchant.lat;
        merchant.lng = data.longitude ?? merchant.lng;
        await this.merchantRepo.save(merchant);
        console.log(
          `[Dispatcher] Activated Merchant ${data.enterpriseId} after verification.`,
        );
      } else {
        if (!data.companyLegalName || !data.phoneNumber) {
          console.error(
            `[Dispatcher] Cannot create verified Merchant ${data.enterpriseId}: verification event lacks merchant snapshot.`,
          );
          return;
        }
        // Idempotent: nếu một CREATED event chạy song song vừa chèn hàng, upsert
        // theo id nâng thẳng lên ACTIVE thay vì ném duplicate key.
        await this.merchantRepo.upsert(
          {
            id: data.enterpriseId,
            merchantName: data.companyLegalName,
            phoneNumber: data.phoneNumber,
            status: 'ACTIVE',
            address: data.streetAddress ?? null,
            lat: data.latitude ?? null,
            lng: data.longitude ?? null,
          },
          { conflictPaths: ['id'], skipUpdateIfNoValuesChanged: true },
        );
        console.log(
          `[Dispatcher] Upserted ACTIVE Merchant ${data.enterpriseId} from out-of-order verification event.`,
        );
      }
    } catch (error) {
      console.error(`[Dispatcher] Error verifying merchant:`, error);
    }
  }

  async handleDriverBecameAvailable(data: any) {
    if (!data?.driverId) {
      console.error(
        '[Dispatcher] Ignoring driver.status.changed without a driverId.',
      );
      return;
    }
    // fleet-service tự tắt nhận chuyến (mất GPS): không có gì để điều phối lại,
    // chỉ báo app để nút trạng thái không còn hiện "đang nhận chuyến".
    if (data.newStatus === 'OFFLINE') {
      this.dispatchGateway.emitDriverStatusChanged(data.driverId, {
        previousStatus: data.previousStatus,
        newStatus: data.newStatus,
        reason: data.reason,
      });
      return;
    }
    this.dispatchService.triggerFastRecoveryCheck(
      `driver ${data.driverId} became AVAILABLE (was ${data.previousStatus || 'unknown'})`,
    );
  }

  async handleDriverLocationRecovered(data: any) {
    if (!data?.driverId) {
      console.error(
        '[Dispatcher] Ignoring driver.location.recovered without a driverId.',
      );
      return;
    }
    this.dispatchService.triggerFastRecoveryCheck(
      `driver ${data.driverId} location became fresh again`,
    );
  }

  async handleIncidentReported(data: any) {
    try {
      console.log(`[Dispatcher] Processing IncidentReported:`, data);

      // NETWORK_ISSUE is background telemetry (driver went silent while BUSY),
      // not something ops needs a popup for on every occurrence — it happens
      // routinely on flaky connections, and anything serious enough to matter
      // already escalates on its own via the 5-minute accident-suspicion path
      // (accident.check_required / accident.confirmed) with its own alert.
      // Driver-reported accidents arrive via accident.confirmed instead, so
      // anything else here still gets a plain admin alert.
      if (data.incidentType === 'NETWORK_ISSUE') {
        return;
      }

      // Back-office nhận bản đầy đủ; doanh nghiệp có đơn trên chuyến của tài
      // xế này chỉ nhận thông báo chung (xem DispatchGateway.emitIncidentAlert).
      const alertPayload = {
        title: '⚠️ Báo Cáo Sự Cố',
        message: `Tài xế ${data.driverId || 'N/A'} gặp sự cố: ${data.description || 'Không rõ'}`,
        incidentId: data.incidentId,
        type: data.incidentType,
      };

      this.dispatchGateway.emitIncidentAlert(
        alertPayload,
        data.driverId
          ? await this.dispatchService.findActiveOrderOwnersForDriver(
              data.driverId,
            )
          : new Map(),
      );
    } catch (error) {
      console.error(`[Dispatcher] Error handling incident reported:`, error);
    }
  }

  async handleAccidentCheckRequired(data: any) {
    if (!data?.driverId) {
      console.error(
        '[Dispatcher] Ignoring accident.check_required without a driverId.',
      );
      return;
    }
    this.dispatchGateway.emitAccidentCheckRequired(data.driverId, {
      incidentId: data.incidentId,
      deadline: data.deadline,
    });
  }

  async handleAccidentConfirmed(data: any) {
    if (!data?.driverId) {
      console.error(
        '[Dispatcher] Ignoring accident.confirmed without a driverId.',
      );
      return;
    }
    console.log(
      `[Dispatcher] Processing AccidentConfirmed for driver ${data.driverId}:`,
      data,
    );
    try {
      // Hỏng xe (BREAKDOWN) đi chung luồng tai nạn, chỉ khác nhãn.
      const incidentType =
        data.incidentType === 'BREAKDOWN' ? 'BREAKDOWN' : 'ACCIDENT';
      const noLocation =
        typeof data.lat !== 'number' || typeof data.lng !== 'number';
      // Tra chủ đơn trước abortManifestForAccident: sau đó chuyến đã bị huỷ.
      this.dispatchGateway.emitIncidentAlert(
        {
          title: incidentType === 'BREAKDOWN' ? '🔧 HỎNG XE' : '🚨 TAI NẠN',
          message:
            `Tài xế ${data.driverId} ${incidentType === 'BREAKDOWN' ? 'bị hỏng xe' : 'gặp tai nạn'} — ` +
            `đang điều phối lại ${(data.orderIds || []).length} đơn cho tài xế khác` +
            (noLocation ? ' (không có vị trí GPS, hàng đã lấy cần nhập điểm bàn giao).' : '.'),
          incidentId: data.incidentId,
          type: incidentType,
        },
        await this.dispatchService.findActiveOrderOwnersForDriver(
          data.driverId,
        ),
      );
      await this.dispatchService.abortManifestForAccident(
        data.driverId,
        data.vehicleId,
        data.orderIds || [],
        typeof data.lat === 'number' ? data.lat : null,
        typeof data.lng === 'number' ? data.lng : null,
        {
          driverName:
            typeof data.driverName === 'string' ? data.driverName : undefined,
          driverPhone:
            typeof data.driverPhone === 'string' ? data.driverPhone : undefined,
          vehiclePlateNumber:
            typeof data.vehiclePlateNumber === 'string'
              ? data.vehiclePlateNumber
              : undefined,
        },
        incidentType,
      );
    } catch (error) {
      console.error(`[Dispatcher] Error handling accident confirmed:`, error);
    }
  }
}
