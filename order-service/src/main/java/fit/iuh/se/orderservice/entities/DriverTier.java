package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.MembershipTier;
import jakarta.persistence.*;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Ảnh chụp hạng tài xế, tính lại mỗi tuần (xem TierService). Điểm sao hiển
 * thị ở profile là con số của lần tính gần nhất, không phải trung bình tức thời.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(name = "driver_tiers")
public class DriverTier {
    /** Id hồ sơ tài xế bên fleet-service. */
    @Id
    @Column(name = "driver_id")
    private UUID driverId;

    @Enumerated(EnumType.STRING)
    @Column(name = "tier", nullable = false)
    private MembershipTier tier;

    @Column(name = "avg_rating", nullable = false, precision = 3, scale = 2)
    private BigDecimal avgRating;

    @Column(name = "rating_count", nullable = false)
    private Integer ratingCount;

    @Column(name = "success_rate", nullable = false, precision = 5, scale = 4)
    private BigDecimal successRate;

    @Column(name = "on_time_rate", nullable = false, precision = 5, scale = 4)
    private BigDecimal onTimeRate;

    @Column(name = "delivery_count", nullable = false)
    private Integer deliveryCount;

    @Column(name = "platform_fee_rate", nullable = false, precision = 5, scale = 4)
    private BigDecimal platformFeeRate;

    @Column(name = "evaluated_at", nullable = false)
    private LocalDateTime evaluatedAt;
}
