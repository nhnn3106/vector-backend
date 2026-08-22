package fit.iuh.se.paymentservice.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;

@Entity
@Table(name = "wallets")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Wallet {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "user_id", nullable = false, unique = true)
    private Long userId; // Can be driverId or customerId

    @Column(name = "balance", nullable = false, precision = 19, scale = 2)
    private BigDecimal balance;

    @Column(name = "hold_balance", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal holdBalance = BigDecimal.ZERO;

    @Column(name = "cod_holding_balance", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal codHoldingBalance = BigDecimal.ZERO;

    @Column(name = "cod_limit", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal codLimit = BigDecimal.valueOf(5000000); // 5,000,000 VND default limit

    @Column(name = "is_cod_locked", nullable = false)
    @Builder.Default
    private Boolean isCodLocked = false;

    @Column(name = "currency", nullable = false, length = 10)
    @Builder.Default
    private String currency = "VND";

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}
