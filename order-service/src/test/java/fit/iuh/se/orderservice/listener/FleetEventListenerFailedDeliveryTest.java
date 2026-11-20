package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.orderservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.orderservice.dto.event.OrderStatusChangedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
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
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Giao không thành công (không có người nhận): kiện chuyển RETURNING, hoàn
 * xong thành RETURNED (không phải CANCELED), doanh nghiệp không được hoàn
 * tiền giữ, tài xế được trả cước + phí hoàn qua order.returned.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class FleetEventListenerFailedDeliveryTest {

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
    private final UUID driverId = UUID.randomUUID();
    private final UUID customerId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(listener, "returnFeeRate", new BigDecimal("0.5"));
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(tierService.platformFeeRateFor(driverId)).thenReturn(new BigDecimal("0.10"));
    }

    @Test
    void failedDeliveryPutsTheUnitOnTheReturnPathWithTheReasonOnTheTimeline() {
        Order order = order("COD", "UNPAID", ShipmentUnitStatus.IN_TRANSIT, null);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order);

        TaskStatusChangedEvent event = event(unit, "DELIVERY", "FAILED");
        event.setFailureReason("RECIPIENT_UNREACHABLE");
        event.setEvidenceImageUrl("https://example.test/door.jpg");
        listener.handleTaskStatusChanged(event);

        assertEquals(ShipmentUnitStatus.RETURNING, unit.getStatus());
        assertEquals(ReturnCause.DELIVERY_FAILED.name(), unit.getReturnCause());
        assertEquals(OrderStatus.RETURNING, order.getStatus());

        ArgumentCaptor<OrderHistory> history = ArgumentCaptor.forClass(OrderHistory.class);
        verify(orderHistoryRepository).save(history.capture());
        assertEquals(OrderHistory.DELIVERY_FAILED, history.getValue().getEventType());
        assertEquals(OrderStatus.RETURNING, history.getValue().getStatus());
        assertEquals("https://example.test/door.jpg", history.getValue().getEvidenceImageUrl());
        assertTrue(history.getValue().getDescription().contains("không liên lạc được người nhận"));

        ArgumentCaptor<OrderStatusChangedEvent> notice = ArgumentCaptor.forClass(OrderStatusChangedEvent.class);
        verify(orderEventPublisher).publishOrderStatusChanged(notice.capture());
        assertTrue(notice.getValue().getDescription().startsWith("Giao không thành công"));
        // Chưa tất toán gì cho tới khi hàng về tới điểm lấy.
        verify(orderEventPublisher, never()).publishOrderReturned(any());
        verify(restTemplate, never()).postForEntity(any(String.class), any(), any(Class.class));
    }

    @Test
    void completedReturnAfterAFailedDeliveryClosesAsReturnedAndChargesTheReturnFee() {
        Order order = order("COD", "UNPAID", ShipmentUnitStatus.RETURNING, ReturnCause.DELIVERY_FAILED);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order);

        listener.handleTaskStatusChanged(event(unit, "RETURN", "SUCCESS"));

        assertEquals(ShipmentUnitStatus.RETURNED, unit.getStatus());
        assertEquals(OrderStatus.RETURNED, order.getStatus());
        // COD hoàn hết hàng: không thu hộ được gì nhưng doanh nghiệp đã bị trừ cước + phí hoàn.
        assertEquals("CHARGED", order.getPaymentStatus());

        ArgumentCaptor<OrderReturnedEvent> returned = ArgumentCaptor.forClass(OrderReturnedEvent.class);
        verify(orderEventPublisher).publishOrderReturned(returned.capture());
        assertEquals(driverId, returned.getValue().getDriverId());
        assertEquals(customerId, returned.getValue().getBusinessUserId());
        assertEquals("COD", returned.getValue().getPaymentMethod());
        assertEquals(0, BigDecimal.valueOf(300_000).compareTo(returned.getValue().getDeclaredValue()));
        assertEquals(0, BigDecimal.valueOf(40_000).compareTo(returned.getValue().getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(20_000).compareTo(returned.getValue().getReturnFee()));
        assertEquals(new BigDecimal("0.10"), returned.getValue().getPlatformFeeRate());
        verify(orderEventPublisher, never()).publishOrderDelivered(any());
        verify(driverEscrowService, never()).refundForCancellation(any());
    }

    @Test
    void prepaidHeldAmountIsSettledNotRefundedWhenTheFailedDeliveryReturns() {
        Order order = order("PREPAID", "HELD", ShipmentUnitStatus.RETURNING, ReturnCause.DELIVERY_FAILED);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order);

        listener.handleTaskStatusChanged(event(unit, "RETURN", "COMPLETED"));

        assertEquals(OrderStatus.RETURNED, order.getStatus());
        assertEquals("PAID", order.getPaymentStatus());
        ArgumentCaptor<String> urls = ArgumentCaptor.forClass(String.class);
        verify(restTemplate).postForEntity(urls.capture(), any(), any(Class.class));
        assertTrue(urls.getValue().contains("amount=40000&action=SETTLE"), urls.getValue());
        verify(orderEventPublisher).publishOrderReturned(any());
    }

    @Test
    void aCancelledReturnStopLeavesAFailedDeliveryUnitReturning() {
        Order order = order("COD", "UNPAID", ShipmentUnitStatus.RETURNING, ReturnCause.DELIVERY_FAILED);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order);

        // vd. tài xế gặp tai nạn: RETURN cũ bị huỷ, tài xế mới nhận lại chặng hoàn.
        listener.handleTaskStatusChanged(event(unit, "RETURN", "CANCELED"));

        assertEquals(ShipmentUnitStatus.RETURNING, unit.getStatus());
        assertEquals(OrderStatus.RETURNING, order.getStatus());
        verify(orderEventPublisher, never()).publishOrderReturned(any());
    }

    @Test
    void returnAfterEnterpriseCancellationClosesAsReturned() {
        Order order = order("COD", "UNPAID", ShipmentUnitStatus.RETURNING, null);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order);

        listener.handleTaskStatusChanged(event(unit, "RETURN", "SUCCESS"));

        assertEquals(ShipmentUnitStatus.RETURNED, unit.getStatus());
        assertEquals(OrderStatus.RETURNED, order.getStatus());
        verify(orderEventPublisher).publishOrderReturned(any());
    }

    @Test
    void multiDriverOrderSettlesTheDeliveredDriverAndTheReturningDriverSeparately() {
        UUID otherDriver = UUID.randomUUID();
        when(tierService.platformFeeRateFor(otherDriver)).thenReturn(new BigDecimal("0.08"));
        OrderItem itemA = OrderItem.builder().declaredValue(BigDecimal.valueOf(300_000)).quantity(1).build();
        OrderItem itemB = OrderItem.builder().declaredValue(BigDecimal.valueOf(100_000)).quantity(1).build();
        Order order = Order.builder().id(orderId).orderCode("ORD-1").status(OrderStatus.RETURNING)
                .customerId(customerId).driverId(driverId).paymentMethod("COD").paymentStatus("UNPAID")
                .shippingFee(BigDecimal.valueOf(40_000)).finalAmount(BigDecimal.valueOf(40_000))
                .items(List.of(itemA, itemB)).shipmentUnits(new ArrayList<>()).build();
        ShipmentUnit returning = ShipmentUnit.builder().id(UUID.randomUUID()).unitCode("U-A")
                .status(ShipmentUnitStatus.RETURNING).returnCause(ReturnCause.DELIVERY_FAILED.name())
                .orderItem(itemA).driverId(driverId).build();
        ShipmentUnit delivered = ShipmentUnit.builder().id(UUID.randomUUID()).unitCode("U-B")
                .status(ShipmentUnitStatus.DELIVERED).orderItem(itemB).driverId(otherDriver).build();
        for (ShipmentUnit unit : List.of(returning, delivered)) {
            unit.setOrder(order);
            order.getShipmentUnits().add(unit);
        }
        stubOrder(order);

        listener.handleTaskStatusChanged(event(returning, "RETURN", "SUCCESS"));

        assertEquals(OrderStatus.PARTIALLY_DELIVERED, order.getStatus());
        ArgumentCaptor<OrderReturnedEvent> returned = ArgumentCaptor.forClass(OrderReturnedEvent.class);
        verify(orderEventPublisher).publishOrderReturned(returned.capture());
        assertEquals(driverId, returned.getValue().getDriverId());
        assertEquals(0, BigDecimal.valueOf(30_000).compareTo(returned.getValue().getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(15_000).compareTo(returned.getValue().getReturnFee()));
        ArgumentCaptor<OrderDeliveredEvent> deliveredEvent = ArgumentCaptor.forClass(OrderDeliveredEvent.class);
        verify(orderEventPublisher).publishOrderDelivered(deliveredEvent.capture());
        assertEquals(otherDriver, deliveredEvent.getValue().getDriverId());
        assertEquals(0, BigDecimal.valueOf(10_000).compareTo(deliveredEvent.getValue().getShippingFee()));
    }

    @Test
    void pickupFailureStaysDelayed() {
        Order order = order("COD", "UNPAID", ShipmentUnitStatus.PICKING_UP, null);
        ShipmentUnit unit = order.getShipmentUnits().getFirst();
        stubOrder(order);

        listener.handleTaskStatusChanged(event(unit, "PICKUP", "FAILED"));

        assertEquals(ShipmentUnitStatus.DELAYED, unit.getStatus());
        assertEquals(null, unit.getReturnCause());
    }

    private Order order(String paymentMethod, String paymentStatus, ShipmentUnitStatus unitStatus, ReturnCause cause) {
        OrderItem item = OrderItem.builder().declaredValue(BigDecimal.valueOf(300_000)).quantity(1).build();
        Order order = Order.builder().id(orderId).orderCode("ORD-1")
                .status(unitStatus == ShipmentUnitStatus.RETURNING ? OrderStatus.RETURNING : OrderStatus.IN_TRANSIT)
                .customerId(customerId).driverId(driverId)
                .paymentMethod(paymentMethod).paymentStatus(paymentStatus)
                .shippingFee(BigDecimal.valueOf(40_000)).finalAmount(BigDecimal.valueOf(40_000))
                .items(List.of(item)).shipmentUnits(new ArrayList<>()).build();
        ShipmentUnit unit = ShipmentUnit.builder().id(UUID.randomUUID()).unitCode("UNIT-001")
                .status(unitStatus).orderItem(item).driverId(driverId)
                .returnCause(cause != null ? cause.name() : null).build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        return order;
    }

    private void stubOrder(Order order) {
        when(orderRepository.findById(order.getId())).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(order.getId())).thenReturn(order.getShipmentUnits());
        for (ShipmentUnit unit : order.getShipmentUnits()) {
            when(shipmentUnitRepository.findByIdIn(List.of(unit.getId()))).thenReturn(List.of(unit));
        }
    }

    private TaskStatusChangedEvent event(ShipmentUnit unit, String taskType, String status) {
        return TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(unit.getId()))
                .driverId(driverId)
                .taskType(taskType)
                .newStatus(status)
                .build();
    }
}
