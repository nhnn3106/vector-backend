export interface LocationDto {
  lat: number;
  lng: number;
  address?: string;
}

export interface OrderInputDto {
  orderId: string;
  orderCode?: string;
  weightKg?: number;
  volumeCbm?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  pickup: LocationDto;
  delivery: LocationDto;
}

export interface ManifestStopInputDto {
  sequence: number;
  orderId: string;
  orderCode?: string;
  type: 'PICKUP' | 'DELIVERY';
  address?: string;
  lat: number;
  lng: number;
  weightKg?: number;
  volumeCbm?: number;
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
