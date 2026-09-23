package fit.iuh.se.orderservice.entities;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Doanh nghiệp chấm sao một tài xế cho một đơn đã giao. Đơn chia nhiều xe thì
 * mỗi tài xế có một dòng riêng, nên khoá duy nhất là (đơn, tài xế).
 * {@code driverId} là id hồ sơ tài xế bên fleet-service (giống
 * {@link ShipmentUnit#getDriverId()}), không phải id người dùng IAM.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "driver_ratings",
        uniqueConstraints = @UniqueConstraint(name = "uk_driver_ratings_order_driver", columnNames = {"order_id", "driver_id"}),
        indexes = @Index(name = "idx_driver_ratings_driver_created", columnList = "driver_id, created_at")
)
public class DriverRating {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "order_id", nullable = false)
    private UUID orderId;

    @Column(name = "driver_id", nullable = false)
    private UUID driverId;

    @Column(name = "business_user_id", nullable = false)
    private UUID businessUserId;

    @Column(name = "enterprise_id")
    private UUID enterpriseId;

    @Column(name = "stars", nullable = false)
    private Integer stars;

    @Column(name = "comment", length = 500)
    private String comment;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}
