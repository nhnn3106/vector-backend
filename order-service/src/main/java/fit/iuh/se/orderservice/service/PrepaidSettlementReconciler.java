package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.listener.FleetEventListener;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Lưới an toàn cho bước giải ngân tiền giữ PREPAID lúc chốt đơn.
 *
 * <p>{@code FleetEventListener} gọi payment {@code /release} (SETTLE/REFUND) khi đơn
 * DELIVERED/RETURNED; lỗi thì chỉ ghi log và đơn kẹt HELD. Kiểm thử tải 25/11/2026:
 * payment-service chập chờn, breaker {@code payment} mở một phút → 4 đơn tài xế đã
 * được trả (qua event order.delivered) nhưng doanh nghiệp chưa bị trừ tiền giữ.
 * Job này nhặt các đơn như vậy (không đổi gì trong {@code grace-ms}) và gọi lại.
 *
 * <p>Đơn CANCELED còn HELD không tự xử lý ở đây: huỷ sau khi lấy hàng là luồng trả
 * hàng, tiền giữ để đối soát tay (xem {@code OrderServiceImpl#refundPrepaidHoldIfApplicable}).
 */
@Slf4j
@Service
public class PrepaidSettlementReconciler {
    private static final List<OrderStatus> SETTLED_STATUSES =
            List.of(OrderStatus.DELIVERED, OrderStatus.RETURNED, OrderStatus.PARTIALLY_DELIVERED);

    private final OrderRepository orderRepository;
    private final FleetEventListener fleetEventListener;
    private final boolean enabled;
    private final long graceMs;
    private final int batchSize;

    public PrepaidSettlementReconciler(
            OrderRepository orderRepository,
            FleetEventListener fleetEventListener,
            @Value("${order.prepaid-settle.enabled:true}") boolean enabled,
            @Value("${order.prepaid-settle.grace-ms:120000}") long graceMs,
            @Value("${order.prepaid-settle.batch-size:50}") int batchSize) {
        this.orderRepository = orderRepository;
        this.fleetEventListener = fleetEventListener;
        this.enabled = enabled;
        this.graceMs = graceMs;
        this.batchSize = Math.max(1, batchSize);
    }

    @Scheduled(fixedDelayString = "${order.prepaid-settle.retry-interval-ms:60000}",
            initialDelayString = "${order.prepaid-settle.initial-delay-ms:60000}")
    public void reconcile() {
        if (!enabled) {
            return;
        }
        List<UUID> ids = orderRepository.findHeldPrepaidOrderIds(SETTLED_STATUSES,
                LocalDateTime.now().minusNanos(graceMs * 1_000_000L), PageRequest.of(0, batchSize));
        if (ids.isEmpty()) {
            return;
        }
        int settled = 0;
        for (UUID id : ids) {
            try {
                if (fleetEventListener.retryPrepaidSettlement(id)) {
                    settled++;
                }
            } catch (Exception e) {
                log.warn("Giải ngân lại tiền giữ PREPAID đơn {} lỗi: {}", id, e.getMessage());
            }
        }
        log.info("Đối soát tiền giữ PREPAID: {} đơn kẹt HELD, đã giải ngân lại {}.", ids.size(), settled);
    }
}
