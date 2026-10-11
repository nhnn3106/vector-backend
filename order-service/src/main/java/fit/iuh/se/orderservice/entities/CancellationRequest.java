package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.CancellationInitiatorType;
import fit.iuh.se.orderservice.enums.CancellationDecisionStatus;
import fit.iuh.se.orderservice.enums.CancellationReason;
import fit.iuh.se.orderservice.enums.CancellationFinalAction;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** Operation-level root for cancellation idempotency and audit correlation. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "cancellation_requests",
        uniqueConstraints = @UniqueConstraint(
                name = "uk_cancellation_requests_operation_key",
                columnNames = "operation_key")
)
public class CancellationRequest {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "operation_key", nullable = false, updatable = false)
    private UUID operationKey;

    @Column(name = "request_fingerprint", nullable = false, updatable = false, length = 64)
    private String requestFingerprint;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Enumerated(EnumType.STRING)
    @Column(name = "reason_code", nullable = false, updatable = false)
    private CancellationReason reasonCode;

    @Column(name = "reason_note", columnDefinition = "TEXT", updatable = false)
    private String reasonNote;

    @Enumerated(EnumType.STRING)
    @Column(name = "initiator_type", nullable = false, updatable = false)
    private CancellationInitiatorType initiatorType;

    @Column(name = "initiator_user_id", updatable = false)
    private UUID initiatorUserId;

    @Column(name = "policy_version", nullable = false, updatable = false, length = 64)
    @Builder.Default
    private String policyVersion = "CANCEL_POLICY_V1";

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    @Builder.Default
    private CancellationDecisionStatus status = CancellationDecisionStatus.PENDING;

    /** Persisted operation result so an idempotent replay is not derived from later order state. */
    @Enumerated(EnumType.STRING)
    @Column(name = "final_action")
    private CancellationFinalAction finalAction;

    @OneToMany(mappedBy = "request", cascade = CascadeType.ALL, orphanRemoval = true)
    @Builder.Default
    private List<CancellationDecision> decisions = new ArrayList<>();

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    @Column(name = "resolved_at")
    private LocalDateTime resolvedAt;
}
