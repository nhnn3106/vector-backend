import { shippingFeeShare } from './shipping-fee-share';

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
