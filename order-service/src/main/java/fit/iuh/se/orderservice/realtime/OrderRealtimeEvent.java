package fit.iuh.se.orderservice.realtime;

import fit.iuh.se.orderservice.enums.OrderStatus;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Sự kiện realtime của đơn hàng, đẩy xuống client qua STOMP sau khi transaction commit.
 * {@code eventType} và {@code message} chỉ có ở sự kiện cảnh báo điều phối.
 */
public record OrderRealtimeEvent(
        UUID orderId,
        UUID customerId,
        String status,
        UUID driverId,
        String eventType,
        String message) {

    public static final String DISPATCH_ATTENTION = "DISPATCH_ATTENTION";

    /** Đổi trạng thái: đẩy cả topic đơn và topic khách (nếu có customerId). */
    public static OrderRealtimeEvent statusChanged(UUID orderId, UUID customerId, OrderStatus status, UUID driverId) {
        return new OrderRealtimeEvent(orderId, customerId, status.name(), driverId, null, null);
    }

    /** Cảnh báo điều phối: chỉ đẩy topic đơn, không đẩy topic khách, không có driverId. */
    public static OrderRealtimeEvent dispatchAttention(UUID orderId, OrderStatus status, String message) {
        return new OrderRealtimeEvent(orderId, null, status.name(), null, DISPATCH_ATTENTION, message);
    }

    public Map<String, String> toPayload() {
        Map<String, String> payload = new HashMap<>();
        payload.put("orderId", orderId.toString());
        payload.put("status", status);
        if (eventType == null) {
            payload.put("driverId", driverId != null ? driverId.toString() : "");
        } else {
            payload.put("eventType", eventType);
            payload.put("message", message);
        }
        return payload;
    }
}
