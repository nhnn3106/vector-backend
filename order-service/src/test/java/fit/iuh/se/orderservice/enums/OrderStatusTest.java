package fit.iuh.se.orderservice.enums;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.Map;
import org.junit.jupiter.api.Test;

class OrderStatusTest {

    private static final String DEFAULT = "Đơn hàng có cập nhật mới.";

    @Test
    void customerMessageCoversAll16Values() {
        Map<OrderStatus, String> expected = Map.of(
                OrderStatus.PICKED_UP, "Đơn hàng đã được lấy thành công.",
                OrderStatus.IN_TRANSIT, "Đơn hàng đang trên đường giao.",
                OrderStatus.DELIVERED, "Đơn hàng đã giao thành công.",
                OrderStatus.PARTIALLY_DELIVERED, "Một phần đơn hàng đã được giao thành công.",
                OrderStatus.DELAYED, "Đơn hàng đang bị trễ.",
                OrderStatus.RETURNING, "Đơn hàng đang được hoàn trả.",
                OrderStatus.RETURNED, "Hàng đã được hoàn về điểm lấy.",
                OrderStatus.CANCELED, "Đơn hàng đã bị huỷ.",
                OrderStatus.LOST, "Kiện hàng của đơn đã bị thất lạc, hồ sơ bồi thường đang được xử lý.");
        assertEquals(16, OrderStatus.values().length);
        for (OrderStatus status : OrderStatus.values()) {
            assertEquals(expected.getOrDefault(status, DEFAULT), status.customerMessage(), status.name());
        }
    }
}
