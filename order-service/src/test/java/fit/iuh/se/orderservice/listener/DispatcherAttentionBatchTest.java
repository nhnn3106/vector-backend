package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.DispatchManualInterventionEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** T8 / MT 8.4: handleDispatchAttention nạp đơn một lần (findAllById) mà hành vi từng đơn giữ nguyên. */
class DispatcherAttentionBatchTest {
    private final OrderRepository orders = mock(OrderRepository.class);
    private final OrderHistoryRepository histories = mock(OrderHistoryRepository.class);
    private final OrderRealtimeNotifier notifier = mock(OrderRealtimeNotifier.class);
    private final DispatcherEventListener listener = new DispatcherEventListener(
            null, null, orders, histories, notifier, null, null);

    private Order order(UUID id, OrderStatus status) {
        return Order.builder().id(id).status(status).build();
    }

    @Test
    void loadsOrdersOnceSkipsIneligibleOnesAndKeepsPerOrderErrorIsolation() {
        UUID active = UUID.randomUUID(), pending = UUID.randomUUID(), done = UUID.randomUUID(),
                missing = UUID.randomUUID(), failing = UUID.randomUUID(), active2 = UUID.randomUUID();
        when(orders.findAllById(any())).thenReturn(List.of(
                order(active, OrderStatus.CREATED), order(pending, OrderStatus.PAYMENT_PENDING),
                order(done, OrderStatus.DELIVERED), order(failing, OrderStatus.ASSIGNED),
                order(active2, OrderStatus.ASSIGNED)));
        when(histories.save(any(OrderHistory.class))).thenAnswer(invocation -> {
            OrderHistory h = invocation.getArgument(0);
            if (failing.equals(h.getOrderId())) throw new IllegalStateException("mongo down");
            return h;
        });

        listener.handleDispatchAttention(DispatchManualInterventionEvent.builder()
                .orderIds(List.of(active, pending, done, missing, failing, active2)).reason("r").build());

        verify(orders, times(1)).findAllById(any());
        verify(orders, never()).findById(any());
        ArgumentCaptor<OrderHistory> saved = ArgumentCaptor.forClass(OrderHistory.class);
        verify(histories, times(3)).save(saved.capture());
        // thứ tự theo event; đơn lỗi không chặn đơn sau
        assertEquals(List.of(active, failing, active2), saved.getAllValues().stream().map(OrderHistory::getOrderId).toList());
        verify(notifier, times(2)).publish(any());
    }
}
