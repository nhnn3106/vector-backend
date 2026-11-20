package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.AccidentConfirmedEvent;
import fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.orderservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.PickupProgress;
import fit.iuh.se.orderservice.enums.ReturnCause;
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
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Tài xế A gặp tai nạn giữa đường, tài xế B nhận bàn giao: cước chia theo quãng
 * đường chiều đi, phí hoàn (chỉ khi giao không thành công) theo chiều hoàn.
 * Điểm lấy (10.0, 106.0), điểm giao (10.1, 106.0): quãng đường tỉ lệ với vĩ độ.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class FleetEventListenerHandoffFareSplitTest {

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
    private final UUID customerId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(listener, "returnFeeRate", new BigDecimal("0.5"));
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
    }

    @Test
    void accidentSkipsUnitsThatAlreadyHaveAHandoffFromThisDriver() {
        Order order = order("COD", OrderStatus.IN_TRANSIT);
        ShipmentUnit already = order.getShipmentUnits().getFirst();
        already.setDriverId(driverA);
        already.setStatus(ShipmentUnitStatus.IN_TRANSIT);
        already.setPickupProgress(PickupProgress.COMPLETED);
        ShipmentUnit fresh = addUnit(order, "UNIT-002", ShipmentUnitStatus.IN_TRANSIT, driverA);
        fresh.setPickupProgress(PickupProgress.COMPLETED);
        stubOrder(order, List.of());
        when(shipmentUnitHandoffRepository.findByShipmentUnitIdInAndFromDriverId(any(), eq(driverA)))
                .thenReturn(List.of(handoff(already, driverA, ShipmentUnitHandoff.Direction.OUTBOUND, 10.0)));

        listener.handleAccidentConfirmed(AccidentConfirmedEvent.builder()
                .incidentId(UUID.randomUUID()).driverId(driverA).orderIds(List.of(orderId))
                .lat(10.07).lng(106.0).build());

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<ShipmentUnitHandoff>> saved = ArgumentCaptor.forClass(List.class);
        verify(shipmentUnitHandoffRepository, times(1)).saveAll(saved.capture());
        assertEquals(List.of(fresh.getId()), saved.getValue().stream().map(ShipmentUnitHandoff::getShipmentUnitId).toList());
    }

    @Test
    void accidentWithNothingOnBoardDoesNotQueryOrSaveHandoffs() {
        Order order = order("COD", OrderStatus.IN_TRANSIT);
        order.getShipmentUnits().getFirst().setDriverId(driverA);
        order.getShipmentUnits().getFirst().setStatus(ShipmentUnitStatus.ASSIGNED);
        order.getShipmentUnits().getFirst().setPickupProgress(PickupProgress.NOT_STARTED);
        stubOrder(order, List.of());

        listener.handleAccidentConfirmed(AccidentConfirmedEvent.builder()
                .incidentId(UUID.randomUUID()).driverId(driverA).orderIds(List.of(orderId))
                .lat(10.07).lng(106.0).build());

        verify(shipmentUnitHandoffRepository, never()).findByShipmentUnitIdInAndFromDriverId(any(), any());
        verify(shipmentUnitHandoffRepository, never()).saveAll(any());
    }

    @Test
    void accidentRecordsAHandoffOnlyForUnitsTheDriverHasOnBoard() {
        Order order = order("COD", OrderStatus.IN_TRANSIT);
        ShipmentUnit onBoard = order.getShipmentUnits().getFirst();
        onBoard.setDriverId(driverA);
        onBoard.setStatus(ShipmentUnitStatus.IN_TRANSIT);
        onBoard.setPickupProgress(PickupProgress.COMPLETED);
        ShipmentUnit notPickedUp = addUnit(order, "UNIT-002", ShipmentUnitStatus.ASSIGNED, driverA);
        ShipmentUnit returning = addUnit(order, "UNIT-003", ShipmentUnitStatus.RETURNING, driverA);
        returning.setReturnCause(ReturnCause.DELIVERY_FAILED.name());
        addUnit(order, "UNIT-004", ShipmentUnitStatus.IN_TRANSIT, driverB);
        stubOrder(order, List.of());

        listener.handleAccidentConfirmed(AccidentConfirmedEvent.builder()
                .incidentId(UUID.randomUUID()).driverId(driverA).orderIds(List.of(orderId))
                .lat(10.07).lng(106.0).build());

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<ShipmentUnitHandoff>> saved = ArgumentCaptor.forClass(List.class);
        verify(shipmentUnitHandoffRepository, times(1)).saveAll(saved.capture());
        verify(shipmentUnitHandoffRepository, never()).save(any());
        // MT 8.4: một query tìm kiện đã bàn giao thay cho existsBy từng kiện.
        verify(shipmentUnitHandoffRepository, times(1)).findByShipmentUnitIdInAndFromDriverId(any(), eq(driverA));
        assertEquals(2, saved.getValue().size());
        Map<UUID, ShipmentUnitHandoff> byUnit = saved.getValue().stream()
                .collect(Collectors.toMap(ShipmentUnitHandoff::getShipmentUnitId, Function.identity()));
        assertEquals(ShipmentUnitHandoff.Direction.OUTBOUND, byUnit.get(onBoard.getId()).getDirection());
        assertEquals(ShipmentUnitHandoff.Direction.RETURN, byUnit.get(returning.getId()).getDirection());
        assertEquals(10.07, byUnit.get(onBoard.getId()).getLat());
        assertEquals(driverA, byUnit.get(onBoard.getId()).getFromDriverId());
        assertEquals(null, byUnit.get(notPickedUp.getId()));
    }

    @Test
    void codDeliveredAfterAnOutboundHandoffPaysEachDriverTheirDistanceShare() {
        Order order = order("COD", OrderStatus.IN_TRANSIT);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order, List.of(handoff(unit, driverA, ShipmentUnitHandoff.Direction.OUTBOUND, 10.07)));

        listener.handleTaskStatusChanged(event(unit, driverB, "DELIVERY", "SUCCESS"));

        assertEquals(OrderStatus.DELIVERED, order.getStatus());
        ArgumentCaptor<OrderDeliveredEvent> delivered = ArgumentCaptor.forClass(OrderDeliveredEvent.class);
        verify(orderEventPublisher, times(2)).publishOrderDelivered(delivered.capture());
        Map<UUID, OrderDeliveredEvent> byDriver = delivered.getAllValues().stream()
                .collect(Collectors.toMap(OrderDeliveredEvent::getDriverId, Function.identity()));

        OrderDeliveredEvent first = byDriver.get(driverA);
        assertMoney(28_000, first.getShippingFee());
        assertMoney(0, first.getDeclaredValue());
        // Tiền mặt cước nằm trong tay B — payment lấy phần của A từ ví B.
        assertEquals(driverB, first.getFareCollectorDriverId());

        OrderDeliveredEvent last = byDriver.get(driverB);
        assertMoney(12_000, last.getShippingFee());
        assertMoney(300_000, last.getDeclaredValue());
        assertNull(last.getFareCollectorDriverId());
    }

    @Test
    void failedDeliveryReturnHandedOffSplitsTheReturnFeeByReturnDistance() {
        Order order = order("COD", OrderStatus.RETURNING);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        unit.setStatus(ShipmentUnitStatus.RETURNING);
        unit.setReturnCause(ReturnCause.DELIVERY_FAILED.name());
        stubOrder(order, List.of(handoff(unit, driverA, ShipmentUnitHandoff.Direction.RETURN, 10.06)));

        listener.handleTaskStatusChanged(event(unit, driverB, "RETURN", "SUCCESS"));

        assertEquals(OrderStatus.RETURNED, order.getStatus());
        ArgumentCaptor<OrderReturnedEvent> returned = ArgumentCaptor.forClass(OrderReturnedEvent.class);
        verify(orderEventPublisher, times(2)).publishOrderReturned(returned.capture());
        Map<UUID, OrderReturnedEvent> byDriver = returned.getAllValues().stream()
                .collect(Collectors.toMap(OrderReturnedEvent::getDriverId, Function.identity()));

        // A chạy hết chiều đi và 4/10 chiều hoàn.
        assertMoney(40_000, byDriver.get(driverA).getShippingFee());
        assertMoney(8_000, byDriver.get(driverA).getReturnFee());
        assertMoney(0, byDriver.get(driverA).getDeclaredValue());
        // B chở 6/10 chiều hoàn và cầm hàng về: nhận lại ký quỹ / huỷ COD.
        assertMoney(0, byDriver.get(driverB).getShippingFee());
        assertMoney(12_000, byDriver.get(driverB).getReturnFee());
        assertMoney(300_000, byDriver.get(driverB).getDeclaredValue());
        verify(orderEventPublisher, never()).publishOrderDelivered(any());
    }

    @Test
    void handoffWithoutGpsKeepsTheOldRuleOfPayingTheFinishingDriver() {
        Order order = order("PREPAID", OrderStatus.IN_TRANSIT);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order, List.of(handoff(unit, driverA, ShipmentUnitHandoff.Direction.OUTBOUND, null)));

        listener.handleTaskStatusChanged(event(unit, driverB, "DELIVERY", "SUCCESS"));

        ArgumentCaptor<OrderDeliveredEvent> delivered = ArgumentCaptor.forClass(OrderDeliveredEvent.class);
        verify(orderEventPublisher).publishOrderDelivered(delivered.capture());
        assertEquals(driverB, delivered.getValue().getDriverId());
        assertMoney(40_000, delivered.getValue().getShippingFee());
    }

    @Test
    void returnAfterEnterpriseCancellationChargesNoReturnFee() {
        Order order = order("COD", OrderStatus.RETURNING);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        unit.setStatus(ShipmentUnitStatus.RETURNING);
        stubOrder(order, List.of(handoff(unit, driverA, ShipmentUnitHandoff.Direction.RETURN, 10.06)));

        listener.handleTaskStatusChanged(event(unit, driverB, "RETURN", "SUCCESS"));

        ArgumentCaptor<OrderReturnedEvent> returned = ArgumentCaptor.forClass(OrderReturnedEvent.class);
        verify(orderEventPublisher, times(2)).publishOrderReturned(returned.capture());
        for (OrderReturnedEvent event : returned.getAllValues()) {
            assertMoney(0, event.getReturnFee());
        }
    }

    @Test
    void returnAfterEnterpriseCancellationWithoutHandoffChargesNoReturnFee() {
        Order order = order("COD", OrderStatus.RETURNING);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        unit.setStatus(ShipmentUnitStatus.RETURNING);
        stubOrder(order, List.of());

        listener.handleTaskStatusChanged(event(unit, driverB, "RETURN", "SUCCESS"));

        ArgumentCaptor<OrderReturnedEvent> returned = ArgumentCaptor.forClass(OrderReturnedEvent.class);
        verify(orderEventPublisher).publishOrderReturned(returned.capture());
        assertMoney(40_000, returned.getValue().getShippingFee());
        assertMoney(0, returned.getValue().getReturnFee());
    }

    private Order order(String paymentMethod, OrderStatus status) {
        OrderItem item = OrderItem.builder().declaredValue(BigDecimal.valueOf(300_000)).quantity(1).build();
        OrderContact contact = OrderContact.builder()
                .senderLat(10.0).senderLng(106.0)
                .receiverLat(10.1).receiverLng(106.0)
                .build();
        Order order = Order.builder().id(orderId).orderCode("ORD-1").status(status)
                .customerId(customerId).driverId(driverB)
                .paymentMethod(paymentMethod).paymentStatus("PREPAID".equals(paymentMethod) ? "HELD" : "UNPAID")
                .shippingFee(BigDecimal.valueOf(40_000)).finalAmount(BigDecimal.valueOf(40_000))
                .items(List.of(item)).shipmentUnits(new ArrayList<>()).build();
        order.setContact(contact);
        ShipmentUnit unit = ShipmentUnit.builder().id(UUID.randomUUID()).unitCode("UNIT-001")
                .status(ShipmentUnitStatus.IN_TRANSIT).pickupProgress(PickupProgress.COMPLETED)
                .orderItem(item).driverId(driverB).build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        return order;
    }

    private ShipmentUnit addUnit(Order order, String code, ShipmentUnitStatus status, UUID driver) {
        ShipmentUnit unit = ShipmentUnit.builder().id(UUID.randomUUID()).unitCode(code)
                .status(status).pickupProgress(PickupProgress.NOT_STARTED)
                .orderItem(order.getItems().getFirst()).driverId(driver).build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        return unit;
    }

    private ShipmentUnitHandoff handoff(ShipmentUnit unit, UUID from, ShipmentUnitHandoff.Direction direction, Double lat) {
        return ShipmentUnitHandoff.builder()
                .shipmentUnitId(unit.getId()).orderId(orderId).fromDriverId(from)
                .direction(direction).lat(lat).lng(lat == null ? null : 106.0)
                .createdAt(LocalDateTime.now())
                .build();
    }

    private void stubOrder(Order order, List<ShipmentUnitHandoff> handoffs) {
        when(orderRepository.findById(order.getId())).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(order.getId())).thenReturn(order.getShipmentUnits());
        for (ShipmentUnit unit : order.getShipmentUnits()) {
            when(shipmentUnitRepository.findByIdIn(List.of(unit.getId()))).thenReturn(List.of(unit));
        }
        when(shipmentUnitHandoffRepository.findByOrderIdOrderByCreatedAtAsc(order.getId())).thenReturn(handoffs);
    }

    private TaskStatusChangedEvent event(ShipmentUnit unit, UUID driver, String taskType, String status) {
        return TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(unit.getId()))
                .driverId(driver)
                .taskType(taskType)
                .newStatus(status)
                .build();
    }

    private static void assertMoney(long expected, BigDecimal actual) {
        assertEquals(0, BigDecimal.valueOf(expected).compareTo(actual), () -> "expected " + expected + " but was " + actual);
    }
}
