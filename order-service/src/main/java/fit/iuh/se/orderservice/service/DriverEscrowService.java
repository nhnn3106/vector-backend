package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import static fit.iuh.se.orderservice.service.impl.OrderServiceImpl.computeTotalDeclaredValue;

/**
 * Ký quỹ tài xế (tiền hàng): giữ đúng lúc tài xế NHẬN đơn ({@link
 * fit.iuh.se.orderservice.enums.OrderStatus#ASSIGNED}), không phải lúc lấy
 * hàng — và hoàn khi đơn bị huỷ, dù huỷ trước hay sau khi lấy hàng. Độc lập
 * với holdFunds/releaseFunds bên payment-service (tiền doanh nghiệp trả
 * trước phí ship).
 *
 * <p>Dùng chung cho mọi nơi có thể làm đơn được gán tài xế hoặc bị huỷ:
 * {@code DispatcherEventListener} (mỗi lần tài xế nhận chuyến),
 * {@code OrderServiceImpl} (huỷ đơn qua cancelOrder) và
 * {@code FleetEventListener} (huỷ đơn phát sinh từ luồng
 * lấy/trả hàng của tài xế). refundForCancellation an toàn khi gọi trùng lặp
 * — payment-service tự no-op nếu không còn escrow để hoàn.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class DriverEscrowService {

    private final RestTemplate restTemplate;
    private final OrderHistoryRepository orderHistoryRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;

    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentServiceBaseUrl;

    /**
     * Giữ ký quỹ tiền hàng khi một tài xế nhận chuyến ({@code driver.assigned}).
     *
     * <p>Chạy cho MỖI lần nhận, không chỉ lần đơn chuyển sang ASSIGNED: đơn nhiều
     * kiện có thể chia cho nhiều tài xế, trước đây chỉ tài xế nhận đầu tiên bị
     * giữ — và giữ cả đơn — còn các tài xế sau không bị giữ đồng nào. Giờ mỗi
     * tài xế chỉ bị giữ tiền hàng các kiện {@code shipmentUnitIds} trên chuyến
     * của mình, và kiện được ghi đứng tên tài xế ngay lúc nhận để hoàn khi huỷ /
     * tất toán lúc giao (đều tính theo {@code ShipmentUnit#driverId}) khớp đúng
     * người bị giữ. {@code manifestId} làm khoá idempotent bên payment-service
     * nên event gửi lại không giữ hai lần.
     */
    @Transactional
    public void holdForAssignment(Order order, UUID driverId, UUID manifestId, List<UUID> shipmentUnitIds) {
        // Event tới trễ sau khi đơn đã huỷ/giao xong: không giữ gì nữa.
        if (driverId == null || order.getStatus().isTerminal()) {
            return;
        }
        List<ShipmentUnit> orderUnits = shipmentUnitRepository.findByOrderId(order.getId());
        BigDecimal amount;
        if (orderUnits.isEmpty()) {
            // Đơn legacy không có kiện: không thể chia nhiều tài xế.
            amount = computeTotalDeclaredValue(order);
        } else {
            // Event cũ không mang danh sách kiện thì coi như nhận cả đơn.
            Set<UUID> wanted = shipmentUnitIds == null || shipmentUnitIds.isEmpty()
                    ? orderUnits.stream().map(ShipmentUnit::getId).collect(Collectors.toSet())
                    : new HashSet<>(shipmentUnitIds);
            List<ShipmentUnit> driverUnits = orderUnits.stream()
                    .filter(unit -> wanted.contains(unit.getId()))
                    .filter(unit -> !unit.getStatus().isTerminal())
                    .toList();
            driverUnits.forEach(unit -> unit.setDriverId(driverId));
            shipmentUnitRepository.saveAll(driverUnits);
            amount = driverUnits.stream()
                    .map(DriverEscrowService::unitDeclaredValue)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
        }
        if (amount.compareTo(BigDecimal.ZERO) <= 0) {
            return;
        }
        String holdKey = "ESCROW-HOLD:" + (manifestId != null ? manifestId : "legacy") + ":" + order.getId();
        String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/hold"
                + "?driverId=" + driverId
                + "&orderId=" + order.getId()
                + "&orderCode=" + order.getOrderCode()
                + "&amount=" + amount
                + "&holdKey=" + holdKey;
        if (!postWithRetry(url, "giữ escrow khi nhận đơn", order.getId())) {
            recordFailure(order, driverId,
                    "CẢNH BÁO: Không giữ được escrow " + amount
                            + " của tài xế khi nhận đơn — cần kiểm tra thủ công.");
        }
    }

    /** Payment compatibility check outside the inbox transaction; failures must retry, never ACK. */
    public void ensureAssignmentEscrow(Order order, UUID driverId, UUID manifestId, List<UUID> unitIds) {
        List<ShipmentUnit> all = shipmentUnitRepository.findForAssignmentEscrow(order.getId());
        List<ShipmentUnit> selected = assignmentUnits(all, unitIds);
        BigDecimal amount = all.isEmpty() ? computeTotalDeclaredValue(order) : selected.stream()
                .map(DriverEscrowService::unitDeclaredValue).reduce(BigDecimal.ZERO, BigDecimal::add);
        if (amount.signum() <= 0) return;
        String holdKey = "ESCROW-HOLD:" + manifestId + ":" + order.getId();
        String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/hold?driverId=" + driverId
                + "&orderId=" + order.getId() + "&orderCode=" + order.getOrderCode() + "&amount=" + amount + "&holdKey=" + holdKey;
        // Listener owns bounded retry/DLQ policy. No history or unit writes before the local commit.
        try {
            restTemplate.postForEntity(url, null, String.class);
        } catch (org.springframework.web.client.HttpClientErrorException failure) {
            if (failure.getStatusCode().value() == 400 || failure.getStatusCode().value() == 422) {
                throw new org.springframework.amqp.AmqpRejectAndDontRequeueException("Invalid assignment escrow request", failure);
            }
            throw failure;
        }
    }

    public void applyAssignmentUnits(Order order, UUID driverId, List<UUID> unitIds) {
        List<ShipmentUnit> units = assignmentUnits(shipmentUnitRepository.findByOrderId(order.getId()), unitIds);
        units.forEach(unit -> unit.setDriverId(driverId));
        shipmentUnitRepository.saveAll(units);
    }

    private static List<ShipmentUnit> assignmentUnits(List<ShipmentUnit> all, List<UUID> unitIds) {
        Set<UUID> wanted = unitIds == null || unitIds.isEmpty() ? all.stream().map(ShipmentUnit::getId).collect(Collectors.toSet()) : new HashSet<>(unitIds);
        if (!all.stream().map(ShipmentUnit::getId).collect(Collectors.toSet()).containsAll(wanted)) {
            throw new org.springframework.amqp.AmqpRejectAndDontRequeueException("Assignment units do not belong to parent order");
        }
        return all.stream().filter(unit -> wanted.contains(unit.getId()) && !unit.getStatus().isTerminal()).toList();
    }

    /**
     * Hoàn ký quỹ khi huỷ đơn cho TỪNG tài xế đang đứng tên kiện — payment-service
     * tính số hoàn theo đúng các kiện của tài xế đó (COD contract), nên đơn chia
     * nhiều tài xế phải gọi riêng từng người chứ không chỉ tài xế nhận sau cùng.
     */
    public void refundForCancellation(Order order) {
        BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);
        if (totalDeclaredValue.compareTo(BigDecimal.ZERO) <= 0) {
            return;
        }
        Set<UUID> driverIds = shipmentUnitRepository.findByOrderId(order.getId()).stream()
                .map(ShipmentUnit::getDriverId)
                .filter(Objects::nonNull)
                .collect(Collectors.toCollection(LinkedHashSet::new));
        if (driverIds.isEmpty() && order.getDriverId() != null) {
            driverIds.add(order.getDriverId());
        }
        Runnable refund = () -> {
            for (UUID driverId : driverIds) {
                String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/refund"
                        + "?driverId=" + driverId
                        + "&orderId=" + order.getId()
                        + "&orderCode=" + order.getOrderCode()
                        + "&paymentMethod=" + order.getPaymentMethod()
                        + "&amount=" + totalDeclaredValue;
                if (!postWithRetry(url, "hoàn escrow huỷ đơn", order.getId())) {
                    recordFailure(order, driverId,
                            "CẢNH BÁO: Không hoàn được escrow cho tài xế " + driverId
                                    + " khi huỷ đơn — cần kiểm tra thủ công.");
                }
            }
        };
        // payment-service đọc ngược hợp đồng thu hộ từ order-service (kiện nào đứng
        // tên tài xế). Khi huỷ chạy đua với sự kiện nhận chuyến, chính transaction
        // này mới ghi tài xế lên kiện — gọi ngay thì payment chưa thấy và trả 404
        // (BUG-02). Đợi commit xong mới gọi.
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    refund.run();
                }
            });
        } else {
            refund.run();
        }
    }

    private static BigDecimal unitDeclaredValue(ShipmentUnit unit) {
        return unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                ? unit.getOrderItem().getDeclaredValue()
                : BigDecimal.ZERO;
    }

    /**
     * Hoàn escrow cho một tài xế cụ thể trên một đơn — dùng khi đơn bị chia
     * nhiều tài xế và chỉ MỘT trong số họ cần hoàn (vd. tài xế gặp tai nạn,
     * xem FleetEventListener#handleAccidentConfirmed), nên không thể tái
     * dùng {@link #refundForCancellation} (nó suy driverId từ
     * {@code order.getDriverId()} — chỉ còn giữ tài xế nhận sau cùng). Gọi
     * nơi này tường minh driverId + amount thay vì suy từ order.
     */
    /** @return false khi gọi payment-service thất bại (đã ghi cảnh báo), để người gọi thử lại sau. */
    public boolean refundForDriver(Order order, UUID driverId, BigDecimal amount) {
        return refundForDriver(order, driverId, amount, null);
    }

    /**
     * Như trên nhưng chỉ nhả ký quỹ của đúng {@code shipmentUnitIds} (huỷ một
     * phần đơn). payment-service tính số nhả theo hợp đồng của order-service,
     * không theo {@code amount}; không truyền danh sách kiện thì hợp đồng gồm
     * mọi kiện đang đứng tên tài xế — kể cả kiện đã giao ở chuyến trước.
     */
    public boolean refundForDriver(Order order, UUID driverId, BigDecimal amount, List<UUID> shipmentUnitIds) {
        if (driverId == null || amount == null || amount.compareTo(BigDecimal.ZERO) <= 0) {
            return true;
        }
        String url = paymentServiceBaseUrl + "/api/v1/payments/driver-escrow/refund"
                + "?driverId=" + driverId
                + "&orderId=" + order.getId()
                + "&orderCode=" + order.getOrderCode()
                + "&paymentMethod=" + order.getPaymentMethod()
                + "&amount=" + amount
                + (shipmentUnitIds == null || shipmentUnitIds.isEmpty() ? ""
                        : "&shipmentUnitIds=" + shipmentUnitIds.stream().map(UUID::toString)
                                .collect(Collectors.joining(",")));
        if (!postWithRetry(url, "hoàn escrow do tài xế gặp tai nạn", order.getId())) {
            recordFailure(order, driverId,
                    "CẢNH BÁO: Không hoàn được escrow " + amount
                            + " cho tài xế " + driverId + " sau tai nạn — cần kiểm tra thủ công.");
            return false;
        }
        return true;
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
    private void recordFailure(Order order, UUID driverId, String description) {
        try {
            orderHistoryRepository.save(OrderHistory.builder()
                    .orderId(order.getId())
                    .status(order.getStatus())
                    .driverId(driverId)
                    .description(description)
                    .eventType(OrderHistory.PAYMENT_ATTENTION)
                    .build());
        } catch (Exception e) {
            log.error("Could not record escrow failure history for order {}: {}", order.getId(), e.getMessage());
        }
    }
}
