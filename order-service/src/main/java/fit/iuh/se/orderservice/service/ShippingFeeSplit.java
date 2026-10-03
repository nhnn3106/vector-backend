package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.ShipmentUnit;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;

/**
 * Chia một khoản cước của đơn cho một nhóm kiện (một tài xế, các kiện huỷ…).
 *
 * <p>Phí kiện dễ vỡ thuộc riêng các kiện dễ vỡ: chia đều cho chúng; nhóm không có
 * kiện dễ vỡ không nhận phần này. Phần còn lại chia theo giá trị khai báo, không
 * kiện nào khai giá trị thì theo số kiện. Đơn không có phí dễ vỡ chia y như trước.
 * Phải khớp dispatcher-service {@code shippingFeeShare} — đó là số phí ship app
 * tài xế bảo thu ở điểm giao COD.
 */
public final class ShippingFeeSplit {
    private ShippingFeeSplit() {
    }

    /**
     * Phần phí dễ vỡ nằm trong {@code amount} ({@code amount} là cước đã trừ ưu đãi hạng
     * hoặc cước gốc): phí dễ vỡ (trước ưu đãi) nhân cùng tỉ lệ ưu đãi với cả cước.
     */
    public static BigDecimal fragilePortion(BigDecimal amount, Order order) {
        BigDecimal fragileFee = order.getFragileFee();
        if (amount == null || amount.signum() <= 0 || fragileFee == null || fragileFee.signum() <= 0) {
            return BigDecimal.ZERO;
        }
        BigDecimal base = order.getBaseShippingFee() != null ? order.getBaseShippingFee() : order.getShippingFee();
        if (base == null || base.signum() <= 0) {
            return fragileFee.min(amount);
        }
        return fragileFee.multiply(amount).divide(base, 2, RoundingMode.HALF_UP).min(amount);
    }

    public static BigDecimal share(BigDecimal amount, BigDecimal fragileAmount,
                                   BigDecimal totalDeclaredValue, int totalUnits, int totalFragileUnits,
                                   BigDecimal partDeclaredValue, int partUnits, int partFragileUnits) {
        if (amount == null) {
            return BigDecimal.ZERO;
        }
        BigDecimal fragile = totalFragileUnits > 0 && fragileAmount != null ? fragileAmount : BigDecimal.ZERO;
        BigDecimal fragilePart = totalFragileUnits > 0
                ? fragile.multiply(BigDecimal.valueOf(partFragileUnits))
                        .divide(BigDecimal.valueOf(totalFragileUnits), 2, RoundingMode.HALF_UP)
                : BigDecimal.ZERO;
        BigDecimal rest = amount.subtract(fragile);
        BigDecimal restPart;
        if (totalDeclaredValue != null && totalDeclaredValue.signum() > 0) {
            restPart = rest.multiply(partDeclaredValue).divide(totalDeclaredValue, 2, RoundingMode.HALF_UP);
        } else if (totalUnits > 0) {
            restPart = rest.multiply(BigDecimal.valueOf(partUnits)).divide(BigDecimal.valueOf(totalUnits), 2, RoundingMode.HALF_UP);
        } else {
            restPart = rest;
        }
        return fragilePart.add(restPart);
    }

    public static int fragileUnits(List<ShipmentUnit> units) {
        return (int) units.stream()
                .filter(unit -> unit.getOrderItem() != null && Boolean.TRUE.equals(unit.getOrderItem().getIsFragile()))
                .count();
    }
}
