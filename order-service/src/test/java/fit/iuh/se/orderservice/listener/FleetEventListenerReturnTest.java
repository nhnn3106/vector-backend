package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.orderservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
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
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.times;

@ExtendWith(MockitoExtension.class)
class FleetEventListenerReturnTest {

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
    void duplicateEventIdDoesNotCreateAnotherHistoryOrTransition() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = order(orderId, OrderStatus.ASSIGNED, unitId, ShipmentUnitStatus.ASSIGNED);
        TaskStatusChangedEvent event = event(orderId, unitId, "PICKUP", "IN_PROGRESS");
        event.setEventId(UUID.randomUUID());
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(jdbcTemplate.update(any(String.class), any(UUID.class))).thenReturn(1, 0);
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());

        listener.handleTaskStatusChanged(event);
        listener.handleTaskStatusChanged(event);

        verify(orderHistoryRepository, times(1)).save(any(OrderHistory.class));
        verify(shipmentUnitRepository, times(1)).saveAll(any());
        assertEquals(PickupProgress.EN_ROUTE, order.getShipmentUnits().getFirst().getPickupProgress());
    }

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
    void closesAReturnAsReturnedWithoutRefundingPayment() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = order(orderId, OrderStatus.RETURNING, unitId, ShipmentUnitStatus.RETURNING);
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));

        listener.handleTaskStatusChanged(event(orderId, unitId, "RETURN", "SUCCESS"));

        assertEquals(ShipmentUnitStatus.RETURNED, order.getShipmentUnits().getFirst().getStatus());
        assertEquals(OrderStatus.RETURNED, order.getStatus());
        verify(restTemplate, never()).postForEntity(any(String.class), any(), any(Class.class));
    }

    @Test
    void settlesAMixedOutcomeOrderOnceTheReturningUnitFinishes() {
        UUID orderId = UUID.randomUUID();
        UUID driverId = UUID.randomUUID();
        UUID deliveredUnitId = UUID.randomUUID();
        UUID returningUnitId = UUID.randomUUID();

        OrderItem itemA = OrderItem.builder().declaredValue(BigDecimal.valueOf(100_000)).quantity(1).build();
        OrderItem itemB = OrderItem.builder().declaredValue(BigDecimal.valueOf(100_000)).quantity(1).build();
        Order order = Order.builder()
                .id(orderId)
                .status(OrderStatus.RETURNING)
                .driverId(driverId)
                .customerId(UUID.randomUUID())
                .shippingFee(BigDecimal.valueOf(100_000))
                .items(List.of(itemA, itemB))
                .shipmentUnits(new java.util.ArrayList<>())
                .build();
        ShipmentUnit deliveredUnit = ShipmentUnit.builder().id(deliveredUnitId).unitCode("UNIT-001").status(ShipmentUnitStatus.DELIVERED).orderItem(itemA).build();
        deliveredUnit.setOrder(order);
        ShipmentUnit returningUnit = ShipmentUnit.builder().id(returningUnitId).unitCode("UNIT-002").status(ShipmentUnitStatus.RETURNING).orderItem(itemB).build();
        returningUnit.setOrder(order);
        order.getShipmentUnits().add(deliveredUnit);
        order.getShipmentUnits().add(returningUnit);

        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(returningUnitId))).thenReturn(List.of(returningUnit));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));

        // Cùng một tài xế xử lý cả 2 kiện (event.driverId khớp order.driverId)
        // — kịch bản "1 tài xế, đơn trộn lẫn", khác với kịch bản nhiều tài xế
        // ở test riêng bên dưới.
        TaskStatusChangedEvent event = TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(returningUnitId))
                .driverId(driverId)
                .taskType("RETURN")
                .newStatus("SUCCESS")
                .build();
        listener.handleTaskStatusChanged(event);

        assertEquals(ShipmentUnitStatus.RETURNED, returningUnit.getStatus());
        assertEquals(OrderStatus.PARTIALLY_DELIVERED, order.getStatus());

        ArgumentCaptor<OrderDeliveredEvent> deliveredCaptor = ArgumentCaptor.forClass(OrderDeliveredEvent.class);
        verify(orderEventPublisher).publishOrderDelivered(deliveredCaptor.capture());
        assertEquals(0, BigDecimal.valueOf(50_000).compareTo(deliveredCaptor.getValue().getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(100_000).compareTo(deliveredCaptor.getValue().getDeclaredValue()));

        ArgumentCaptor<OrderReturnedEvent> returnedCaptor = ArgumentCaptor.forClass(OrderReturnedEvent.class);
        verify(orderEventPublisher).publishOrderReturned(returnedCaptor.capture());
        assertEquals(0, BigDecimal.valueOf(50_000).compareTo(returnedCaptor.getValue().getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(100_000).compareTo(returnedCaptor.getValue().getDeclaredValue()));
        verify(driverEscrowService, never()).refundForCancellation(any());
    }

    @Test
    void splitsShippingFeeByDeclaredValueAcrossDriversOnAMultiDriverOrder() {
        UUID orderId = UUID.randomUUID();
        UUID driverA = UUID.randomUUID();
        UUID driverB = UUID.randomUUID();
        UUID unitAId = UUID.randomUUID();
        UUID unitBId = UUID.randomUUID();

        // Kiện A (tài xế A) khai giá 300.000đ, kiện B (tài xế B) khai giá
        // 100.000đ -> tỉ lệ 3:1, phí ship 200.000đ phải chia 150.000/50.000.
        OrderItem itemA = OrderItem.builder().declaredValue(BigDecimal.valueOf(300_000)).quantity(1).build();
        OrderItem itemB = OrderItem.builder().declaredValue(BigDecimal.valueOf(100_000)).quantity(1).build();
        Order order = Order.builder()
                .id(orderId)
                .status(OrderStatus.IN_TRANSIT)
                .driverId(driverB) // tài xế "chính" hiện tại là người nhận sau cùng
                // Có tiền hàng phải chuyển cho doanh nghiệp nên đơn phải có chủ ví.
                .customerId(UUID.randomUUID())
                .shippingFee(BigDecimal.valueOf(200_000))
                // Doanh nghiệp được giảm theo hạng: cước gốc 210.000, trả 200.000.
                .baseShippingFee(BigDecimal.valueOf(210_000))
                .items(List.of(itemA, itemB))
                .shipmentUnits(new java.util.ArrayList<>())
                .build();
        ShipmentUnit unitA = ShipmentUnit.builder().id(unitAId).unitCode("UNIT-A").status(ShipmentUnitStatus.IN_TRANSIT).orderItem(itemA).driverId(driverA).build();
        unitA.setOrder(order);
        ShipmentUnit unitB = ShipmentUnit.builder().id(unitBId).unitCode("UNIT-B").status(ShipmentUnitStatus.DELIVERED).orderItem(itemB).driverId(driverB).build();
        unitB.setOrder(order);
        order.getShipmentUnits().add(unitA);
        order.getShipmentUnits().add(unitB);

        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitAId))).thenReturn(List.of(unitA));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        // Tài xế A hạng Vàng (8%), tài xế B chưa có hạng (10%).
        when(tierService.platformFeeRateFor(driverA)).thenReturn(new BigDecimal("0.08"));
        when(tierService.platformFeeRateFor(driverB)).thenReturn(new BigDecimal("0.10"));

        // Tài xế A vừa giao xong kiện của mình -> mọi kiện trong đơn đều terminal.
        TaskStatusChangedEvent event = TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(unitAId))
                .driverId(driverA)
                .taskType("DELIVERY")
                .newStatus("SUCCESS")
                .build();
        listener.handleTaskStatusChanged(event);

        assertEquals(OrderStatus.DELIVERED, order.getStatus());

        ArgumentCaptor<OrderDeliveredEvent> eventCaptor = ArgumentCaptor.forClass(OrderDeliveredEvent.class);
        verify(orderEventPublisher, org.mockito.Mockito.times(2)).publishOrderDelivered(eventCaptor.capture());
        List<OrderDeliveredEvent> events = eventCaptor.getAllValues();

        OrderDeliveredEvent forDriverA = events.stream().filter(e -> e.getDriverId().equals(driverA)).findFirst().orElseThrow();
        OrderDeliveredEvent forDriverB = events.stream().filter(e -> e.getDriverId().equals(driverB)).findFirst().orElseThrow();

        assertEquals(0, BigDecimal.valueOf(150_000).compareTo(forDriverA.getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(300_000).compareTo(forDriverA.getDeclaredValue()));
        assertEquals(0, BigDecimal.valueOf(50_000).compareTo(forDriverB.getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(100_000).compareTo(forDriverB.getDeclaredValue()));
        // Cước gốc (cơ sở trả tài xế) chia cùng tỉ lệ 3:1 với cước thực trả.
        assertEquals(0, BigDecimal.valueOf(157_500).compareTo(forDriverA.getBaseShippingFee()));
        assertEquals(0, BigDecimal.valueOf(52_500).compareTo(forDriverB.getBaseShippingFee()));
        // Phí nền tảng được chốt theo hạng của từng tài xế ngay lúc giao.
        assertEquals(new BigDecimal("0.08"), forDriverA.getPlatformFeeRate());
        assertEquals(new BigDecimal("0.10"), forDriverB.getPlatformFeeRate());
        org.junit.jupiter.api.Assertions.assertNotNull(order.getDeliveredAt());
        verify(deliveryOutcomeService).record(event, null, null);
    }

    @Test
    void settlesTheDeliveredPartWhenTheBusinessCancelsTheRest() {
        // PREPAID 20.000đ: A giao kiện 600.000đ; kiện 200.000đ doanh nghiệp huỷ
        // khi chưa lên xe (không có tài xế) -> A nhận phần 3/4, doanh nghiệp
        // được hoàn phần 1/4 của kiện huỷ.
        UUID orderId = UUID.randomUUID();
        UUID driverA = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        OrderItem itemA = OrderItem.builder().declaredValue(BigDecimal.valueOf(600_000)).quantity(1).build();
        OrderItem itemB = OrderItem.builder().declaredValue(BigDecimal.valueOf(200_000)).quantity(1).build();
        Order order = Order.builder()
                .id(orderId)
                .orderCode("ORD-X")
                .status(OrderStatus.PARTIALLY_DELIVERED)
                .customerId(customerId)
                .driverId(driverA)
                .paymentMethod("PREPAID")
                .paymentStatus("HELD")
                .shippingFee(BigDecimal.valueOf(20_000))
                .finalAmount(BigDecimal.valueOf(20_000))
                .items(List.of(itemA, itemB))
                .shipmentUnits(new java.util.ArrayList<>())
                .build();
        ShipmentUnit delivered = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).orderItem(itemA).driverId(driverA).build();
        ShipmentUnit cancelled = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.CANCELED).orderItem(itemB).build();
        order.getShipmentUnits().add(delivered);
        order.getShipmentUnits().add(cancelled);
        when(tierService.platformFeeRateFor(driverA)).thenReturn(new BigDecimal("0.10"));

        listener.onRemainderCancelled(new fit.iuh.se.orderservice.service.OrderRemainderCancelledEvent(order, order.getShipmentUnits()));

        ArgumentCaptor<String> urls = ArgumentCaptor.forClass(String.class);
        verify(restTemplate, times(2)).postForEntity(urls.capture(), any(), any(Class.class));
        assertEquals(true, urls.getAllValues().get(0).contains("amount=15000.00&action=SETTLE"));
        assertEquals(true, urls.getAllValues().get(1).contains("amount=5000.00&action=REFUND"));
        assertEquals("PAID", order.getPaymentStatus());
        org.junit.jupiter.api.Assertions.assertNotNull(order.getDeliveredAt());

        // Kiện huỷ không thuộc ai: A chỉ nhận phần của kiện mình chở, không bị
        // tính tiền hàng kiện kia.
        ArgumentCaptor<OrderDeliveredEvent> eventCaptor = ArgumentCaptor.forClass(OrderDeliveredEvent.class);
        verify(orderEventPublisher).publishOrderDelivered(eventCaptor.capture());
        assertEquals(driverA, eventCaptor.getValue().getDriverId());
        assertEquals(0, BigDecimal.valueOf(15_000).compareTo(eventCaptor.getValue().getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(600_000).compareTo(eventCaptor.getValue().getDeclaredValue()));
    }

    @Test
    void splitsShippingFeeByUnitCountWhenNoUnitHasADeclaredValue() {
        UUID orderId = UUID.randomUUID();
        UUID driverA = UUID.randomUUID();
        UUID driverB = UUID.randomUUID();

        // 3 kiện không khai giá trị: tài xế A chở 2, tài xế B chở 1 -> chia
        // 2:1 theo số kiện (khớp dispatcher shippingFeeShare), không chia đều
        // theo đầu tài xế.
        OrderItem item = OrderItem.builder().declaredValue(BigDecimal.ZERO).quantity(3).build();
        Order order = Order.builder()
                .id(orderId)
                .status(OrderStatus.IN_TRANSIT)
                .driverId(driverB)
                .shippingFee(BigDecimal.valueOf(30_000))
                .items(List.of(item))
                .shipmentUnits(new java.util.ArrayList<>())
                .build();
        ShipmentUnit a1 = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).orderItem(item).driverId(driverA).build();
        ShipmentUnit a2 = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.IN_TRANSIT).orderItem(item).driverId(driverA).build();
        ShipmentUnit b1 = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).orderItem(item).driverId(driverB).build();
        for (ShipmentUnit unit : List.of(a1, a2, b1)) {
            unit.setOrder(order);
            order.getShipmentUnits().add(unit);
        }

        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(a2.getId()))).thenReturn(List.of(a2));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));

        listener.handleTaskStatusChanged(TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(a2.getId()))
                .driverId(driverA)
                .taskType("DELIVERY")
                .newStatus("SUCCESS")
                .build());

        ArgumentCaptor<OrderDeliveredEvent> eventCaptor = ArgumentCaptor.forClass(OrderDeliveredEvent.class);
        verify(orderEventPublisher, org.mockito.Mockito.times(2)).publishOrderDelivered(eventCaptor.capture());
        List<OrderDeliveredEvent> events = eventCaptor.getAllValues();
        OrderDeliveredEvent forDriverA = events.stream().filter(e -> e.getDriverId().equals(driverA)).findFirst().orElseThrow();
        OrderDeliveredEvent forDriverB = events.stream().filter(e -> e.getDriverId().equals(driverB)).findFirst().orElseThrow();
        assertEquals(0, BigDecimal.valueOf(20_000).compareTo(forDriverA.getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(10_000).compareTo(forDriverB.getShippingFee()));
    }

    @Test
    void aDeliveredCodOrderIsMarkedCollected() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        UUID driverId = UUID.randomUUID();
        OrderItem item = OrderItem.builder().declaredValue(BigDecimal.valueOf(300_000)).quantity(1).build();
        Order order = Order.builder()
                .id(orderId)
                .status(OrderStatus.IN_TRANSIT)
                .paymentMethod("COD")
                .paymentStatus("UNPAID")
                .customerId(UUID.randomUUID())
                .driverId(driverId)
                .shippingFee(BigDecimal.valueOf(12_000))
                .items(List.of(item))
                .shipmentUnits(new java.util.ArrayList<>())
                .build();
        ShipmentUnit unit = ShipmentUnit.builder().id(unitId).unitCode("UNIT-001")
                .status(ShipmentUnitStatus.IN_TRANSIT).orderItem(item).driverId(driverId).build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));

        TaskStatusChangedEvent event = event(orderId, unitId, "DELIVERY", "SUCCESS");
        event.setDriverId(driverId);
        listener.handleTaskStatusChanged(event);

        assertEquals(OrderStatus.DELIVERED, order.getStatus());
        assertEquals("COLLECTED", order.getPaymentStatus());
        // COD không đụng tới ví doanh nghiệp.
        verify(restTemplate, never()).postForEntity(any(String.class), any(), any(Class.class));
    }

    @Test
    void arrivalAtTheDeliveryStopIsRecordedEvenThoughTheUnitIsAlreadyInTransit() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = order(orderId, OrderStatus.IN_TRANSIT, unitId, ShipmentUnitStatus.IN_TRANSIT);
        TaskStatusChangedEvent event = event(orderId, unitId, "DELIVERY", "ARRIVED");
        event.setNotes("Driver confirmed arrival at the stop.");
        order.getShipmentUnits().getFirst().setDriverId(event.getDriverId());
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());

        listener.handleTaskStatusChanged(event);

        ArgumentCaptor<OrderHistory> history = ArgumentCaptor.forClass(OrderHistory.class);
        verify(orderHistoryRepository).save(history.capture());
        assertEquals(OrderHistory.DRIVER_ARRIVED, history.getValue().getEventType());
        assertEquals(OrderStatus.IN_TRANSIT, history.getValue().getStatus());
        // Trạng thái không đổi: không lưu kiện, không chạy tất toán.
        verify(shipmentUnitRepository, never()).saveAll(any());
        verify(orderRepository, never()).save(any(Order.class));
    }

    @Test
    void arrivalWithoutNotesSaysTheDriverArrivedNotThatTheUnitChangedHands() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = order(orderId, OrderStatus.RETURNING, unitId, ShipmentUnitStatus.RETURNING);
        TaskStatusChangedEvent event = event(orderId, unitId, "RETURN", "ARRIVED");
        order.getShipmentUnits().getFirst().setDriverId(event.getDriverId());
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());

        listener.handleTaskStatusChanged(event);

        ArgumentCaptor<OrderHistory> history = ArgumentCaptor.forClass(OrderHistory.class);
        verify(orderHistoryRepository).save(history.capture());
        assertEquals("Tài xế đã đến điểm trả hàng.", history.getValue().getDescription());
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
