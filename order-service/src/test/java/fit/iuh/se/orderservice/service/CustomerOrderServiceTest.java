package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.CustomerOrderStatsResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.verifyNoInteractions;

@ExtendWith(MockitoExtension.class)
class CustomerOrderServiceTest {
    @Mock private OrderRepository orderRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private OrderMapper orderMapper;
    @Mock private OrderHistoryMapper orderHistoryMapper;
    @InjectMocks private CustomerOrderService service;

    private static final LocalDate FROM = LocalDate.of(2026, 9, 1);
    private static final LocalDate TO = LocalDate.of(2026, 9, 3);

    @Test
    void aggregatesCountsSpendingCodAndDailySeries() {
        Order delivered = order(OrderStatus.DELIVERED, "COD", 30_000, 5_000, LocalDateTime.of(2026, 9, 1, 8, 0));
        delivered.setDeliveredAt(LocalDateTime.of(2026, 9, 1, 10, 0));
        delivered.addItem(OrderItem.builder().declaredValue(BigDecimal.valueOf(200_000)).quantity(2).build());
        delivered.setContact(OrderContact.builder().receiverDistrict("Quận 1").receiverProvince("TP.HCM").build());

        Order canceled = order(OrderStatus.CANCELED, "COD", 50_000, 0, LocalDateTime.of(2026, 9, 1, 9, 0));
        canceled.addItem(OrderItem.builder().declaredValue(BigDecimal.valueOf(999_000)).quantity(1).build());

        Order inTransit = order(OrderStatus.IN_TRANSIT, "WALLET", 40_000, 0, LocalDateTime.of(2026, 9, 3, 12, 0));
        inTransit.setContact(OrderContact.builder().receiverDistrict("Quận 1").receiverProvince("TP.HCM").build());

        Order returning = order(OrderStatus.RETURNING, "WALLET", 20_000, 0, LocalDateTime.of(2026, 9, 2, 12, 0));

        CustomerOrderStatsResponse stats = CustomerOrderService.aggregate(
                List.of(delivered, canceled, inTransit, returning), FROM, TO);

        assertEquals(4, stats.getTotalOrders());
        assertEquals(1, stats.getDeliveredOrders());
        assertEquals(1, stats.getCanceledOrders());
        assertEquals(1, stats.getInProgressOrders());
        assertEquals(1, stats.getReturnedOrders());
        // Đơn huỷ không tính vào chi phí và COD.
        assertEquals(0, BigDecimal.valueOf(90_000).compareTo(stats.getTotalShippingFee()));
        assertEquals(0, BigDecimal.valueOf(5_000).compareTo(stats.getTotalTierDiscount()));
        assertEquals(1, stats.getCodOrders());
        assertEquals(0, BigDecimal.valueOf(400_000).compareTo(stats.getTotalCodValue()));
        assertEquals(0, BigDecimal.valueOf(400_000).compareTo(stats.getCollectedCodValue()));
        assertEquals(120.0, stats.getAverageDeliveryMinutes());

        assertEquals(3, stats.getDaily().size());
        CustomerOrderStatsResponse.DailyPoint day1 = stats.getDaily().get(0);
        assertEquals(FROM, day1.getDate());
        assertEquals(2, day1.getOrders());
        assertEquals(1, day1.getDelivered());
        assertEquals(1, day1.getCanceled());
        assertEquals(0, BigDecimal.valueOf(30_000).compareTo(day1.getShippingFee()));

        assertEquals("Quận 1, TP.HCM", stats.getTopDestinations().get(0).getArea());
        assertEquals(2, stats.getTopDestinations().get(0).getOrders());
        assertEquals(1L, stats.getStatusBreakdown().get("CANCELED"));
    }

    @Test
    void untaggedDestinationIsReportedAsUnknownInsteadOfGuessedFromAddress() {
        OrderContact contact = OrderContact.builder()
                .receiverAddress("Hàm Nghi, Bến Nghé, 71000, Sai Gon, Thành phố Hồ Chí Minh, Việt Nam").build();
        assertEquals(CustomerOrderService.UNKNOWN_AREA, CustomerOrderService.destinationArea(contact));
    }

    @Test
    void emptyRangeStillReturnsZeroFilledDays() {
        CustomerOrderStatsResponse stats = CustomerOrderService.aggregate(List.of(), FROM, TO);

        assertEquals(0, stats.getTotalOrders());
        assertNull(stats.getAverageDeliveryMinutes());
        assertEquals(3, stats.getDaily().size());
        assertTrue(stats.getTopDestinations().isEmpty());
    }

    @Test
    void rejectsInvertedOrOversizedRangesBeforeQuerying() {
        UUID customerId = UUID.randomUUID();
        assertThrows(BadRequestException.class, () -> service.stats(customerId, TO, FROM));
        assertThrows(BadRequestException.class,
                () -> service.stats(customerId, LocalDate.of(2025, 1, 1), LocalDate.of(2026, 9, 1)));
        verifyNoInteractions(orderRepository);
    }

    private static Order order(OrderStatus status, String paymentMethod, long fee, long discount, LocalDateTime createdAt) {
        return Order.builder()
                .id(UUID.randomUUID())
                .status(status)
                .paymentMethod(paymentMethod)
                .shippingFee(BigDecimal.valueOf(fee))
                .tierDiscountAmount(BigDecimal.valueOf(discount))
                .createdAt(createdAt)
                .build();
    }
}
