package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.MembershipTier;
import jakarta.persistence.*;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/** Ảnh chụp hạng doanh nghiệp, tính lại mỗi tuần theo số đơn giao thành công. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "enterprise_tiers",
        indexes = @Index(name = "idx_enterprise_tiers_owner", columnList = "owner_user_id")
)
public class EnterpriseTier {
    @Id
    @Column(name = "enterprise_id")
    private UUID enterpriseId;

    /** Id người dùng IAM sở hữu doanh nghiệp (= orders.customer_id) — tra hạng theo JWT. */
    @Column(name = "owner_user_id")
    private UUID ownerUserId;

    @Enumerated(EnumType.STRING)
    @Column(name = "tier", nullable = false)
    private MembershipTier tier;

    @Column(name = "delivered_orders", nullable = false)
    private Integer deliveredOrders;

    @Column(name = "discount_rate", nullable = false, precision = 5, scale = 4)
    private BigDecimal discountRate;

    @Column(name = "evaluated_at", nullable = false)
    private LocalDateTime evaluatedAt;
}
