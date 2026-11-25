package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.client.PaymentGateway;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.ResourceAccessException;

import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Giải ngân lại tiền giữ PREPAID cho đơn đã chốt mà vẫn HELD (kiểm thử tải 25/11/2026:
 * breaker payment mở lúc chốt đơn, tài xế đã được trả nhưng doanh nghiệp chưa bị trừ).
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class FleetEventListenerPrepaidSettleRetryTest {

    @Mock private OrderRepository orderRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;
    @Mock private PaymentGateway paymentGateway;
    @InjectMocks private FleetEventListener listener;

    private Order heldOrder(OrderStatus status, String paymentMethod) {
        Order order = new Order();
        order.setId(UUID.randomUUID());
        order.setOrderCode("ORD-1");
        order.setCustomerId(UUID.randomUUID());
        order.setStatus(status);
        order.setPaymentMethod(paymentMethod);
        order.setPaymentStatus("HELD");
        order.setFinalAmount(new BigDecimal("38000"));
        when(orderRepository.findById(order.getId())).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(order.getId())).thenReturn(List.of());
        return order;
    }

    @Test
    void deliveredOrderStillHeldIsSettledAndMarkedPaid() {
        Order order = heldOrder(OrderStatus.DELIVERED, "PREPAID");
        when(paymentGateway.release(anyString(), any(), anyString(), any(), anyString()))
                .thenReturn(ResponseEntity.ok("ok"));

        assertThat(listener.retryPrepaidSettlement(order.getId())).isTrue();

        verify(orderRepository).lockForStatusChange(order.getId());
        verify(paymentGateway).release(order.getCustomerId().toString(), new BigDecimal("38000"), "SETTLE",
                order.getId(), "ORD-1");
        assertThat(order.getPaymentStatus()).isEqualTo("PAID");
        verify(orderRepository).save(order);
    }

    @Test
    void paymentStillDownKeepsOrderHeldForTheNextRound() {
        Order order = heldOrder(OrderStatus.DELIVERED, "PREPAID");
        when(paymentGateway.release(anyString(), any(), anyString(), any(), anyString()))
                .thenThrow(new ResourceAccessException("Circuit breaker 'payment' đang mở"));

        assertThat(listener.retryPrepaidSettlement(order.getId())).isFalse();

        assertThat(order.getPaymentStatus()).isEqualTo("HELD");
        verify(orderRepository, never()).save(order);
    }

    @Test
    void ordersNotEligibleAreLeftAlone() {
        Order inTransit = heldOrder(OrderStatus.IN_TRANSIT, "PREPAID");
        Order canceled = heldOrder(OrderStatus.CANCELED, "PREPAID");
        Order cod = heldOrder(OrderStatus.DELIVERED, "COD");

        assertThat(listener.retryPrepaidSettlement(inTransit.getId())).isFalse();
        assertThat(listener.retryPrepaidSettlement(canceled.getId())).isFalse();
        assertThat(listener.retryPrepaidSettlement(cod.getId())).isFalse();

        verify(paymentGateway, never()).release(anyString(), any(), anyString(), any(), anyString());
        verify(paymentGateway, never()).release(anyString(), any(), eq("REFUND"), any(), anyString());
    }
}
