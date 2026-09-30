/**
 * Phần phí ship của một nhóm kiện (một hoặc vài kiện của cùng một đơn).
 *
 * Đơn nhiều kiện có thể bị chia cho nhiều xe. Mỗi điểm dừng chỉ được mang tiền
 * của đúng các kiện tài xế đó chở: nếu mang nguyên phí ship và tiền hàng của cả
 * đơn, app bảo MỖI tài xế thu đủ cả đơn ở điểm giao COD, người nhận bị đòi tiền
 * nhiều lần, còn tất toán thì lại chỉ tính phần của từng người.
 *
 * Tỉ lệ phải khớp order-service `FleetEventListener#driverShare` (tất toán):
 * theo giá trị khai báo; không kiện nào khai giá trị thì theo số kiện.
 * Làm tròn 2 chữ số giống bên đó.
 */
export function shippingFeeShare(
  orderShippingFee: number | null | undefined,
  orderDeclaredValue: number,
  orderUnitCount: number,
  partDeclaredValue: number,
  partUnitCount: number,
): number {
  const fee = Number(orderShippingFee) || 0;
  if (fee <= 0) return 0;
  if (partUnitCount >= orderUnitCount) return fee;
  const ratio =
    orderDeclaredValue > 0
      ? partDeclaredValue / orderDeclaredValue
      : orderUnitCount > 0
        ? partUnitCount / orderUnitCount
        : 1;
  return Math.round(fee * ratio * 100) / 100;
}
