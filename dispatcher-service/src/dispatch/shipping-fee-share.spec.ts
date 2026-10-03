import { fragileFeePortion, shippingFeeShare } from './shipping-fee-share';

describe('shippingFeeShare', () => {
  it('chia phí ship theo giá trị khai báo của các kiện', () => {
    // Đơn 20.000đ, kiện 600.000đ + 200.000đ chia cho 2 xe.
    expect(shippingFeeShare(20_000, 800_000, 2, 600_000, 1)).toBe(15_000);
    expect(shippingFeeShare(20_000, 800_000, 2, 200_000, 1)).toBe(5_000);
  });

  it('không kiện nào khai giá trị thì chia theo số kiện', () => {
    expect(shippingFeeShare(26_000, 0, 3, 0, 1)).toBe(8_666.67);
    expect(shippingFeeShare(26_000, 0, 3, 0, 2)).toBe(17_333.33);
  });

  it('nhóm gồm mọi kiện của đơn thì nhận nguyên phí ship', () => {
    expect(shippingFeeShare(20_000, 800_000, 2, 800_000, 2)).toBe(20_000);
    expect(shippingFeeShare(20_000, 0, 1, 0, 1)).toBe(20_000);
  });

  it('không có phí ship thì bằng 0', () => {
    expect(shippingFeeShare(null, 800_000, 2, 600_000, 1)).toBe(0);
    expect(shippingFeeShare(undefined, 800_000, 2, 600_000, 1)).toBe(0);
  });
});

describe('shippingFeeShare — phí dễ vỡ thuộc riêng kiện dễ vỡ', () => {
  // Đơn 55.000đ = 50.000 cước + 5.000 phí 1 kiện dễ vỡ; 2 kiện cùng khai 300.000đ, chia 2 xe.
  const fragile = (partUnits: number) => ({ fee: 5_000, orderUnits: 1, partUnits });

  it('xe chở kiện dễ vỡ nhận cả phí dễ vỡ, xe kia không', () => {
    expect(shippingFeeShare(55_000, 600_000, 2, 300_000, 1, fragile(1))).toBe(30_000);
    expect(shippingFeeShare(55_000, 600_000, 2, 300_000, 1, fragile(0))).toBe(25_000);
  });

  it('cộng các phần lại đúng bằng cước cả đơn', () => {
    expect(shippingFeeShare(55_000, 600_000, 2, 300_000, 1, fragile(1)) + shippingFeeShare(55_000, 600_000, 2, 300_000, 1, fragile(0))).toBe(55_000);
  });

  it('đơn không có phí dễ vỡ giữ nguyên cách chia cũ', () => {
    expect(shippingFeeShare(20_000, 800_000, 2, 600_000, 1, { fee: 0, orderUnits: 0, partUnits: 0 })).toBe(15_000);
  });

  it('phí dễ vỡ trên cước đã trừ ưu đãi hạng theo cùng tỉ lệ', () => {
    // Cước gốc 60.000 (gồm 5.000 dễ vỡ), ưu đãi 5% -> 57.000; phần dễ vỡ = 5.000 × 57/60 = 4.750.
    expect(fragileFeePortion(57_000, 60_000, 5_000)).toBe(4_750);
    expect(fragileFeePortion(57_000, 60_000, null)).toBe(0);
    expect(fragileFeePortion(57_000, null, 5_000)).toBe(5_000);
  });
});
