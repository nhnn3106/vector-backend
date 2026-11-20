package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.AccidentConfirmedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.jdbc.core.JdbcTemplate;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Ký quỹ của tài xế A (gặp tai nạn / hỏng xe khi đang cầm hàng) được giữ tới khi
 * tài xế thay B lấy được hàng ở điểm bàn giao, thay vì hoàn ngay lúc báo sự cố.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class FleetEventListenerHandoffEscrowTest {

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

    private final UUID orderId = UUID.randomUUID();
    private final UUID driverA = UUID.randomUUID();
    private final UUID driverB = UUID.randomUUID();
    private static final BigDecimal VALUE = BigDecimal.valueOf(300_000);

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(listener, "returnFeeRate", new BigDecimal("0.5"));
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(shipmentUnitHandoffRepository.findByOrderIdAndEscrowReleasedAtIsNull(any())).thenReturn(List.of());
    }

    private Order order(ShipmentUnitStatus unitStatus, PickupProgress progress, UUID owner) {
        OrderItem item = OrderItem.builder().declaredValue(VALUE).quantity(1).build();
        Order order = Order.builder().id(orderId).orderCode("ORD-1").status(OrderStatus.IN_TRANSIT)
                .customerId(UUID.randomUUID()).driverId(owner).paymentMethod("PREPAID").paymentStatus("HELD")
                .shippingFee(BigDecimal.valueOf(40_000)).finalAmount(BigDecimal.valueOf(40_000))
                .items(List.of(item)).shipmentUnits(new ArrayList<>()).build();
        order.setContact(OrderContact.builder().senderLat(10.0).senderLng(106.0).receiverLat(10.1).receiverLng(106.0).build());
        ShipmentUnit unit = ShipmentUnit.builder().id(UUID.randomUUID()).unitCode("UNIT-001")
                .status(unitStatus).pickupProgress(progress).orderItem(item).driverId(owner).build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByIdIn(List.of(unit.getId()))).thenReturn(List.of(unit));
        return order;
    }

    private AccidentConfirmedEvent accident(String type, Double lat) {
        return AccidentConfirmedEvent.builder().incidentId(UUID.randomUUID()).driverId(driverA)
                .orderIds(List.of(orderId)).incidentType(type).lat(lat).lng(lat == null ? null : 106.0).build();
    }

    private ShipmentUnitHandoff heldHandoff(ShipmentUnit unit) {
        ShipmentUnitHandoff handoff = ShipmentUnitHandoff.builder().id(UUID.randomUUID())
                .shipmentUnitId(unit.getId()).orderId(orderId).fromDriverId(driverA)
                .direction(ShipmentUnitHandoff.Direction.OUTBOUND).lat(10.03).lng(106.0)
                .createdAt(LocalDateTime.now()).build();
        when(shipmentUnitHandoffRepository.findByOrderIdAndEscrowReleasedAtIsNull(orderId)).thenReturn(List.of(handoff));
        when(shipmentUnitHandoffRepository.findByOrderIdAndFromDriverIdAndEscrowReleasedAtIsNull(orderId, driverA))
                .thenReturn(List.of(handoff));
        return handoff;
    }

    private TaskStatusChangedEvent pickupByB(ShipmentUnit unit) {
        return TaskStatusChangedEvent.builder().taskId(UUID.randomUUID()).orderId(orderId)
                .shipmentUnitIds(List.of(unit.getId())).driverId(driverB)
                .taskType("PICKUP").previousStatus("ARRIVED").newStatus("COMPLETED").build();
    }

    @Test
    void accidentWhileCarryingTheGoodsKeepsTheCrashedDriversEscrow() {
        order(ShipmentUnitStatus.IN_TRANSIT, PickupProgress.COMPLETED, driverA);

        listener.handleAccidentConfirmed(accident("ACCIDENT", 10.03));

        verify(driverEscrowService, never()).refundForDriver(any(), any(), any());
    }

    @Test
    void accidentBeforePickupStillRefundsRightAway() {
        Order order = order(ShipmentUnitStatus.ASSIGNED, PickupProgress.NOT_STARTED, driverA);

        listener.handleAccidentConfirmed(accident("ACCIDENT", 10.03));

        verify(driverEscrowService).refundForDriver(order, driverA, VALUE);
    }

    @Test
    void aBreakdownIsLabelledAsSuchInTheOrderHistory() {
        order(ShipmentUnitStatus.IN_TRANSIT, PickupProgress.COMPLETED, driverA);

        listener.handleAccidentConfirmed(accident("BREAKDOWN", null));

        ArgumentCaptor<OrderHistory> history = ArgumentCaptor.forClass(OrderHistory.class);
        verify(orderHistoryRepository).save(history.capture());
        assertTrue(history.getValue().getDescription().startsWith("[HỎNG XE]"), history.getValue().getDescription());
    }

    @Test
    void replacementPickupAtTheHandoffPointReleasesTheCrashedDriversEscrow() {
        Order order = order(ShipmentUnitStatus.IN_TRANSIT, PickupProgress.COMPLETED, driverB);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        ShipmentUnitHandoff handoff = heldHandoff(unit);
        when(driverEscrowService.refundForDriver(order, driverA, VALUE)).thenReturn(true);

        listener.handleTaskStatusChanged(pickupByB(unit));

        verify(driverEscrowService).refundForDriver(order, driverA, VALUE);
        assertNotNull(handoff.getEscrowReleasedAt());
        verify(shipmentUnitHandoffRepository).saveAll(List.of(handoff));
    }

    @Test
    void aFailedRefundLeavesTheHandoffHeldForALaterRetry() {
        Order order = order(ShipmentUnitStatus.IN_TRANSIT, PickupProgress.COMPLETED, driverB);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        ShipmentUnitHandoff handoff = heldHandoff(unit);
        when(driverEscrowService.refundForDriver(order, driverA, VALUE)).thenReturn(false);

        listener.handleTaskStatusChanged(pickupByB(unit));

        assertNull(handoff.getEscrowReleasedAt());
        verify(shipmentUnitHandoffRepository, never()).saveAll(any());
    }

    @Test
    void theCrashedDriversOwnPickupEventDoesNotReleaseTheirEscrow() {
        Order order = order(ShipmentUnitStatus.IN_TRANSIT, PickupProgress.COMPLETED, driverA);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        heldHandoff(unit);
        TaskStatusChangedEvent ownPickup = TaskStatusChangedEvent.builder().taskId(UUID.randomUUID()).orderId(orderId)
                .shipmentUnitIds(List.of(unit.getId())).driverId(driverA)
                .taskType("PICKUP").newStatus("COMPLETED").build();

        listener.handleTaskStatusChanged(ownPickup);

        verify(driverEscrowService, never()).refundForDriver(any(), eq(driverA), any());
    }

    @Test
    void aDeliveredOrderReleasesEscrowThatWasStillHeld() {
        Order order = order(ShipmentUnitStatus.IN_TRANSIT, PickupProgress.COMPLETED, driverB);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        ShipmentUnitHandoff handoff = heldHandoff(unit);
        when(driverEscrowService.refundForDriver(order, driverA, VALUE)).thenReturn(true);
        when(shipmentUnitHandoffRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of(handoff));

        listener.handleTaskStatusChanged(TaskStatusChangedEvent.builder().taskId(UUID.randomUUID()).orderId(orderId)
                .shipmentUnitIds(List.of(unit.getId())).driverId(driverB)
                .taskType("DELIVERY").newStatus("SUCCESS").build());

        verify(driverEscrowService).refundForDriver(order, driverA, VALUE);
        assertNotNull(handoff.getEscrowReleasedAt());
    }
}
