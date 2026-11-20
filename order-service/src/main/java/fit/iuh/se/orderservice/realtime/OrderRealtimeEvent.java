package fit.iuh.se.orderservice.realtime;

import fit.iuh.se.orderservice.enums.OrderStatus;

import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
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
        return new OrderRealtimeEvent(orderId, customerId, nameOf(status), driverId, null, null);
    }

    /**
     * Không ném ở nơi phát (thường đang trong transaction nghiệp vụ). Giá trị null
     * làm {@link #toPayload()} ném trong relay và bị nuốt + log, giống code cũ
     * (Map.of trong try/catch).
     */
    private static String nameOf(OrderStatus status) {
        return status != null ? status.name() : null;
    }

    /** Cảnh báo điều phối: chỉ đẩy topic đơn, không đẩy topic khách, không có driverId. */
    public static OrderRealtimeEvent dispatchAttention(UUID orderId, OrderStatus status, String message) {
        return new OrderRealtimeEvent(orderId, null, nameOf(status), null, DISPATCH_ATTENTION, message);
    }

    public Map<String, String> toPayload() {
        // Map.of cũ không nhận null: giữ đúng hành vi đó (ném -> relay bỏ qua lần đẩy).
        Map<String, String> payload = new HashMap<>();
        payload.put("orderId", orderId.toString());
        payload.put("status", Objects.requireNonNull(status, "status"));
        if (eventType == null) {
            payload.put("driverId", driverId != null ? driverId.toString() : "");
        } else {
            payload.put("eventType", eventType);
            payload.put("message", Objects.requireNonNull(message, "message"));
        }
        return payload;
    }
}
