package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.event.OrderCancellationRequestedEvent;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.request.CancelOrderRequest;
import fit.iuh.se.orderservice.dto.response.CancellationResultResponse;
import fit.iuh.se.orderservice.entities.CancellationRequest;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.enums.*;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.CancellationDecisionRepository;
import fit.iuh.se.orderservice.repositories.CancellationRequestRepository;
import fit.iuh.se.orderservice.service.CancellationPolicyService;
import fit.iuh.se.orderservice.service.CancellationRequestClaimService;
import fit.iuh.se.orderservice.service.PricingQuoteService;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class OrderServiceImplCancellationTest {

    @Mock private OrderRepository orderRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private OrderMapper orderMapper;
    @Mock private OrderHistoryMapper orderHistoryMapper;
    @Mock private OrderEventPublisher orderEventPublisher;
    @Mock private PricingQuoteService pricingQuoteService;
    @Mock private OrderRealtimeNotifier orderRealtimeNotifier;
    @Mock private RestTemplate restTemplate;
    @Mock private DriverEscrowService driverEscrowService;
    @Mock private fit.iuh.se.orderservice.service.EnterpriseLoyaltyService loyalty;
    @Mock private org.springframework.context.ApplicationEventPublisher applicationEventPublisher;
    @Mock private CancellationRequestRepository cancellationRequestRepository;
    @Mock private CancellationDecisionRepository cancellationDecisionRepository;
    @Mock private CancellationRequestClaimService cancellationRequestClaimService;
    @Spy private CancellationPolicyService cancellationPolicyService = new CancellationPolicyService();

    @Mock private fit.iuh.se.orderservice.service.DispatcherPickupStatusClient pickupStatusClient;

    @InjectMocks private OrderServiceImpl orderService;

    @org.junit.jupiter.api.BeforeEach
    void wirePaymentGateway() {
        org.springframework.test.util.ReflectionTestUtils.setField(orderService, "paymentGateway",
                fit.iuh.se.orderservice.client.TestGateways.payment(restTemplate, "http://payment"));
    }

    @org.junit.jupiter.api.BeforeEach
    void dispatcherReportsNoCompletedPickup() {
        org.mockito.Mockito.lenient().when(pickupStatusClient.completedPickups(org.mockito.ArgumentMatchers.any()))
                .thenReturn(java.util.Optional.of(
                        new fit.iuh.se.orderservice.service.DispatcherPickupStatusClient.CompletedPickups(false, java.util.List.of())));
    }

    @Test
    void structuredCancellationPersistsPerUnitMixedOutcomeAndTypedEvent() {
        UUID orderId = UUID.randomUUID();
        UUID actorId = UUID.randomUUID();
        UUID operationKey = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.IN_TRANSIT,
                UUID.randomUUID(), ShipmentUnitStatus.CREATED);
        ShipmentUnit pickedUp = ShipmentUnit.builder()
                .id(UUID.randomUUID()).unitCode("UNIT-002")
                .status(ShipmentUnitStatus.IN_TRANSIT)
                .pickupProgress(PickupProgress.COMPLETED).build();
        pickedUp.setOrder(order);
        order.getShipmentUnits().add(pickedUp);
        CancellationRequest persisted = pendingRequest(operationKey, orderId, actorId);
        doAnswer(invocation -> {
            persisted.setRequestFingerprint(invocation.getArgument(2));
            return null;
        }).when(cancellationRequestClaimService).claim(any(), eq(operationKey), any(), eq(orderId),
                any(), any(), any());
        when(cancellationRequestRepository.findLockedByOperationKey(operationKey)).thenReturn(Optional.of(persisted));
        when(cancellationDecisionRepository.findByRequestIdOrderByCreatedAtAsc(persisted.getId()))
                .thenAnswer(invocation -> persisted.getDecisions());
        when(cancellationDecisionRepository.saveAll(any())).thenAnswer(invocation -> {
            List<fit.iuh.se.orderservice.entities.CancellationDecision> saved = invocation.getArgument(0);
            persisted.setDecisions(saved);
            return saved;
        });
        stubPersistence(order);

        CancellationResultResponse result = orderService.cancelOrder(orderId,
                new CancelOrderRequest(CancellationReason.MERCHANT_REQUEST, "  stop   shipment "),
                operationKey,
                new CancellationPolicyService.ActorContext(actorId, CancellationInitiatorType.MERCHANT, false, false));

        assertEquals(CancellationFinalAction.MIXED, result.getFinalAction());
        assertEquals(2, result.getDecisions().size());
        assertTrue(result.getDecisions().stream().allMatch(d -> d.getFeeAmount().signum() == 0
                && d.getDriverCompensationAmount().signum() == 0
                && "CANCEL_POLICY_V1".equals(d.getPolicyVersion())));
        ArgumentCaptor<OrderCancellationRequestedEvent> event = ArgumentCaptor.forClass(OrderCancellationRequestedEvent.class);
        verify(orderEventPublisher).publishOrderCancellationRequested(event.capture());
        assertEquals(persisted.getId(), event.getValue().getRequestId());
        assertEquals(CancellationReason.MERCHANT_REQUEST, event.getValue().getReasonCode());
        assertEquals("CANCEL_POLICY_V1", event.getValue().getPolicyVersion());
    }

    @Test
    void sameKeySameFingerprintReplaysAndDifferentFingerprintConflicts() {
        UUID orderId = UUID.randomUUID();
        UUID actorId = UUID.randomUUID();
        UUID key = UUID.randomUUID();
        CancellationRequest persisted = pendingRequest(key, orderId, actorId);
        doAnswer(invocation -> {
            if (persisted.getRequestFingerprint() == null) {
                persisted.setRequestFingerprint(invocation.getArgument(2));
                persisted.setStatus(CancellationDecisionStatus.APPLIED);
                persisted.setFinalAction(CancellationFinalAction.NO_CHANGE);
            }
            return null;
        }).when(cancellationRequestClaimService).claim(any(), eq(key), any(), eq(orderId), any(), any(), any());
        when(cancellationRequestRepository.findLockedByOperationKey(key)).thenReturn(Optional.of(persisted));
        when(cancellationDecisionRepository.findByRequestIdOrderByCreatedAtAsc(persisted.getId())).thenReturn(List.of());
        Order order = Order.builder().id(orderId).status(OrderStatus.CANCELED).build();
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(orderRepository.existsById(orderId)).thenReturn(true);
        when(orderMapper.toResponse(order)).thenReturn(new OrderResponse());
        when(orderHistoryRepository.findByOrderIdOrderByCreatedAtDesc(orderId)).thenReturn(List.of());
        when(orderHistoryMapper.toResponseList(any())).thenReturn(List.of());
        CancellationPolicyService.ActorContext actor = new CancellationPolicyService.ActorContext(
                actorId, CancellationInitiatorType.MERCHANT, false, false);

        CancellationResultResponse replay = orderService.cancelOrder(orderId,
                new CancelOrderRequest(CancellationReason.OTHER, "same note"), key, actor);
        assertTrue(replay.isReplayed());
        assertEquals(CancellationFinalAction.NO_CHANGE, replay.getFinalAction());
        assertThrows(ConflictException.class, () -> orderService.cancelOrder(orderId,
                new CancelOrderRequest(CancellationReason.OTHER, "different note"), key, actor));
        verify(orderEventPublisher, never()).publishOrderCancellationRequested(any());
    }

    @Test
    void cancelsAnUncollectedShipmentWithoutCallingPayment() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.PICKING_UP, unitId, ShipmentUnitStatus.PICKING_UP);
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Merchant no longer needs the delivery", UUID.randomUUID());

        assertEquals(OrderStatus.CANCELED, order.getStatus());
        assertEquals(ShipmentUnitStatus.CANCELED, order.getShipmentUnits().getFirst().getStatus());
        ArgumentCaptor<OrderCancellationRequestedEvent> eventCaptor = ArgumentCaptor.forClass(OrderCancellationRequestedEvent.class);
        verify(orderEventPublisher).publishOrderCancellationRequested(eventCaptor.capture());
        assertEquals(java.util.List.of(unitId), eventCaptor.getValue().getCancelShipmentUnitIds());
        assertEquals(java.util.List.of(), eventCaptor.getValue().getReturnShipmentUnitIds());
        verify(restTemplate, never()).postForEntity(any(String.class), any(), eq(String.class));
        // Huỷ cả đơn trước khi lấy hàng: voucher đã dùng được trả lại cho doanh nghiệp.
        verify(loyalty).releaseReservation(order);
    }

    @Test
    void aVoucherIsNotReturnedOnceTheGoodsAreOnTheVehicle() {
        UUID orderId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.IN_TRANSIT, UUID.randomUUID(), ShipmentUnitStatus.IN_TRANSIT);
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Merchant no longer needs the delivery", UUID.randomUUID());

        assertEquals(OrderStatus.RETURNING, order.getStatus());
        verify(loyalty, never()).releaseReservation(any());
    }

    @Test
    void routesAnCollectedShipmentBackToThePickupLocation() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.IN_TRANSIT, unitId, ShipmentUnitStatus.IN_TRANSIT);
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Merchant requested a return", UUID.randomUUID());

        assertEquals(OrderStatus.RETURNING, order.getStatus());
        assertEquals(ShipmentUnitStatus.RETURNING, order.getShipmentUnits().getFirst().getStatus());
        ArgumentCaptor<OrderCancellationRequestedEvent> eventCaptor = ArgumentCaptor.forClass(OrderCancellationRequestedEvent.class);
        verify(orderEventPublisher).publishOrderCancellationRequested(eventCaptor.capture());
        assertEquals(java.util.List.of(), eventCaptor.getValue().getCancelShipmentUnitIds());
        assertEquals(java.util.List.of(unitId), eventCaptor.getValue().getReturnShipmentUnitIds());
        verify(restTemplate, never()).postForEntity(any(String.class), any(), eq(String.class));
    }

    @Test
    void flagsAWholeOrderCancellationSoDispatcherCanMatchByOrderId() {
        // Dispatcher chỉ đối chiếu theo shipment unit id khi cờ này là false.
        // Stop không mang unit id sẽ không khớp, nên huỷ cả đơn phải bật cờ.
        UUID orderId = UUID.randomUUID();
        UUID firstUnitId = UUID.randomUUID();
        UUID secondUnitId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.CREATED, firstUnitId, ShipmentUnitStatus.CREATED);
        ShipmentUnit secondUnit = ShipmentUnit.builder()
                .id(secondUnitId)
                .unitCode("UNIT-002")
                .status(ShipmentUnitStatus.ASSIGNED)
                .build();
        secondUnit.setOrder(order);
        order.getShipmentUnits().add(secondUnit);
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Merchant cancelled everything", UUID.randomUUID());

        ArgumentCaptor<OrderCancellationRequestedEvent> eventCaptor = ArgumentCaptor.forClass(OrderCancellationRequestedEvent.class);
        verify(orderEventPublisher).publishOrderCancellationRequested(eventCaptor.capture());
        assertTrue(eventCaptor.getValue().isCancelWholeOrder());
        assertFalse(eventCaptor.getValue().isReturnWholeOrder());
        assertEquals(List.of(firstUnitId, secondUnitId), eventCaptor.getValue().getCancelShipmentUnitIds());
        assertTrue(order.getShipmentUnits().stream()
                .allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.CANCELED));
        verify(orderHistoryRepository).save(argThat(history ->
                history.getStatus() == OrderStatus.CANCELED
                        && history.getDescription().contains("Order cancelled before pickup")));
    }

    @Test
    void doesNotFlagAWholeOrderCancellationWhenOneUnitIsAlreadyDelivered() {
        // Điểm giao của kiện đã giao xong không được phép bị huỷ theo.
        UUID orderId = UUID.randomUUID();
        UUID pendingUnitId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.PARTIALLY_DELIVERED, pendingUnitId, ShipmentUnitStatus.CREATED);
        ShipmentUnit delivered = ShipmentUnit.builder()
                .id(UUID.randomUUID())
                .unitCode("UNIT-002")
                .status(ShipmentUnitStatus.DELIVERED)
                .build();
        delivered.setOrder(order);
        order.getShipmentUnits().add(delivered);
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Merchant cancelled the rest", UUID.randomUUID());

        ArgumentCaptor<OrderCancellationRequestedEvent> eventCaptor = ArgumentCaptor.forClass(OrderCancellationRequestedEvent.class);
        verify(orderEventPublisher).publishOrderCancellationRequested(eventCaptor.capture());
        assertFalse(eventCaptor.getValue().isCancelWholeOrder());
        assertEquals(java.util.List.of(pendingUnitId), eventCaptor.getValue().getCancelShipmentUnitIds());
    }

    @Test
    void cancellingTheRestOfAPartiallyDeliveredOrderReleasesTheOtherDriverAndSettlesTheDeliveredPart() {
        // Đơn chia 2 xe: A đã giao kiện 600.000đ; B mới nhận kiện 200.000đ
        // (đã giữ ký quỹ) thì doanh nghiệp huỷ phần còn lại.
        UUID orderId = UUID.randomUUID();
        UUID driverA = UUID.randomUUID();
        UUID driverB = UUID.randomUUID();
        fit.iuh.se.orderservice.entities.OrderItem itemA = fit.iuh.se.orderservice.entities.OrderItem.builder()
                .declaredValue(new BigDecimal("600000")).quantity(1).build();
        fit.iuh.se.orderservice.entities.OrderItem itemB = fit.iuh.se.orderservice.entities.OrderItem.builder()
                .declaredValue(new BigDecimal("200000")).quantity(1).build();
        UUID assignedUnitId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.PARTIALLY_DELIVERED, assignedUnitId, ShipmentUnitStatus.ASSIGNED);
        ShipmentUnit assigned = order.getShipmentUnits().getFirst();
        assigned.setDriverId(driverB);
        assigned.setOrderItem(itemB);
        ShipmentUnit delivered = ShipmentUnit.builder().id(UUID.randomUUID()).unitCode("UNIT-002")
                .status(ShipmentUnitStatus.DELIVERED).driverId(driverA).orderItem(itemA).build();
        delivered.setOrder(order);
        order.getShipmentUnits().add(delivered);
        order.setDriverId(driverB);
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Không cần giao phần còn lại", UUID.randomUUID());

        assertEquals(OrderStatus.PARTIALLY_DELIVERED, order.getStatus());
        assertEquals(ShipmentUnitStatus.CANCELED, assigned.getStatus());
        // B chưa từng chở kiện: hoàn đúng ký quỹ kiện đó và gỡ B khỏi kiện.
        verify(driverEscrowService).refundForDriver(order, driverB, new BigDecimal("200000"), List.of(assignedUnitId));
        verify(driverEscrowService, never()).refundForCancellation(any(Order.class));
        assertEquals(null, assigned.getDriverId());
        // Mọi kiện đã chốt -> tất toán phần đã giao ngay.
        verify(applicationEventPublisher).publishEvent(any(fit.iuh.se.orderservice.service.OrderRemainderCancelledEvent.class));
    }

    @Test
    void refundsAPrepaidHoldWhenTheWholeOrderIsCancelledBeforePickup() {
        UUID orderId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.CREATED, UUID.randomUUID(), ShipmentUnitStatus.CREATED);
        order.setCustomerId(customerId);
        order.setPaymentMethod("PREPAID");
        order.setPaymentStatus("HELD");
        order.setFinalAmount(new BigDecimal("120000"));
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Merchant cancelled before pickup", UUID.randomUUID());

        ArgumentCaptor<String> urlCaptor = ArgumentCaptor.forClass(String.class);
        verify(restTemplate).postForEntity(urlCaptor.capture(), any(), eq(String.class));
        assertTrue(urlCaptor.getValue().contains("userId=" + customerId));
        assertTrue(urlCaptor.getValue().contains("amount=120000"));
        assertTrue(urlCaptor.getValue().contains("action=REFUND"));
        assertEquals("REFUNDED", order.getPaymentStatus());
    }

    @Test
    void keepsThePrepaidHoldWhenGoodsAreAlreadyOnTheVehicle() {
        // Hàng đã lấy thì chuyến đã phát sinh chi phí. Đơn chuyển sang
        // RETURNING và phần tiền giữ để đối soát tay, không tự hoàn.
        UUID orderId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.IN_TRANSIT, UUID.randomUUID(), ShipmentUnitStatus.IN_TRANSIT);
        order.setCustomerId(UUID.randomUUID());
        order.setPaymentMethod("PREPAID");
        order.setPaymentStatus("HELD");
        order.setFinalAmount(new BigDecimal("120000"));
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Merchant requested a return", UUID.randomUUID());

        assertEquals(OrderStatus.RETURNING, order.getStatus());
        assertEquals("HELD", order.getPaymentStatus());
        verify(restTemplate, never()).postForEntity(any(String.class), any(), eq(String.class));
    }

    @Test
    void doesNotRefundCodEscrowWhileGoodsAreReturning() {
        UUID orderId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.IN_TRANSIT, UUID.randomUUID(), ShipmentUnitStatus.IN_TRANSIT);
        order.setDriverId(UUID.randomUUID());
        order.setPaymentMethod("COD");
        order.setFinalAmount(new BigDecimal("120000"));
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Return requested after pickup", UUID.randomUUID());

        assertEquals(OrderStatus.RETURNING, order.getStatus());
        verify(driverEscrowService, never()).refundForCancellation(any(Order.class));
    }

    @Test
    void refundsCodEscrowAfterCancellationBeforePickup() {
        UUID orderId = UUID.randomUUID();
        Order order = orderWithUnit(orderId, OrderStatus.ASSIGNED, UUID.randomUUID(), ShipmentUnitStatus.ASSIGNED);
        order.setDriverId(UUID.randomUUID());
        order.setPaymentMethod("COD");
        order.setFinalAmount(new BigDecimal("120000"));
        stubPersistence(order);

        orderService.cancelOrder(orderId, "Cancelled before pickup", UUID.randomUUID());

        assertEquals(OrderStatus.CANCELED, order.getStatus());
        verify(driverEscrowService).refundForCancellation(order);
    }

    private void stubPersistence(Order order) {
        when(orderRepository.findById(order.getId())).thenReturn(Optional.of(order));
        when(orderRepository.existsById(order.getId())).thenReturn(true);
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderHistoryRepository.findByOrderIdOrderByCreatedAtDesc(order.getId())).thenReturn(List.of());
        when(orderMapper.toResponse(any(Order.class))).thenReturn(new OrderResponse());
        when(orderHistoryMapper.toResponseList(any())).thenReturn(List.of());
    }

    private Order orderWithUnit(UUID orderId, OrderStatus orderStatus, UUID unitId, ShipmentUnitStatus unitStatus) {
        Order order = Order.builder()
                .id(orderId)
                .status(orderStatus)
                .shipmentUnits(new ArrayList<>())
                .build();
        ShipmentUnit unit = ShipmentUnit.builder()
                .id(unitId)
                .unitCode("UNIT-001")
                .status(unitStatus)
                .build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        return order;
    }

    private CancellationRequest pendingRequest(UUID operationKey, UUID orderId, UUID actorId) {
        return CancellationRequest.builder()
                .id(UUID.randomUUID())
                .operationKey(operationKey)
                .orderId(orderId)
                .reasonCode(CancellationReason.MERCHANT_REQUEST)
                .initiatorType(CancellationInitiatorType.MERCHANT)
                .initiatorUserId(actorId)
                .policyVersion(CancellationPolicyService.POLICY_VERSION)
                .status(CancellationDecisionStatus.PENDING)
                .decisions(new ArrayList<>())
                .build();
    }
}
