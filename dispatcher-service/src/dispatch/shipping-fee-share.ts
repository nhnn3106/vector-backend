/**
 * Phần phí ship của một nhóm kiện (một hoặc vài kiện của cùng một đơn).
 *
 * Đơn nhiều kiện có thể bị chia cho nhiều xe. Mỗi điểm dừng chỉ được mang tiền
 * của đúng các kiện tài xế đó chở: nếu mang nguyên phí ship và tiền hàng của cả
 * đơn, app bảo MỖI tài xế thu đủ cả đơn ở điểm giao COD, người nhận bị đòi tiền
 * nhiều lần, còn tất toán thì lại chỉ tính phần của từng người.
 *
 * Tỉ lệ phải khớp order-service `ShippingFeeSplit` (tất toán): phí kiện dễ vỡ
 * chia đều cho các kiện dễ vỡ; phần còn lại theo giá trị khai báo, không kiện
 * nào khai giá trị thì theo số kiện. Làm tròn 2 chữ số giống bên đó.
 */
export interface FragileFeeSplit {
  /** Phần phí dễ vỡ nằm trong orderShippingFee (xem fragileFeePortion). */
  fee: number;
  /** Số kiện dễ vỡ của cả đơn / của nhóm này. */
  orderUnits: number;
  partUnits: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Phần phí dễ vỡ nằm trong cước đã trừ ưu đãi hạng: phí dễ vỡ (trước ưu đãi)
 * nhân cùng tỉ lệ ưu đãi với cả cước. Đơn không có phí dễ vỡ thì 0.
 */
export function fragileFeePortion(
  shippingFee: number | null | undefined,
  baseShippingFee: number | null | undefined,
  fragileFee: number | null | undefined,
): number {
  const fragile = Number(fragileFee) || 0;
  const fee = Number(shippingFee) || 0;
  if (fragile <= 0 || fee <= 0) return 0;
  const base = Number(baseShippingFee) || 0;
  if (base <= 0) return Math.min(fragile, fee);
  return round2((fragile * fee) / base);
}

export function shippingFeeShare(
  orderShippingFee: number | null | undefined,
  orderDeclaredValue: number,
  orderUnitCount: number,
  partDeclaredValue: number,
  partUnitCount: number,
  fragile?: FragileFeeSplit,
): number {
  const fee = Number(orderShippingFee) || 0;
  if (fee <= 0) return 0;
  if (partUnitCount >= orderUnitCount) return fee;
  const fragileFee = fragile && fragile.orderUnits > 0 ? Math.min(fragile.fee, fee) : 0;
  const fragilePart = fragileFee > 0 ? round2((fragileFee * fragile!.partUnits) / fragile!.orderUnits) : 0;
  const rest = fee - fragileFee;
  const ratio =
    orderDeclaredValue > 0
      ? partDeclaredValue / orderDeclaredValue
      : orderUnitCount > 0
        ? partUnitCount / orderUnitCount
        : 1;
  return round2(fragilePart + round2(rest * ratio));
}
