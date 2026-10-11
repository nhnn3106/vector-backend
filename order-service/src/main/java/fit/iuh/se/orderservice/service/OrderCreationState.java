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
            @Override public void afterCommit() {
                orderService.publishOrderCreatedEvent(order);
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
