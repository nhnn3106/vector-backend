package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.event.OrderCancellationRequestedEvent;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.PricingQuoteService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.client.RestTemplate;

import java.util.ArrayList;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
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
    @Mock private SimpMessagingTemplate messagingTemplate;
    @Mock private RestTemplate restTemplate;

    @InjectMocks private OrderServiceImpl orderService;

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

    private void stubPersistence(Order order) {
        when(orderRepository.findById(order.getId())).thenReturn(Optional.of(order));
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderHistoryRepository.save(any(OrderHistory.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderMapper.toResponse(any(Order.class))).thenReturn(new OrderResponse());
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
}
