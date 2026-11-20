package fit.iuh.se.orderservice.realtime;

import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * Facade đẩy realtime đơn hàng. Chỉ phát sự kiện nội bộ; {@link OrderRealtimeStompRelay}
 * sẽ đẩy STOMP sau khi transaction commit (hoặc ngay nếu không có transaction).
 */
@Component
@RequiredArgsConstructor
public class OrderRealtimeNotifier {

    private final ApplicationEventPublisher publisher;

    public void publish(OrderRealtimeEvent event) {
        publisher.publishEvent(event);
    }
}
