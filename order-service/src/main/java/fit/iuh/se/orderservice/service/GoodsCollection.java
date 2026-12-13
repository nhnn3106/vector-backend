package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;

import java.math.BigDecimal;
import java.util.Collection;

/**
 * Tiền hàng tài xế thu của người nhận ("codValue"), tách khỏi giá khai.
 *
 * <p>Giá khai ({@link OrderItem#getDeclaredValue()}) là giá trị hàng — căn cứ giữ
 * ký quỹ và đền bù. Tiền hàng cần thu = giá khai của các quy cách CHƯA được
 * doanh nghiệp đánh dấu "Đã thanh toán" ({@link OrderItem#getGoodsPaid()}), áp
 * cho mọi đơn: {@code paymentMethod} (COD / PREPAID) chỉ còn quyết định ai trả
 * phí ship.
 */
public final class GoodsCollection {

    private GoodsCollection() {
    }

    public static BigDecimal declaredValue(OrderItem item) {
        return item != null && item.getDeclaredValue() != null ? item.getDeclaredValue() : BigDecimal.ZERO;
    }

    public static boolean goodsPaid(OrderItem item) {
        return item != null && Boolean.TRUE.equals(item.getGoodsPaid());
    }

    /** Tiền hàng cần thu của MỘT kiện vật lý thuộc quy cách này. */
    public static BigDecimal codValue(OrderItem item) {
        return goodsPaid(item) ? BigDecimal.ZERO : declaredValue(item);
    }

    public static BigDecimal codValue(ShipmentUnit unit) {
        return unit == null ? BigDecimal.ZERO : codValue(unit.getOrderItem());
    }

    public static BigDecimal sumCodValue(Collection<ShipmentUnit> units) {
        return units.stream().map(GoodsCollection::codValue).reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    /** Tổng tiền hàng cần thu cả đơn (theo quy cách × số kiện), không gồm phí ship. */
    public static BigDecimal computeTotalCodValue(Order order) {
        if (order == null || order.getItems() == null) {
            return BigDecimal.ZERO;
        }
        return order.getItems().stream()
                .map(item -> codValue(item).multiply(BigDecimal.valueOf(
                        item.getQuantity() != null ? item.getQuantity() : 0)))
                .reduce(BigDecimal.ZERO, BigDecimal::add);
    }
}
