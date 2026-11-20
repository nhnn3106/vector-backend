package fit.iuh.se.orderservice.realtime;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import java.util.Map;

@Slf4j
@Component
@RequiredArgsConstructor
public class OrderRealtimeStompRelay {

    private final SimpMessagingTemplate messagingTemplate;

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void relay(OrderRealtimeEvent event) {
        try {
            Map<String, String> payload = event.toPayload();
            messagingTemplate.convertAndSend("/topic/orders/" + event.orderId(), (Object) payload);
            if (event.customerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + event.customerId() + "/orders", (Object) payload);
            }
        } catch (Exception e) {
            log.error("Failed to push WebSocket event for order {}: {}", event.orderId(), e.getMessage());
        }
    }
}
