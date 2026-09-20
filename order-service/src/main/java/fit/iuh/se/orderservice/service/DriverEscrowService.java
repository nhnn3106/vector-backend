package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.UUID;

import static fit.iuh.se.orderservice.service.impl.OrderServiceImpl.computeTotalDeclaredValue;

/**
 * Ký quỹ tài xế (tiền hàng): giữ đúng lúc tài xế NHẬN đơn ({@link
 * fit.iuh.se.orderservice.enums.OrderStatus#ASSIGNED}), không phải lúc lấy
 * hàng — và hoàn khi đơn bị huỷ, dù huỷ trước hay sau khi lấy hàng. Độc lập
 * với holdFunds/releaseFunds bên payment-service (tiền doanh nghiệp trả
 * trước phí ship).
 *
 * <p>Dùng chung cho mọi nơi có thể làm đơn được gán tài xế hoặc bị huỷ:
 * {@code OrderServiceImpl} (gán đơn qua updateOrderStatus, huỷ đơn qua
 * cancelOrder) và {@code FleetEventListener} (huỷ đơn phát sinh từ luồng
 * lấy/trả hàng của tài xế). refundForCancellation an toàn khi gọi trùng lặp
 * — payment-service tự no-op nếu không còn escrow để hoàn.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class DriverEscrowService {

    private final RestTemplate restTemplate;
    private final OrderHistoryRepository orderHistoryRepository;

    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentServiceBaseUrl;

    public void holdForAssignment(Order order) {
        if (order.getDriverId() == null) {
            return;
        }
        BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);
        if (totalDeclaredValue.compareTo(BigDecimal.ZERO) <= 0) {
            return;
        }
        String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/hold"
                + "?driverId=" + order.getDriverId()
                + "&orderId=" + order.getId()
                + "&orderCode=" + order.getOrderCode()
                + "&amount=" + totalDeclaredValue;
        if (!postWithRetry(url, "giữ escrow khi nhận đơn", order.getId())) {
            recordFailure(order,
                    "CẢNH BÁO: Không giữ được escrow " + totalDeclaredValue
                            + " của tài xế khi nhận đơn — cần kiểm tra thủ công.");
        }
    }

    public void refundForCancellation(Order order) {
        if (order.getDriverId() == null) {
            return;
        }
        BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);
        if (totalDeclaredValue.compareTo(BigDecimal.ZERO) <= 0) {
            return;
        }
        String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/refund"
                + "?driverId=" + order.getDriverId()
                + "&orderId=" + order.getId()
                + "&orderCode=" + order.getOrderCode()
                + "&paymentMethod=" + order.getPaymentMethod()
                + "&amount=" + totalDeclaredValue;
        if (!postWithRetry(url, "hoàn escrow huỷ đơn", order.getId())) {
            recordFailure(order,
                    "CẢNH BÁO: Không hoàn được escrow " + totalDeclaredValue
                            + " cho tài xế khi huỷ đơn — cần kiểm tra thủ công.");
        }
    }

    /**
     * Hoàn escrow cho một tài xế cụ thể trên một đơn — dùng khi đơn bị chia
     * nhiều tài xế và chỉ MỘT trong số họ cần hoàn (vd. tài xế gặp tai nạn,
     * xem FleetEventListener#handleAccidentConfirmed), nên không thể tái
     * dùng {@link #refundForCancellation} (nó suy driverId từ
     * {@code order.getDriverId()} — chỉ còn giữ tài xế nhận sau cùng). Gọi
     * nơi này tường minh driverId + amount thay vì suy từ order.
     */
    public void refundForDriver(Order order, UUID driverId, BigDecimal amount) {
        if (driverId == null || amount == null || amount.compareTo(BigDecimal.ZERO) <= 0) {
            return;
        }
        String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/refund"
                + "?driverId=" + driverId
                + "&orderId=" + order.getId()
                + "&orderCode=" + order.getOrderCode()
                + "&paymentMethod=" + order.getPaymentMethod()
                + "&amount=" + amount;
        if (!postWithRetry(url, "hoàn escrow do tài xế gặp tai nạn", order.getId())) {
            recordFailure(order,
                    "CẢNH BÁO: Không hoàn được escrow " + amount
                            + " cho tài xế " + driverId + " sau tai nạn — cần kiểm tra thủ công.");
        }
    }

    /**
     * Thử gọi POST tối đa 3 lần, nghỉ ngắn giữa các lần — chịu được mạng chập
     * chờn nhất thời giữa order-service và payment-service mà không cần hàng
     * đợi/retry queue riêng cho một cuộc gọi vốn đã đồng bộ.
     */
    private boolean postWithRetry(String url, String action, UUID orderId) {
        final int maxAttempts = 3;
        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                restTemplate.postForEntity(url, null, String.class);
                return true;
            } catch (Exception e) {
                log.error("Attempt {}/{} failed to {} for order {}: {}", attempt, maxAttempts, action, orderId, e.getMessage());
                if (attempt < maxAttempts) {
                    try {
                        Thread.sleep(500L * attempt);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return false;
                    }
                }
            }
        }
        return false;
    }

    /** Ghi lại thất bại escrow vào lịch sử đơn để vận hành nhìn thấy trên timeline, không chỉ nằm trong log. */
    private void recordFailure(Order order, String description) {
        try {
            orderHistoryRepository.save(OrderHistory.builder()
                    .orderId(order.getId())
                    .status(order.getStatus())
                    .driverId(order.getDriverId())
                    .description(description)
                    .build());
        } catch (Exception e) {
            log.error("Could not record escrow failure history for order {}: {}", order.getId(), e.getMessage());
        }
    }
}
