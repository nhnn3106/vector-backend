package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.*;
import org.mockito.junit.jupiter.MockitoExtension;
import fit.iuh.se.orderservice.realtime.OrderRealtimeEvent;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import java.util.Optional;
import java.util.UUID;
import static org.mockito.Mockito.*;

/**
 * Thời điểm đẩy (sau commit, không đẩy khi rollback, lỗi socket không ảnh hưởng nghiệp vụ)
 * nay do OrderRealtimeStompRelay lo và được kiểm trong OrderRealtimeStompRelayTest.
 * Ở đây chỉ kiểm service phát đúng sự kiện realtime khi gán tài xế.
 */
@ExtendWith(MockitoExtension.class)
class AssignmentStatusNotificationTest {
    @Mock OrderRepository orders;
    @Mock OrderHistoryRepository histories;
    @Mock OrderMapper mapper;
    @Mock OrderRealtimeNotifier notifier;
    @InjectMocks OrderServiceImpl service;

    @Test void assignmentPublishesRealtimeEvent() {
        Order order = Order.builder().id(UUID.randomUUID()).status(OrderStatus.CREATED).build();
        UUID driverId = UUID.randomUUID();
        when(orders.findById(order.getId())).thenReturn(Optional.of(order));
        when(orders.save(order)).thenReturn(order);
        service.updateOrderStatus(order.getId(), UpdateOrderStatusRequest.builder()
                .status(OrderStatus.ASSIGNED).driverId(driverId).build());
        verify(notifier).publish(OrderRealtimeEvent.statusChanged(order.getId(), null, OrderStatus.ASSIGNED, driverId));
    }
}
