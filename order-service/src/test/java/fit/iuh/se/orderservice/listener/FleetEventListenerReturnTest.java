package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.client.RestTemplate;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class FleetEventListenerReturnTest {

    @Mock private OrderRepository orderRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;
    @Mock private RestTemplate restTemplate;
    @Mock private SimpMessagingTemplate messagingTemplate;

    @InjectMocks private FleetEventListener listener;

    @Test
    void ignoresADelayedDeliveryEventWhileAUnitIsReturning() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = order(orderId, OrderStatus.RETURNING, unitId, ShipmentUnitStatus.RETURNING);
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());

        listener.handleTaskStatusChanged(event(orderId, unitId, "DELIVERY", "IN_PROGRESS"));

        assertEquals(ShipmentUnitStatus.RETURNING, order.getShipmentUnits().getFirst().getStatus());
        verify(shipmentUnitRepository, never()).saveAll(any());
    }

    @Test
    void closesAReturnAsCanceledWithoutRefundingPayment() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = order(orderId, OrderStatus.RETURNING, unitId, ShipmentUnitStatus.RETURNING);
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));

        listener.handleTaskStatusChanged(event(orderId, unitId, "RETURN", "SUCCESS"));

        assertEquals(ShipmentUnitStatus.CANCELED, order.getShipmentUnits().getFirst().getStatus());
        assertEquals(OrderStatus.CANCELED, order.getStatus());
        verify(restTemplate, never()).postForEntity(any(String.class), any(), any(Class.class));
    }

    private Order order(UUID orderId, OrderStatus orderStatus, UUID unitId, ShipmentUnitStatus unitStatus) {
        Order order = Order.builder().id(orderId).status(orderStatus).shipmentUnits(new java.util.ArrayList<>()).build();
        ShipmentUnit unit = ShipmentUnit.builder().id(unitId).unitCode("UNIT-001").status(unitStatus).build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        return order;
    }

    private TaskStatusChangedEvent event(UUID orderId, UUID unitId, String taskType, String status) {
        return TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(unitId))
                .driverId(UUID.randomUUID())
                .taskType(taskType)
                .newStatus(status)
                .build();
    }
}
