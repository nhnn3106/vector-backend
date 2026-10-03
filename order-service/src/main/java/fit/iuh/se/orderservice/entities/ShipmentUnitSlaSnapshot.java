package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.SlaStartRule;
import fit.iuh.se.orderservice.enums.SlaStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/** Immutable SLA promise captured from authoritative pickup completion data. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "shipment_unit_sla_snapshots",
        uniqueConstraints = @UniqueConstraint(
                name = "uk_shipment_unit_sla_snapshots_unit",
                columnNames = "shipment_unit_id")
)
public class ShipmentUnitSlaSnapshot {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @OneToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "shipment_unit_id", nullable = false, updatable = false)
    private ShipmentUnit shipmentUnit;

    @Column(name = "sla_policy_version", nullable = false, updatable = false, length = 64)
    private String slaPolicyVersion;

    @Enumerated(EnumType.STRING)
    @Column(name = "service_type", nullable = false, updatable = false, length = 32)
    private ServiceType serviceType;

    @Enumerated(EnumType.STRING)
    @Column(name = "sla_start_rule", nullable = false, updatable = false, length = 32)
    private SlaStartRule slaStartRule;

    @Column(name = "sla_start_at", nullable = false, updatable = false)
    private LocalDateTime slaStartAt;

    @Column(name = "route_estimate_seconds", nullable = false, updatable = false)
    private Long routeEstimateSeconds;

    @Column(name = "route_estimate_source", nullable = false, updatable = false, length = 64)
    private String routeEstimateSource;

    @Column(name = "route_estimate_calculated_at", nullable = false, updatable = false)
    private LocalDateTime routeEstimateCalculatedAt;

    @Column(name = "route_multiplier", nullable = false, updatable = false, precision = 8, scale = 4)
    private BigDecimal routeMultiplier;

    @Column(name = "fixed_buffer_seconds", nullable = false, updatable = false)
    private Long fixedBufferSeconds;

    @Column(name = "sla_duration_seconds", nullable = false, updatable = false)
    private Long slaDurationSeconds;

    @Column(name = "sla_deadline_at", nullable = false, updatable = false)
    private LocalDateTime slaDeadlineAt;

    @Column(name = "grace_period_seconds", nullable = false, updatable = false)
    private Long gracePeriodSeconds;

    @Column(name = "effective_deadline_at", nullable = false)
    private LocalDateTime effectiveDeadlineAt;

    @Column(name = "effective_on_time_deadline", nullable = false)
    private LocalDateTime effectiveOnTimeDeadline;

    @Enumerated(EnumType.STRING)
    @Column(name = "sla_status", nullable = false, length = 32)
    private SlaStatus slaStatus;

    @CreationTimestamp
    @Column(name = "snapshot_created_at", nullable = false, updatable = false)
    private LocalDateTime snapshotCreatedAt;
}
