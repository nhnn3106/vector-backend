package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.listener.FleetEventListener;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.impl.OrderServiceImpl;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.*;
import org.mockito.junit.jupiter.MockitoExtension;
import java.util.Optional;
import java.util.UUID;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class PaymentPendingBoundaryTest {
    @Mock OrderRepository orders;
    @InjectMocks OrderServiceImpl service;
    @InjectMocks FleetEventListener fleet;

    @Test void genericStatusUpdateCannotAdvancePendingEvenToCreated() {
        Order order = pending(); when(orders.findById(order.getId())).thenReturn(Optional.of(order));
        for (OrderStatus target : OrderStatus.values()) {
            assertThrows(ConflictException.class, () -> service.updateOrderStatus(order.getId(),
                    UpdateOrderStatusRequest.builder().status(target).build()));
        }
        verify(orders, never()).save(any());
    }

    @Test void fleetCannotAdvancePendingOrderOrItsUnits() {
        Order order = pending(); when(orders.findById(order.getId())).thenReturn(Optional.of(order));
        fleet.handleTaskStatusChanged(TaskStatusChangedEvent.builder().orderId(order.getId())
                .newStatus("IN_PROGRESS").taskType("PICKUP").build());
        assertEquals(OrderStatus.PAYMENT_PENDING, order.getStatus());
        verify(orders, never()).save(any());
    }

    @Test void cancellationRejectsPendingInsteadOfInferringAssigned() {
        Order order = pending(); when(orders.findById(order.getId())).thenReturn(Optional.of(order));
        assertThrows(ConflictException.class, () -> service.cancelOrder(order.getId(), "cancel", UUID.randomUUID()));
        assertThrows(ConflictException.class, () -> new CancellationPolicyService().deriveLegacyOrderStage(order));
    }

    private Order pending() { return Order.builder().id(UUID.randomUUID()).status(OrderStatus.PAYMENT_PENDING).build(); }
}
