package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Tiền hàng tài xế thu (codValue) theo cờ "Đã thanh toán", độc lập với COD/PREPAID. */
class GoodsCollectionTest {

    private static OrderItem item(String declared, int quantity, Boolean paid) {
        return OrderItem.builder().declaredValue(declared == null ? null : new BigDecimal(declared))
                .quantity(quantity).goodsPaid(paid).build();
    }

    @Test
    void unpaidItemIsCollectedPaidItemIsNot() {
        assertEquals(0, new BigDecimal("250000").compareTo(GoodsCollection.codValue(item("250000", 1, false))));
        assertEquals(0, BigDecimal.ZERO.compareTo(GoodsCollection.codValue(item("250000", 1, true))));
    }

    @Test
    void nullFlagMeansNotPaidAndNullValueMeansZero() {
        assertEquals(0, new BigDecimal("1").compareTo(GoodsCollection.codValue(item("1", 1, null))));
        assertEquals(0, BigDecimal.ZERO.compareTo(GoodsCollection.codValue(item(null, 1, false))));
    }

    @Test
    void orderTotalMultipliesByQuantityAndSkipsPaidItems() {
        Order order = Order.builder().paymentMethod("PREPAID")
                .items(List.of(item("200000", 2, false), item("300000", 1, true), item("999999999", 1, false)))
                .build();
        assertEquals(0, new BigDecimal("1000399999").compareTo(GoodsCollection.computeTotalCodValue(order)));
    }

    @Test
    void allPaidOrderHasNothingToCollect() {
        Order order = Order.builder().paymentMethod("COD")
                .items(List.of(item("200000", 3, true), item("100000", 1, true))).build();
        assertEquals(0, BigDecimal.ZERO.compareTo(GoodsCollection.computeTotalCodValue(order)));
    }

    @Test
    void unitsSumByTheirItem() {
        OrderItem unpaid = item("200000", 2, false);
        OrderItem paid = item("300000", 1, true);
        List<ShipmentUnit> units = List.of(
                ShipmentUnit.builder().orderItem(unpaid).build(),
                ShipmentUnit.builder().orderItem(unpaid).build(),
                ShipmentUnit.builder().orderItem(paid).build());
        assertEquals(0, new BigDecimal("400000").compareTo(GoodsCollection.sumCodValue(units)));
    }
}
