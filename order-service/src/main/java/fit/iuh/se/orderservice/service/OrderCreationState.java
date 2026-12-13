package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.PrepaidHoldProperties;
import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.entities.*;
import fit.iuh.se.orderservice.enums.*;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.*;
import fit.iuh.se.orderservice.service.impl.OrderServiceImpl;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class OrderCreationState {
    private final EntityManager entityManager;
    private final OrderRepository orders;
    private final OrderCreateOperationRepository operations;
    private final PrepaidHoldIntentRepository intents;
    private final OrderMapper mapper;
    private final OrderCreationJson json;
    private final PrepaidHoldProperties properties;
    private final OrderServiceImpl orderService;
    private final OrderHistoryRepository histories;
    private final EnterpriseLoyaltyService loyalty;

    @Transactional
    public UUID initialize(UUID key, UUID owner, String fingerprint, Order order) {
        loyalty.applySnapshot(order);
        boolean prepaid = "PREPAID".equals(order.getPaymentMethod());
        boolean requiresHold = prepaid && order.getFinalAmount().signum() > 0;
        order.setStatus(requiresHold ? OrderStatus.PAYMENT_PENDING : OrderStatus.CREATED);
        order.setPaymentStatus(requiresHold ? OrderPaymentStatuses.PENDING
                : prepaid ? OrderPaymentStatuses.HELD : OrderPaymentStatuses.UNPAID);
        orders.saveAndFlush(order);
        loyalty.consume(order);
        OrderCreateOperation operation = OrderCreateOperation.builder().idempotencyKey(key).ownerUserId(owner)
                .requestFingerprint(fingerprint).orderId(order.getId()).build();
        // Persist, not merge: the PK is the final arbiter; a losing transaction
        // rolls back the provisional Order and every cascaded child.
        entityManager.persist(operation);
        if (requiresHold) {
            entityManager.persist(PrepaidHoldIntent.builder().operationId(UUID.randomUUID())
                    .orderId(order.getId()).createIdempotencyKey(key).ownerUserId(owner)
                    .orderCode(order.getOrderCode()).amount(order.getFinalAmount())
                    .maxAttempts(properties.getMaxAttempts()).nextAttemptAt(LocalDateTime.now()).build());
        } else {
            complete(operation, order);
            afterCommit(order);
        }
        try {
            entityManager.flush();
        } catch (org.hibernate.exception.ConstraintViolationException violation) {
            throw new org.springframework.dao.DataIntegrityViolationException("Create operation constraint conflict", violation);
        }
        return order.getId();
    }

    @Transactional(readOnly = true)
    public OrderCreationService.Result result(UUID key, UUID owner, String fingerprint) {
        OrderCreateOperation operation = operations.findById(key).orElseThrow();
        if (!owner.equals(operation.getOwnerUserId()) || !fingerprint.equals(operation.getRequestFingerprint())) {
            throw new ConflictException("IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST");
        }
        if (operation.getStatus() != OrderCreateOperationStatus.PENDING) {
            return new OrderCreationService.Result(operation.getHttpStatus(), operation.getResponseSnapshot().toString());
        }
        Order order = orders.findById(operation.getOrderId()).orElseThrow();
        PrepaidHoldIntent intent = intents.findByOrderId(order.getId()).orElseThrow();
        var body = json.tree(ApiResponse.success("Order payment pending", mapper.toResponse(order)));
        ((com.fasterxml.jackson.databind.node.ObjectNode) body).put("operationStatus", operation.getStatus().name())
                .put("holdIntentStatus", intent.getStatus().name());
        return new OrderCreationService.Result(202, body.toString());
    }

    @Transactional
    public PrepaidHoldIntent claim(UUID id) {
        PrepaidHoldIntent intent = entityManager.find(PrepaidHoldIntent.class, id, LockModeType.PESSIMISTIC_WRITE);
        LocalDateTime now = LocalDateTime.now();
        if (intent == null || terminal(intent) || (intent.getNextAttemptAt() != null
                && intent.getNextAttemptAt().isAfter(now))) return null;
        if (intent.getAttemptCount() >= intent.getMaxAttempts()) {
            fail(intent, "PAYMENT_OUTCOME_UNKNOWN_RETRY_EXHAUSTED",
                    "Payment outcome requires operator review", 503, false);
            return null;
        }
        intent.setAttemptCount(intent.getAttemptCount() + 1);
        intent.setLastAttemptAt(now);
        intent.setNextAttemptAt(now.plusNanos((properties.getRetryIntervalMs()
                + 2L * properties.getRequestTimeoutMs()) * 1_000_000));
        entityManager.flush();
        entityManager.detach(intent);
        return intent;
    }

    @Transactional
    public void succeeded(PrepaidHoldIntent claim, Long transactionId) {
        PrepaidHoldIntent intent = current(claim);
        if (intent == null) return;
        // Lock the parent row without an eager outer join to its optional contact.
        entityManager.createNativeQuery("SELECT id FROM orders WHERE id = :id FOR UPDATE", UUID.class)
                .setParameter("id", intent.getOrderId()).getSingleResult();
        Order order = orders.findById(intent.getOrderId()).orElseThrow();
        if (order.getStatus() != OrderStatus.PAYMENT_PENDING || !intent.getOrderId().equals(order.getId())) {
            throw new IllegalStateException("PREPAID_FINALIZATION_STATE_CONFLICT");
        }
        if (transactionId == null) throw new IllegalStateException("Payment success requires a transaction ID");
        intent.setStatus(PrepaidHoldIntentStatus.SUCCEEDED);
        intent.setPaymentTransactionId(transactionId);
        intent.setCompletedAt(LocalDateTime.now());
        intent.setNextAttemptAt(null);
        intent.setLastErrorCode(null);
        intent.setLastErrorMessage(null);
        order.setStatus(OrderStatus.CREATED);
        order.setPaymentStatus(OrderPaymentStatuses.HELD);
        complete(operation(intent), order);
        entityManager.flush();
        afterCommit(order);
    }

    @Transactional
    public void failed(PrepaidHoldIntent claim, String code, String message, boolean retryable, int status) {
        PrepaidHoldIntent intent = current(claim);
        if (intent == null) return;
        if (retryable && intent.getAttemptCount() < intent.getMaxAttempts()) {
            intent.setStatus(PrepaidHoldIntentStatus.FAILED_RETRYABLE);
            intent.setLastErrorCode(code);
            intent.setLastErrorMessage(message);
            intent.setNextAttemptAt(LocalDateTime.now().plusNanos(properties.getRetryIntervalMs() * 1_000_000));
        } else {
            fail(intent, retryable ? "PAYMENT_OUTCOME_UNKNOWN_RETRY_EXHAUSTED" : code,
                    message, status, !retryable);
        }
    }

    /**
     * Đơn PREPAID bị payment từ chối giữ cước (ví không đủ) được giữ lại ở
     * PAYMENT_PENDING để doanh nghiệp nạp thêm rồi thanh toán lại, đổi sang
     * COD hoặc huỷ. Mở lại lần giữ cước bằng một operationId mới (payment coi
     * mỗi operationId là một lần giữ riêng); voucher đã trả lúc bị từ chối nên
     * phải giữ lại lần nữa. Trả về operationId mới để gọi payment ngay.
     */
    @Transactional
    public UUID reopenHold(UUID orderId, UUID owner) {
        Order order = lockRejectedPending(orderId, owner);
        reserveVoucherAgain(order);
        UUID operationId = UUID.randomUUID();
        entityManager.createNativeQuery("""
                UPDATE prepaid_hold_intents SET operation_id = :next, status = 'PENDING', attempt_count = 0,
                    next_attempt_at = CURRENT_TIMESTAMP, last_attempt_at = NULL, completed_at = NULL,
                    last_error_code = NULL, last_error_message = NULL, updated_at = CURRENT_TIMESTAMP
                WHERE order_id = :order AND status = 'FAILED_TERMINAL'
                """).setParameter("next", operationId).setParameter("order", orderId).executeUpdate();
        entityManager.createNativeQuery("""
                UPDATE order_create_operations SET status = 'PENDING', completed_at = NULL, http_status = NULL,
                    response_snapshot = NULL, updated_at = CURRENT_TIMESTAMP
                WHERE order_id = :order
                """).setParameter("order", orderId).executeUpdate();
        histories.save(OrderHistory.builder().orderId(orderId).status(OrderStatus.PAYMENT_PENDING)
                .description("Doanh nghiệp thanh toán lại cước bằng ví").updatedByUserId(owner).build());
        return operationId;
    }

    /** Đổi đơn bị từ chối giữ cước sang COD: người nhận trả giá trị khai báo + cước. */
    @Transactional
    public void switchToCod(UUID orderId, UUID owner) {
        Order order = lockRejectedPending(orderId, owner);
        reserveVoucherAgain(order);
        order.setPaymentMethod("COD");
        order.setPaymentStatus(OrderPaymentStatuses.UNPAID);
        order.setStatus(OrderStatus.CREATED);
        OrderCreateOperation operation = entityManager.createQuery(
                        "select o from OrderCreateOperation o where o.orderId = :order", OrderCreateOperation.class)
                .setParameter("order", orderId).setLockMode(LockModeType.PESSIMISTIC_WRITE).getSingleResult();
        complete(operation, order);
        histories.save(OrderHistory.builder().orderId(orderId).status(OrderStatus.PAYMENT_PENDING)
                .description("Doanh nghiệp đổi phương thức thanh toán sang COD").updatedByUserId(owner).build());
        entityManager.flush();
        afterCommit(order);
    }

    /** Huỷ đơn bị từ chối giữ cước: chưa giữ tiền, chưa điều phối nên chỉ cần đóng đơn. */
    @Transactional
    public Order cancelPending(UUID orderId, UUID owner) {
        Order order = lockRejectedPending(orderId, owner);
        loyalty.releaseReservation(order);
        order.setStatus(OrderStatus.CANCELED);
        order.setPaymentStatus(OrderPaymentStatuses.UNPAID);
        if (order.getShipmentUnits() != null) {
            order.getShipmentUnits().forEach(unit -> unit.setStatus(ShipmentUnitStatus.CANCELED));
        }
        histories.save(OrderHistory.builder().orderId(orderId).status(OrderStatus.CANCELED)
                .description("Doanh nghiệp huỷ đơn chưa thanh toán được cước").updatedByUserId(owner).build());
        entityManager.flush();
        return order;
    }

    private void reserveVoucherAgain(Order order) {
        try {
            loyalty.consume(order);
        } catch (ConflictException unavailable) {
            throw new ConflictException("Voucher áp cho đơn này đã hết hạn hoặc đã dùng cho đơn khác. "
                    + "Vui lòng huỷ đơn và tạo lại.");
        }
    }

    private Order lockRejectedPending(UUID orderId, UUID owner) {
        orders.lockForStatusChange(orderId);
        Order order = orders.findById(orderId)
                .orElseThrow(() -> new fit.iuh.se.orderservice.exception.ResourceNotFoundException("Không tìm thấy đơn hàng."));
        if (owner != null && !owner.equals(order.getCustomerId())) {
            throw new fit.iuh.se.orderservice.exception.ForbiddenException("Bạn chỉ thao tác được trên đơn của chính mình.");
        }
        if (order.getStatus() != OrderStatus.PAYMENT_PENDING) {
            throw new ConflictException("Đơn không ở trạng thái chờ thanh toán.");
        }
        PrepaidHoldIntent intent = intents.findByOrderId(orderId)
                .orElseThrow(() -> new ConflictException("Đơn không có lần giữ cước nào."));
        entityManager.refresh(intent);
        if (intent.getStatus() != PrepaidHoldIntentStatus.FAILED_TERMINAL) {
            throw new ConflictException("Hệ thống đang giữ cước cho đơn này, vui lòng chờ trong giây lát.");
        }
        if ("PAYMENT_OUTCOME_UNKNOWN_RETRY_EXHAUSTED".equals(intent.getLastErrorCode())) {
            // Không biết payment đã giữ tiền hay chưa: thao tác lại có thể trừ ví 2 lần.
            throw new ConflictException("Chưa xác định được kết quả giữ cước của đơn này; quản trị viên đang đối soát.");
        }
        entityManager.detach(intent);
        return order;
    }

    private PrepaidHoldIntent current(PrepaidHoldIntent claim) {
        PrepaidHoldIntent intent = entityManager.find(PrepaidHoldIntent.class, claim.getOperationId(), LockModeType.PESSIMISTIC_WRITE);
        return intent == null || terminal(intent) || intent.getAttemptCount() != claim.getAttemptCount() ? null : intent;
    }

    private boolean terminal(PrepaidHoldIntent intent) {
        return intent.getStatus() == PrepaidHoldIntentStatus.SUCCEEDED
                || intent.getStatus() == PrepaidHoldIntentStatus.FAILED_TERMINAL;
    }

    private OrderCreateOperation operation(PrepaidHoldIntent intent) {
        OrderCreateOperation operation = entityManager.find(OrderCreateOperation.class,
                intent.getCreateIdempotencyKey(), LockModeType.PESSIMISTIC_WRITE);
        if (operation == null || !intent.getOrderId().equals(operation.getOrderId())) {
            throw new IllegalStateException("PREPAID_OPERATION_IDENTITY_CONFLICT");
        }
        return operation;
    }

    private void complete(OrderCreateOperation operation, Order order) {
        operation.setStatus(OrderCreateOperationStatus.SUCCEEDED);
        operation.setCompletedAt(LocalDateTime.now());
        operation.setHttpStatus((short) 201);
        operation.setResponseSnapshot(json.tree(ApiResponse.success("Order created successfully", mapper.toResponse(order))));
    }

    private void fail(PrepaidHoldIntent intent, String code, String message, int status,
                      boolean releaseVoucher) {
        intent.setStatus(PrepaidHoldIntentStatus.FAILED_TERMINAL);
        intent.setCompletedAt(LocalDateTime.now());
        intent.setNextAttemptAt(null);
        intent.setLastErrorCode(code);
        intent.setLastErrorMessage(message);
        OrderCreateOperation operation = operation(intent);
        operation.setStatus(OrderCreateOperationStatus.FAILED_TERMINAL);
        operation.setCompletedAt(LocalDateTime.now());
        operation.setHttpStatus((short) status);
        operation.setResponseSnapshot(json.tree(Map.of("status", status, "code", code, "message", message,
                "data", Map.of("orderId", intent.getOrderId(), "orderCode", intent.getOrderCode(),
                        "orderStatus", "PAYMENT_PENDING", "paymentStatus", OrderPaymentStatuses.PENDING,
                        "operationStatus", "FAILED_TERMINAL", "holdIntentStatus", "FAILED_TERMINAL"))));
        if (releaseVoucher) {
            Order order = orders.findById(intent.getOrderId()).orElseThrow();
            loyalty.releaseReservation(order);
        }
    }

    private void afterCommit(Order order) {
        // Initialize the collections needed for the event while the session is open.
        order.getItems().size();
        order.getShipmentUnits().forEach(unit -> unit.getOrderItem().getItemName());
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            // order.created đi qua outbox nên phải ghi TRƯỚC commit, cùng transaction với
            // đơn: rollback (vd thua tranh chấp idempotency key) thì không có event ma,
            // commit xong OutboxRelay mới gửi. Ghi trong afterCommit sẽ không được commit.
            @Override public void beforeCommit(boolean readOnly) {
                orderService.publishOrderCreatedEvent(order);
            }

            @Override public void afterCommit() {
                try {
                    histories.save(OrderHistory.builder().orderId(order.getId()).status(OrderStatus.CREATED)
                            .description("Order created successfully").updatedByUserId(order.getCustomerId()).build());
                } catch (Exception failure) {
                    log.error("Initial order history could not be persisted for {}", order.getId(), failure);
                }
            }
        });
    }
}
