import { codAmountFor } from './manifest-stop-cod-amount.subscriber';

describe('codAmountFor', () => {
  const byUnit = { u1: 200000, u2: 0, u3: 300000 };

  it('cộng tiền hàng đúng các kiện của stop (kiện đã thanh toán = 0)', () => {
    expect(codAmountFor(['u1', 'u2'], byUnit)).toBe(200000);
  });

  it('stop chỉ gồm kiện đã thanh toán thì không thu tiền hàng', () => {
    expect(codAmountFor(['u2'], byUnit)).toBe(0);
  });

  it('stop không có shipmentUnitIds = cả đơn', () => {
    expect(codAmountFor(null, byUnit)).toBe(500000);
  });

  it('thiếu số của một kiện thì trả null để app dùng cách tính cũ', () => {
    expect(codAmountFor(['u1', 'u9'], byUnit)).toBeNull();
  });

  it('đơn cũ không có unitCodValues thì null', () => {
    expect(codAmountFor(['u1'], null)).toBeNull();
  });

  it('1đ và giá trị lớn tính đúng', () => {
    expect(codAmountFor(['a', 'b'], { a: 1, b: 999999999 })).toBe(1000000000);
  });
});
