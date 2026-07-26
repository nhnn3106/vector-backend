package iuh.fit.se.fleetservice.entity;



import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.enums.Severity;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;
import java.util.UUID;

@Entity
@Table(name = "driver_incidents")
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Incidents {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "driver_id", nullable = false)
    private Drivers driver;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "vehicle_id")
    private Vehicles vehicle;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "task_id")
    private Tasks task;

    @Enumerated(EnumType.STRING)
    @Column(name = "incident_type")
    private IncidentType incidentType;

    @Enumerated(EnumType.STRING)
    private Severity severity;

    @Column(columnDefinition = "TEXT")
    private String description;

    private Double lat;
    private Double lng;

    @Column(name = "evidence_images", columnDefinition = "TEXT")
    private String evidenceImages; // Lưu trữ chuỗi JSON

    @Enumerated(EnumType.STRING)
    private IncidentStatus status;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @Column(name = "resolved_at")
    private LocalDateTime resolvedAt;
}