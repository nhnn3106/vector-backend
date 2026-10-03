package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.*;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/** One immutable policy decision per affected shipment unit (or one legacy null-unit decision). */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(name = "cancellation_decisions")
public class CancellationDecision {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "request_id", nullable = false, updatable = false)
    @ToString.Exclude
    @EqualsAndHashCode.Exclude
    private CancellationRequest request;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Column(name = "shipment_unit_id", updatable = false)
    private UUID shipmentUnitId;

    @Enumerated(EnumType.STRING)
    @Column(name = "stage", nullable = false, updatable = false)
    private CancellationStage stage;

    @Enumerated(EnumType.STRING)
    @Column(name = "stage_source", nullable = false, updatable = false)
    private CancellationStageSource stageSource;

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

    @Enumerated(EnumType.STRING)
    @Column(name = "fault_party", nullable = false, updatable = false)
    @Builder.Default
    private FaultParty faultParty = FaultParty.UNDETERMINED;

    @Column(name = "fee_amount", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal feeAmount = BigDecimal.ZERO;

    @Column(name = "driver_compensation_amount", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal driverCompensationAmount = BigDecimal.ZERO;

    @Column(name = "currency", nullable = false, length = 3)
    @Builder.Default
    private String currency = "VND";

    @Column(name = "policy_version", nullable = false, updatable = false, length = 64)
    @Builder.Default
    private String policyVersion = "CANCEL_POLICY_V1";

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    @Builder.Default
    private CancellationDecisionStatus status = CancellationDecisionStatus.PENDING;

    @Column(name = "payment_operation_id")
    private UUID paymentOperationId;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    @Column(name = "resolved_at")
    private LocalDateTime resolvedAt;
}
