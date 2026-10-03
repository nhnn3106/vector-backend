/**
 * Cờ hàng đặc thù (dễ vỡ / giữ thẳng đứng / nhiệt độ) và năng lực lạnh của xe,
 * đọc từ payload order-service / fleet-service để đưa sang AI Routing.
 *
 * Mọi field đều có giá trị mặc định an toàn (hàng thường, xe không lạnh) nên
 * đơn/xe cũ chưa có field mới vẫn đi như trước. Xem PLAN_XeChuyenDung_HangDacThu.md.
 */
export type TemperatureRequirement = 'AMBIENT' | 'CHILLED' | 'FROZEN';
export type Refrigeration = 'NONE' | 'CHILLED' | 'FROZEN';

export interface CargoRequirements {
  fragile: boolean;
  keepUpright: boolean;
  temperatureRequirement: TemperatureRequirement;
}

const TEMPERATURE_RANK: Record<TemperatureRequirement, number> = {
  AMBIENT: 0,
  CHILLED: 1,
  FROZEN: 2,
};

function toTemperature(value: unknown): TemperatureRequirement {
  return value === 'CHILLED' || value === 'FROZEN' ? value : 'AMBIENT';
}

/** Cờ của một món hàng (OrderItem), dùng cho từng kiện (shipment unit). */
export function itemCargoRequirements(item: any): CargoRequirements {
  return {
    fragile: item?.isFragile === true,
    keepUpright: item?.keepUpright === true,
    temperatureRequirement: toTemperature(item?.temperatureRequirement),
  };
}

/**
 * Cờ gộp cho đơn kiểu cũ (route cả đơn như một khối): có món dễ vỡ / cần đứng
 * thì cả khối như vậy, nhiệt độ lấy mức lạnh nhất.
 */
export function mergedCargoRequirements(items: any[]): CargoRequirements {
  return (items || []).map(itemCargoRequirements).reduce<CargoRequirements>(
    (acc, cur) => ({
      fragile: acc.fragile || cur.fragile,
      keepUpright: acc.keepUpright || cur.keepUpright,
      temperatureRequirement:
        TEMPERATURE_RANK[cur.temperatureRequirement] > TEMPERATURE_RANK[acc.temperatureRequirement]
          ? cur.temperatureRequirement
          : acc.temperatureRequirement,
    }),
    { fragile: false, keepUpright: false, temperatureRequirement: 'AMBIENT' },
  );
}

/**
 * Năng lực lạnh của xe chỉ có hiệu lực khi admin đã duyệt
 * (`refrigerationVerified`); chưa duyệt thì xe được coi là xe thường.
 */
export function vehicleRefrigeration(vehicle: any): Refrigeration {
  if (vehicle?.refrigerationVerified !== true) return 'NONE';
  const value = vehicle?.refrigeration;
  return value === 'CHILLED' || value === 'FROZEN' ? value : 'NONE';
}

const REFRIGERATION_RANK: Record<Refrigeration, number> = { NONE: 0, CHILLED: 1, FROZEN: 2 };

/** Thứ tự dispatch khi một lượt có nhiều mức nhiệt: lạnh trước để giữ xe lạnh (hiếm) cho hàng lạnh. */
export const TEMPERATURE_ORDER: TemperatureRequirement[] = ['FROZEN', 'CHILLED', 'AMBIENT'];

/** Xe chở được mức nhiệt này: NONE→thường; CHILLED (bảo ôn)→thường/mát; FROZEN→mọi mức. */
export function canCarry(refrigeration: Refrigeration | undefined, temperature: TemperatureRequirement | undefined): boolean {
  return REFRIGERATION_RANK[refrigeration || 'NONE'] >= TEMPERATURE_RANK[temperature || 'AMBIENT'];
}

/** Mức nhiệt của một lượt/chuyến: mức lạnh nhất trong các kiện (mỗi lượt vốn chỉ một mức). */
export function lotTemperature(orders: { temperatureRequirement?: TemperatureRequirement }[]): TemperatureRequirement {
  return (orders || []).reduce<TemperatureRequirement>((acc, order) => {
    const t = toTemperature(order?.temperatureRequirement);
    return TEMPERATURE_RANK[t] > TEMPERATURE_RANK[acc] ? t : acc;
  }, 'AMBIENT');
}

export const TEMPERATURE_LABELS: Record<TemperatureRequirement, string> = {
  AMBIENT: 'hàng thường',
  CHILLED: 'hàng mát 0–8°C',
  FROZEN: 'hàng đông ≤ −18°C',
};

/** Cờ của một kiện trong event order.created (ShipmentUnitDispatchDto). */
export function unitCargoRequirements(unit: any): CargoRequirements {
  return {
    fragile: unit?.fragile === true,
    keepUpright: unit?.keepUpright === true,
    temperatureRequirement: toTemperature(unit?.temperatureRequirement),
  };
}

/** Thông số từng kiện lưu trên dispatcher_orders/manifest_stops để dựng lại kiện khi điều phối lại sau sự cố. */
export interface UnitSpec extends CargoRequirements {
  weightKg?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
}

export function unitSpecsOf(shipmentUnits: any[] | undefined): Record<string, UnitSpec> | null {
  if (!Array.isArray(shipmentUnits)) return null;
  const specs: Record<string, UnitSpec> = {};
  for (const unit of shipmentUnits) {
    if (!unit?.shipmentUnitId) continue;
    specs[unit.shipmentUnitId] = {
      ...unitCargoRequirements(unit),
      weightKg: Number(unit.weightKg) || undefined,
      lengthCm: Number(unit.lengthCm) || undefined,
      widthCm: Number(unit.widthCm) || undefined,
      heightCm: Number(unit.heightCm) || undefined,
    };
  }
  return Object.keys(specs).length > 0 ? specs : null;
}
