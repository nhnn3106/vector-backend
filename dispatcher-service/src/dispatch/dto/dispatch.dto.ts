export interface LocationDto {
  lat: number;
  lng: number;
  address?: string;
  /** Tên/SĐT người liên hệ thật tại điểm này (order_contacts.sender_name|receiver_name) — không phải alias sổ địa chỉ. */
  contactName?: string;
  contactPhone?: string;
}

export interface OrderItemDto {
  itemId?: string;
  name?: string;
  weightKg: number;
  volumeCbm?: number;
  quantity?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
}

export interface OrderInputDto {
  /** Routing identity. A physical shipment unit uses its own UUID here. */
  orderId: string;
  /** Physical unit carried by this routing input; absent for legacy orders. */
  shipmentUnitId?: string;
  orderCode?: string;
  weightKg?: number;
  volumeCbm?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  items?: OrderItemDto[];
  allowSplit?: boolean;
  parentOrderId?: string;
  partNumber?: number;
  totalParts?: number;
  pickup: LocationDto;
  delivery: LocationDto;
  /** Phí ship của đơn — đơn COD thì tài xế thu tiền mặt trực tiếp từ khách cùng lúc với declaredValue. */
  shippingFee?: number;
  /** "COD" hay "PREPAID" — đơn COD thì declaredValue cũng chính là tiền thu hộ từ người nhận. */
  paymentMethod?: string;
  /** Tổng giá trị khai báo của kiện hàng — cơ sở giữ escrow ví tài xế lúc lấy hàng. */
  declaredValue?: number;
  /** Id người dùng IAM của doanh nghiệp đặt đơn — đích đến khi tất toán tiền thu hộ. */
  businessUserId?: string;
  /** EXPRESS được dispatch trước, chỉ cho tài xế rảnh, và đi một chuyến riêng. */
  serviceType?: 'STANDARD' | 'EXPRESS';
  /**
   * Chặng hoàn hàng (hàng đang về lại điểm lấy gốc, vd. sau tai nạn khi đang
   * hoàn): điểm "giao" của chặng này được lưu thành stop RETURN để
   * order-service đóng đơn là RETURNED và tài xế không thu COD ở đó.
   */
  returnLeg?: boolean;
}

export interface ManifestStopInputDto {
  /** Id of the persisted ManifestStop this input was built from; routing echoes it back. */
  stopId?: string;
  /** PENDING, IN_PROGRESS or ARRIVED. ARRIVED stops are pinned first by the insertion router. */
  status?: string;
  sequence: number;
  orderId: string;
  shipmentUnitIds?: string[];
  orderCode?: string;
  type: 'PICKUP' | 'DELIVERY';
  address?: string;
  lat: number;
  lng: number;
  weightKg?: number;
  volumeCbm?: number;
  shippingFee?: number;
  paymentMethod?: string;
  declaredValue?: number;
  businessUserId?: string;
}

export interface VehicleInputDto {
  vehicleId: string;
  driverId: string;
  plateNumber?: string;
  maxWeightKg?: number;
  maxVolumeCbm?: number;
  boxLengthM?: number;
  boxWidthM?: number;
  boxHeightM?: number;
  currentLocation?: LocationDto;
  currentWeightKg?: number;
  currentVolumeCbm?: number;
  pendingStops?: ManifestStopInputDto[];
  /**
   * Số dư khả dụng của tài xế (VND) — tổng declaredValue của các đơn MỚI giao
   * cho xe không được vượt, vì tài xế phải ký quỹ hết lúc bấm nhận. Bỏ trống =
   * không giới hạn (payment-service không trả lời; bước giữ lúc nhận vẫn chặn).
   */
  escrowCapacity?: number;
}

export class AutoDispatchPlanRequest {
  zoneId?: string;
  maxOrders?: number;
  orderIds?: string[];
  orders?: OrderInputDto[];
  vehicles?: VehicleInputDto[];
}

/**
 * Dispatcher board drag-and-drop. Exactly one destination must be provided:
 * - `vehicleId`: drop an order (or a subset of its shipment units) onto a
 *   vehicle to create a brand-new OFFERED manifest.
 * - `targetManifestId`: drop onto an ASSIGNED/IN_PROGRESS manifest to stage a
 *   manual add-on offer against that active route.
 */
export class ManualAssignRequest {
  orderId: string;
  vehicleId?: string;
  targetManifestId?: string;
  /** Optional override; defaults to the vehicle's currently assigned driver. Path A only. */
  driverId?: string;
  /** Selected physical units; empty/absent means the whole order (backward compatible). */
  shipmentUnitIds?: string[];
}

export class AddonOfferDecisionDto {
  /**
   * Temporary ownership check until Dispatcher consumes the IAM JWT directly.
   * The mobile app always sends the id from its authenticated driver profile.
   */
  driverId: string;
}
