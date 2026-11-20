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
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class FleetEventListenerHistoryMetadataTest {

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
    void fansOutStableSourceMetadataAndDeduplicatesEventDelivery() {
        UUID orderId = UUID.randomUUID();
        UUID driverId = UUID.randomUUID();
        List<UUID> unitIds = List.of(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID());
        Order order = orderWithUnits(orderId, unitIds);
        UUID firstEventId = UUID.randomUUID();
        UUID taskId = UUID.randomUUID();
        TaskStatusChangedEvent inProgress = event(
                firstEventId, taskId, orderId, unitIds, driverId, "PENDING", "IN_PROGRESS");

        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(jdbcTemplate.update(any(String.class), any(UUID.class))).thenReturn(1, 0, 1);
        when(shipmentUnitRepository.findByIdIn(unitIds)).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());

        listener.handleTaskStatusChanged(inProgress);
        listener.handleTaskStatusChanged(inProgress);

        UUID secondEventId = UUID.randomUUID();
        TaskStatusChangedEvent arrived = event(
                secondEventId, taskId, orderId, unitIds, driverId, "IN_PROGRESS", "ARRIVED");
        listener.handleTaskStatusChanged(arrived);

        ArgumentCaptor<OrderHistory> captor = ArgumentCaptor.forClass(OrderHistory.class);
        verify(orderHistoryRepository, times(8)).save(captor.capture());
        List<OrderHistory> histories = captor.getAllValues();
        List<OrderHistory> firstFanOut = histories.subList(0, 4);
        List<OrderHistory> secondFanOut = histories.subList(4, 8);

        assertFanOut(firstFanOut, firstEventId, taskId, "PENDING", "IN_PROGRESS", unitIds);
        assertFanOut(secondFanOut, secondEventId, taskId, "IN_PROGRESS", "ARRIVED", unitIds);
        assertEquals(Set.of(firstEventId, secondEventId),
                histories.stream().map(OrderHistory::getSourceEventId).collect(java.util.stream.Collectors.toSet()));
        verify(shipmentUnitRepository, times(1)).saveAll(any());
    }

    private static void assertFanOut(
            List<OrderHistory> histories,
            UUID eventId,
            UUID taskId,
            String previousStatus,
            String taskStatus,
            List<UUID> unitIds) {
        assertEquals(4, histories.size());
        assertEquals(Set.of(eventId), histories.stream()
                .map(OrderHistory::getSourceEventId).collect(java.util.stream.Collectors.toSet()));
        assertEquals(Set.of("task.status.changed"), histories.stream()
                .map(OrderHistory::getSourceEventType).collect(java.util.stream.Collectors.toSet()));
        assertEquals(Set.of(taskId), histories.stream()
                .map(OrderHistory::getTaskId).collect(java.util.stream.Collectors.toSet()));
        assertEquals(Set.of("PICKUP"), histories.stream()
                .map(OrderHistory::getTaskType).collect(java.util.stream.Collectors.toSet()));
        assertEquals(Set.of(taskStatus), histories.stream()
                .map(OrderHistory::getTaskStatus).collect(java.util.stream.Collectors.toSet()));
        assertEquals(Set.of(previousStatus), histories.stream()
                .map(OrderHistory::getPreviousTaskStatus).collect(java.util.stream.Collectors.toSet()));
        assertEquals(Set.copyOf(unitIds), histories.stream()
                .map(OrderHistory::getShipmentUnitId).collect(java.util.stream.Collectors.toSet()));
    }

    private static Order orderWithUnits(UUID orderId, List<UUID> unitIds) {
        Order order = Order.builder()
                .id(orderId)
                .status(OrderStatus.ASSIGNED)
                .shipmentUnits(new ArrayList<>())
                .build();
        for (int index = 0; index < unitIds.size(); index++) {
            ShipmentUnit unit = ShipmentUnit.builder()
                    .id(unitIds.get(index))
                    .unitCode("UNIT-" + (index + 1))
                    .status(ShipmentUnitStatus.ASSIGNED)
                    .pickupProgress(PickupProgress.NOT_STARTED)
                    .build();
            unit.setOrder(order);
            order.getShipmentUnits().add(unit);
        }
        return order;
    }

    private static TaskStatusChangedEvent event(
            UUID eventId,
            UUID taskId,
            UUID orderId,
            List<UUID> unitIds,
            UUID driverId,
            String previousStatus,
            String newStatus) {
        return TaskStatusChangedEvent.builder()
                .eventId(eventId)
                .eventType("task.status.changed")
                .taskId(taskId)
                .orderId(orderId)
                .shipmentUnitIds(unitIds)
                .driverId(driverId)
                .taskType("PICKUP")
                .previousStatus(previousStatus)
                .newStatus(newStatus)
                .build();
    }
}
