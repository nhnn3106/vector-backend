export interface LocationDto {
  lat: number;
  lng: number;
  address?: string;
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
  /** Doanh nghiệp cần thu hộ bao nhiêu tiền hàng từ người nhận (0/undefined = không thu hộ). */
  codAmount?: number;
  /** Phí ship của đơn — đơn COD thì tài xế thu tiền mặt trực tiếp từ khách cùng lúc với codAmount. */
  shippingFee?: number;
  /** "COD" hay "PREPAID" — cách doanh nghiệp trả phí ship, không liên quan đến codAmount. */
  paymentMethod?: string;
  /** Tổng giá trị khai báo của kiện hàng — cơ sở giữ escrow ví tài xế lúc lấy hàng. */
  declaredValue?: number;
  /** Id người dùng IAM của doanh nghiệp đặt đơn — đích đến khi tất toán tiền thu hộ. */
  businessUserId?: string;
}

export interface ManifestStopInputDto {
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
  codAmount?: number;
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
}

export class AutoDispatchPlanRequest {
  zoneId?: string;
  maxOrders?: number;
  orderIds?: string[];
  orders?: OrderInputDto[];
  vehicles?: VehicleInputDto[];
}

export class AddonOfferDecisionDto {
  /**
   * Temporary ownership check until Dispatcher consumes the IAM JWT directly.
   * The mobile app always sends the id from its authenticated driver profile.
   */
  driverId: string;
}
