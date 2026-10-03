package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.*;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Durable identity and audit record for one reported delivery attempt. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "failed_delivery_attempts",
        uniqueConstraints = @UniqueConstraint(
                name = "uk_failed_delivery_attempts_idempotency",
                columnNames = "idempotency_key"),
        indexes = {
                @Index(name = "idx_failed_attempts_unit_cycle", columnList = "shipment_unit_id, delivery_cycle_id, reported_at"),
                @Index(name = "idx_failed_attempts_order_reported", columnList = "order_id, reported_at")
        }
)
public class FailedDeliveryAttempt {
    @Id
    @Column(name = "attempt_id", nullable = false, updatable = false)
    private UUID attemptId;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Column(name = "shipment_unit_id", nullable = false, updatable = false)
    private UUID shipmentUnitId;

    @Column(name = "delivery_cycle_id", nullable = false, updatable = false)
    private UUID deliveryCycleId;

    @Column(name = "delivery_stop_id", nullable = false, updatable = false)
    private UUID deliveryStopId;

    @Column(name = "manifest_id", updatable = false)
    private UUID manifestId;

    @Column(name = "driver_id", updatable = false)
    private UUID driverId;

    @Column(name = "attempt_number", nullable = false, updatable = false)
    private Integer attemptNumber;

    @Column(name = "counts_toward_attempt_limit", nullable = false, updatable = false)
    private Boolean countsTowardAttemptLimit;

    @Enumerated(EnumType.STRING)
    @Column(name = "reason_code", nullable = false, updatable = false, length = 64)
    private FailedDeliveryReason reasonCode;

    @Column(name = "reported_at", nullable = false, updatable = false)
    private LocalDateTime reportedAt;

    @Column(name = "attempted_at", nullable = false, updatable = false)
    private LocalDateTime attemptedAt;

    @Column(name = "actor_type", nullable = false, updatable = false, length = 32)
    private String actorType;

    @Column(name = "actor_id", updatable = false)
    private UUID actorId;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "gps_context", columnDefinition = "jsonb", updatable = false)
    @Builder.Default
    private Map<String, Object> gpsContext = new LinkedHashMap<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "context_references", columnDefinition = "jsonb", updatable = false)
    @Builder.Default
    private Map<String, Object> contextReferences = new LinkedHashMap<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "evidence_references", columnDefinition = "jsonb", updatable = false)
    @Builder.Default
    private List<String> evidenceReferences = new ArrayList<>();

    @Enumerated(EnumType.STRING)
    @Column(name = "delay_fault_party", nullable = false, length = 32)
    private DelayFaultParty delayFaultParty;

    @Enumerated(EnumType.STRING)
    @Column(name = "attribution_status", nullable = false, length = 32)
    private DelayAttributionStatus attributionStatus;

    @Enumerated(EnumType.STRING)
    @Column(name = "attempt_status", nullable = false, length = 32)
    private FailedDeliveryAttemptStatus attemptStatus;

    @Enumerated(EnumType.STRING)
    @Column(name = "final_decision", length = 32)
    private DeliveryDecision finalDecision;

    @Column(name = "decision_by")
    private UUID decisionBy;

    @Column(name = "decision_at")
    private LocalDateTime decisionAt;

    @Column(name = "decision_custody_state", length = 32)
    private String decisionCustodyState;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "decision_review", columnDefinition = "jsonb")
    @Builder.Default
    private Map<String, Object> decisionReview = new LinkedHashMap<>();

    @Column(name = "policy_version", nullable = false, updatable = false, length = 64)
    private String policyVersion;

    @Column(name = "idempotency_key", nullable = false, updatable = false, length = 160)
    private String idempotencyKey;

    @Column(name = "request_fingerprint", nullable = false, updatable = false, length = 64)
    private String requestFingerprint;
}
