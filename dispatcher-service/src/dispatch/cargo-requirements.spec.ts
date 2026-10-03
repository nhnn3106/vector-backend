import {
  itemCargoRequirements,
  mergedCargoRequirements,
  vehicleRefrigeration,
} from './cargo-requirements';

describe('itemCargoRequirements', () => {
  it('đọc cờ dễ vỡ / giữ thẳng đứng / nhiệt độ của món hàng', () => {
    expect(
      itemCargoRequirements({ isFragile: true, keepUpright: true, temperatureRequirement: 'FROZEN' }),
    ).toEqual({ fragile: true, keepUpright: true, temperatureRequirement: 'FROZEN' });
  });

  it('món hàng cũ chưa có field mới thì là hàng thường', () => {
    expect(itemCargoRequirements({ isFragile: null })).toEqual({
      fragile: false,
      keepUpright: false,
      temperatureRequirement: 'AMBIENT',
    });
    expect(itemCargoRequirements(undefined).temperatureRequirement).toBe('AMBIENT');
  });

  it('giá trị nhiệt độ lạ thì coi như hàng thường', () => {
    expect(itemCargoRequirements({ temperatureRequirement: '-18' }).temperatureRequirement).toBe('AMBIENT');
  });
});

describe('mergedCargoRequirements', () => {
  it('gộp cả đơn: có món dễ vỡ thì cả khối dễ vỡ, nhiệt độ lấy mức lạnh nhất', () => {
    expect(
      mergedCargoRequirements([
        { isFragile: false, temperatureRequirement: 'CHILLED' },
        { isFragile: true, temperatureRequirement: 'FROZEN' },
        { keepUpright: true },
      ]),
    ).toEqual({ fragile: true, keepUpright: true, temperatureRequirement: 'FROZEN' });
  });

  it('không có món nào thì là hàng thường', () => {
    expect(mergedCargoRequirements([])).toEqual({
      fragile: false,
      keepUpright: false,
      temperatureRequirement: 'AMBIENT',
    });
  });
});

describe('vehicleRefrigeration', () => {
  it('chỉ có hiệu lực khi admin đã duyệt', () => {
    expect(vehicleRefrigeration({ refrigeration: 'FROZEN', refrigerationVerified: true })).toBe('FROZEN');
    expect(vehicleRefrigeration({ refrigeration: 'FROZEN', refrigerationVerified: false })).toBe('NONE');
    expect(vehicleRefrigeration({ refrigeration: 'CHILLED' })).toBe('NONE');
  });

  it('xe cũ chưa có field thì là xe thường', () => {
    expect(vehicleRefrigeration({ maxWeight: 1000 })).toBe('NONE');
    expect(vehicleRefrigeration({ refrigeration: 'WEIRD', refrigerationVerified: true })).toBe('NONE');
  });
});
