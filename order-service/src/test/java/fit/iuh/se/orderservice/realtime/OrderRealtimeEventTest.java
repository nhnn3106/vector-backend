package fit.iuh.se.orderservice.realtime;

import fit.iuh.se.orderservice.enums.OrderStatus;
import org.junit.jupiter.api.Test;

import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;

class OrderRealtimeEventTest {

    @Test
    void statusChangedPayloadMatchesLegacyMap() {
        UUID orderId = UUID.randomUUID();
        UUID driverId = UUID.randomUUID();
        var event = OrderRealtimeEvent.statusChanged(orderId, UUID.randomUUID(), OrderStatus.DELAYED, driverId);
        assertEquals(Map.of(
                "orderId", orderId.toString(),
                "status", "DELAYED",
                "driverId", driverId.toString()), event.toPayload());
    }

    @Test
    void statusChangedWithoutDriverUsesEmptyString() {
        UUID orderId = UUID.randomUUID();
        var event = OrderRealtimeEvent.statusChanged(orderId, null, OrderStatus.DELAYED, null);
        assertEquals(Map.of("orderId", orderId.toString(), "status", "DELAYED", "driverId", ""), event.toPayload());
    }

    @Test
    void dispatchAttentionPayloadMatchesLegacyMap() {
        UUID orderId = UUID.randomUUID();
        var event = OrderRealtimeEvent.dispatchAttention(orderId, OrderStatus.DELAYED, "lý do");
        assertEquals(Map.of(
                "orderId", orderId.toString(),
                "status", "DELAYED",
                "eventType", "DISPATCH_ATTENTION",
                "message", "lý do"), event.toPayload());
    }
}
