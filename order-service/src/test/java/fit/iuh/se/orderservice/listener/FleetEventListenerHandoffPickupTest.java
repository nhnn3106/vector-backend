package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.PickupProgress;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitHandoffRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import fit.iuh.se.orderservice.service.DeliveryOutcomeService;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.TierService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.JdbcTemplate;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import org.springframework.web.client.RestTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Bàn giao sau tai nạn: kiện đã IN_TRANSIT và đã đứng tên tài xế thay thế từ
 * lúc nhận chuyến; mốc "tài xế mới lấy hàng" vẫn phải có trong lịch sử.
 */
@ExtendWith(MockitoExtension.class)
class FleetEventListenerHandoffPickupTest {

    @Mock private OrderRepository orderRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;
    @Mock private RestTemplate restTemplate;
    @Mock private OrderRealtimeNotifier orderRealtimeNotifier;
    @Mock private OrderEventPublisher orderEventPublisher;
    @Mock private DriverEscrowService driverEscrowService;
    @Mock private JdbcTemplate jdbcTemplate;
    @Mock private DeliveryOutcomeService deliveryOutcomeService;
    @Mock private TierService tierService;
    @Mock private ShipmentUnitHandoffRepository shipmentUnitHandoffRepository;

    @InjectMocks private FleetEventListener listener;

    @org.junit.jupiter.api.BeforeEach
    void wirePaymentGateway() {
        org.springframework.test.util.ReflectionTestUtils.setField(listener, "paymentGateway",
                fit.iuh.se.orderservice.client.TestGateways.payment(restTemplate, "http://payment"));
    }

    @Test
    void recordsReplacementDriverPickupOfInTransitUnitWithoutChangingIt() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        UUID newDriverId = UUID.randomUUID();
        Order order = Order.builder().id(orderId).status(OrderStatus.ASSIGNED).shipmentUnits(new ArrayList<>()).build();
        ShipmentUnit unit = ShipmentUnit.builder()
                .id(unitId)
                .unitCode("ORD-1-P001")
                .status(ShipmentUnitStatus.IN_TRANSIT)
                .pickupProgress(PickupProgress.COMPLETED)
                .driverId(newDriverId)
                .build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);

        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(jdbcTemplate.update(any(String.class), any(UUID.class))).thenReturn(1);
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());

        listener.handleTaskStatusChanged(TaskStatusChangedEvent.builder()
                .eventId(UUID.randomUUID())
                .eventType("task.status.changed")
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(unitId))
                .driverId(newDriverId)
                .taskType("PICKUP")
                .previousStatus("ARRIVED")
                .newStatus("COMPLETED")
                .build());

        ArgumentCaptor<OrderHistory> captor = ArgumentCaptor.forClass(OrderHistory.class);
        verify(orderHistoryRepository).save(captor.capture());
        OrderHistory history = captor.getValue();
        assertEquals(unitId, history.getShipmentUnitId());
        assertEquals(newDriverId, history.getDriverId());
        assertEquals("PICKUP", history.getTaskType());
        assertEquals("COMPLETED", history.getTaskStatus());
        assertEquals(OrderStatus.IN_TRANSIT, history.getStatus());
        // Chỉ ghi timeline: kiện/đơn giữ nguyên, không tất toán lại.
        assertEquals(ShipmentUnitStatus.IN_TRANSIT, unit.getStatus());
        verify(shipmentUnitRepository, never()).saveAll(any());
    }
}
