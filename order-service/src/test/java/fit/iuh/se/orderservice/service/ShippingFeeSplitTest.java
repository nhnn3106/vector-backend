package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Cùng các con số với dispatcher-service shipping-fee-share.spec.ts — hai bên phải chia giống hệt. */
class ShippingFeeSplitTest {

    private static BigDecimal bd(long value) {
        return BigDecimal.valueOf(value);
    }

    private static void assertMoney(long expected, BigDecimal actual) {
        assertEquals(0, bd(expected).compareTo(actual), () -> "expected " + expected + " but was " + actual);
    }

    @Test
    void fragileFeeGoesOnlyToTheFragileUnit() {
        // 55.000 = 50.000 cước + 5.000 phí 1 kiện dễ vỡ; 2 kiện cùng khai 300.000, chia 2 xe.
        BigDecimal withFragile = ShippingFeeSplit.share(bd(55_000), bd(5_000), bd(600_000), 2, 1, bd(300_000), 1, 1);
        BigDecimal withoutFragile = ShippingFeeSplit.share(bd(55_000), bd(5_000), bd(600_000), 2, 1, bd(300_000), 1, 0);
        assertMoney(30_000, withFragile);
        assertMoney(25_000, withoutFragile);
        assertMoney(55_000, withFragile.add(withoutFragile));
    }

    @Test
    void orderWithoutFragileFeeSplitsAsBefore() {
        assertMoney(15_000, ShippingFeeSplit.share(bd(20_000), BigDecimal.ZERO, bd(800_000), 2, 0, bd(600_000), 1, 0));
        // Không kiện nào khai giá trị: theo số kiện.
        assertEquals(0, new BigDecimal("8666.67").compareTo(
                ShippingFeeSplit.share(bd(26_000), BigDecimal.ZERO, BigDecimal.ZERO, 3, 0, BigDecimal.ZERO, 1, 0)));
    }

    @Test
    void fragilePortionFollowsTheTierDiscount() {
        Order order = new Order();
        order.setShippingFee(bd(57_000));
        order.setBaseShippingFee(bd(60_000));
        order.setFragileFee(bd(5_000));
        assertMoney(4_750, ShippingFeeSplit.fragilePortion(bd(57_000), order));  // cước đã trừ 5%
        assertMoney(5_000, ShippingFeeSplit.fragilePortion(bd(60_000), order));  // cước gốc
        order.setFragileFee(null);
        assertMoney(0, ShippingFeeSplit.fragilePortion(bd(57_000), order));
    }

    @Test
    void countsFragileUnitsFromTheirItems() {
        ShipmentUnit fragile = ShipmentUnit.builder().orderItem(OrderItem.builder().isFragile(true).build()).build();
        ShipmentUnit ordinary = ShipmentUnit.builder().orderItem(OrderItem.builder().build()).build();
        assertEquals(1, ShippingFeeSplit.fragileUnits(List.of(fragile, ordinary)));
    }
}
