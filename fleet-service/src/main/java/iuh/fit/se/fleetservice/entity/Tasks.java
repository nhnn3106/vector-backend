package iuh.fit.se.fleetservice.entity;

import java.time.LocalDateTime;
import java.util.UUID;

import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Entity
@Table(
        name = "driver_tasks",
        uniqueConstraints = @UniqueConstraint(
                name = "uk_driver_tasks_manifest_order_type",
                columnNames = {"manifest_id", "order_id", "task_type"}
        )
)
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Tasks {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "manifest_id")
    private UUID manifestId; // Tham chiếu sang Dispatcher Service

    @Column(name = "order_id", nullable = false)
    private UUID orderId; // Tham chiếu sang Order Service

    @Column(name = "driver_id")
    private UUID driverId; // Tài xế được gán thực thi task

    @Column(name = "vehicle_id")
    private UUID vehicleId; // Xe được sử dụng

    @Enumerated(EnumType.STRING)
    @Column(name = "task_type")
    private TaskType taskType;

    @Column(columnDefinition = "TEXT")
    private String address;

    private Double lat;
    private Double lng;

    @Column(name = "sequence_order")
    private Integer sequenceOrder;

    @Enumerated(EnumType.STRING)
    @Builder.Default
    private TaskStatus status = TaskStatus.ASSIGNED;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}
