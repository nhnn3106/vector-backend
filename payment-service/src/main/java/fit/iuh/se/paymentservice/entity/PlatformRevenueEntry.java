package fit.iuh.se.paymentservice.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.math.BigDecimal;
import java.time.Instant;

/**
 * Một khoản nền tảng giữ lại. Với cước: {@code platformAmount = paidFare -
 * driverShare}, trong đó {@code grossFare} là cước niêm yết (cơ sở trả tài
 * xế) và {@code promotionSubsidy = grossFare - paidFare} là ưu đãi hạng +
 * voucher nền tảng chịu. Xem PlatformRevenueLedger.
 */
@Entity
@Table(name = "platform_revenue_entries", uniqueConstraints =
        @UniqueConstraint(name = "uk_platform_revenue_source", columnNames = "source_key"))
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PlatformRevenueEntry {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Enumerated(EnumType.STRING)
    @Column(name = "kind", nullable = false, length = 32)
    private PlatformRevenueKind kind;

    @Column(name = "source_key", nullable = false, length = 200)
    private String sourceKey;

    @Column(name = "order_id", length = 100)
    private String orderId;

    @Column(name = "order_code", length = 100)
    private String orderCode;

    @Column(name = "driver_user_id", length = 100)
    private String driverUserId;

    @Column(name = "business_user_id", length = 100)
    private String businessUserId;

    @Column(name = "payer_user_id", length = 100)
    private String payerUserId;

    @Column(name = "reference_code", length = 100)
    private String referenceCode;

    @Column(name = "payment_method", length = 32)
    private String paymentMethod;

    @Column(name = "service_type", length = 32)
    private String serviceType;

    @Column(name = "gross_fare", precision = 19, scale = 2)
    private BigDecimal grossFare;

    @Column(name = "paid_fare", precision = 19, scale = 2)
    private BigDecimal paidFare;

    @Column(name = "fee_rate", precision = 6, scale = 4)
    private BigDecimal feeRate;

    @Column(name = "driver_share", precision = 19, scale = 2)
    private BigDecimal driverShare;

    @Column(name = "promotion_subsidy", precision = 19, scale = 2)
    private BigDecimal promotionSubsidy;

    @Column(name = "platform_amount", nullable = false, precision = 19, scale = 2)
    private BigDecimal platformAmount;

    @Column(name = "estimated", nullable = false)
    @Builder.Default
    private boolean estimated = false;

    @Column(name = "occurred_at", nullable = false)
    private Instant occurredAt;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;
}
