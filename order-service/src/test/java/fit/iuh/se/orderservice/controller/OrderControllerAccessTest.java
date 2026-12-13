package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.ShipmentUnitResponse;
import fit.iuh.se.orderservice.dto.response.CancellationResultResponse;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.service.CustomerOrderService;
import fit.iuh.se.orderservice.service.OrderService;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class OrderControllerAccessTest {

    private final OrderService orderService = mock(OrderService.class);
    private final CustomerOrderService customerOrderService = mock(CustomerOrderService.class);
    private final OrderController controller = new OrderController(orderService, customerOrderService, null, null, null);

    private static Authentication as(UUID userId, String role) {
        return new UsernamePasswordAuthenticationToken(userId.toString(), null,
                List.of(new SimpleGrantedAuthority(role)));
    }

    private static OrderResponse orderOf(UUID customerId) {
        OrderResponse order = new OrderResponse();
        order.setId(UUID.randomUUID());
        order.setCustomerId(customerId);
        return order;
    }

    @Test
    void businessCannotReadAnotherBusinessOrder() {
        OrderResponse order = orderOf(UUID.randomUUID());
        assertThrows(ForbiddenException.class,
                () -> OrderController.assertCanAccessOrder(as(UUID.randomUUID(), "ROLE_BUSINESS"), order));
    }

    @Test
    void ownerDriverOnUnitAndOperatorsCanRead() {
        UUID owner = UUID.randomUUID();
        UUID driver = UUID.randomUUID();
        OrderResponse order = orderOf(owner);
        ShipmentUnitResponse unit = new ShipmentUnitResponse();
        unit.setDriverId(driver);
        order.setShipmentUnits(List.of(unit));

        assertDoesNotThrow(() -> OrderController.assertCanAccessOrder(as(owner, "ROLE_BUSINESS"), order));
        assertDoesNotThrow(() -> OrderController.assertCanAccessOrder(as(driver, "ROLE_DRIVER"), order));
        assertDoesNotThrow(() -> OrderController.assertCanAccessOrder(as(UUID.randomUUID(), "ROLE_SUPER_ADMIN"), order));
    }

    @Test
    void listWithoutCustomerIdIsScopedToTheBusinessCaller() {
        UUID caller = UUID.randomUUID();
        controller.getAllOrders(0, 10, "createdAt", "desc", null, null, null, null, null, null, false,
                as(caller, "ROLE_BUSINESS"));

        verify(customerOrderService).search(eq(caller), anyCollection(), isNull(), isNull(), isNull(),
                eq(0), eq(10), eq(false));
        verify(orderService, never()).getAllOrders(anyInt(), anyInt(), anyString(), anyString());
    }

    @Test
    void cancelRejectsForeignOrderAndIgnoresSpoofedActor() {
        UUID caller = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        when(orderService.getOrderById(orderId)).thenReturn(orderOf(UUID.randomUUID()));
        assertThrows(ForbiddenException.class,
                () -> controller.cancelOrder(orderId, "x", caller, as(caller, "ROLE_BUSINESS")));
        verify(orderService, never()).cancelOrder(any(), any(fit.iuh.se.orderservice.dto.request.CancelOrderRequest.class),
                any(), any());

        UUID ownOrderId = UUID.randomUUID();
        OrderResponse ownOrder = orderOf(caller);
        when(orderService.getOrderById(ownOrderId)).thenReturn(ownOrder);
        when(orderService.cancelOrder(eq(ownOrderId),
                any(fit.iuh.se.orderservice.dto.request.CancelOrderRequest.class), any(), any()))
                .thenReturn(CancellationResultResponse.builder().order(ownOrder).build());
        controller.cancelOrder(ownOrderId, "x", UUID.randomUUID(), as(caller, "ROLE_BUSINESS"));
        verify(orderService).cancelOrder(eq(ownOrderId),
                argThat(request -> request.getReasonCode() == fit.iuh.se.orderservice.enums.CancellationReason.OTHER
                        && "x".equals(request.getReasonNote())),
                any(UUID.class),
                argThat(actor -> caller.equals(actor.userId())));
    }

    @Test
    void onlyOperatorsCanPatchStatus() {
        assertThrows(ForbiddenException.class,
                () -> controller.updateOrderStatus(UUID.randomUUID(), null, as(UUID.randomUUID(), "ROLE_BUSINESS")));
        verifyNoInteractions(orderService);
    }
}
