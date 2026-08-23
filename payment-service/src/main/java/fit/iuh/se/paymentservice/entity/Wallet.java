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

    @Column(name = "user_id", nullable = false, unique = true, length = 100)
    private String userId; // Can be UUID string or numeric string

    @Column(name = "balance", nullable = false, precision = 19, scale = 2)
    private BigDecimal balance;

    @Column(name = "hold_balance", nullable = false, precision = 19, scale = 2, columnDefinition = "numeric(19,2) default 0.00")
    @Builder.Default
    private BigDecimal holdBalance = BigDecimal.ZERO;

    @Column(name = "cod_holding_balance", nullable = false, precision = 19, scale = 2, columnDefinition = "numeric(19,2) default 0.00")
    @Builder.Default
    private BigDecimal codHoldingBalance = BigDecimal.ZERO;

    @Column(name = "cod_limit", nullable = false, precision = 19, scale = 2, columnDefinition = "numeric(19,2) default 5000000.00")
    @Builder.Default
    private BigDecimal codLimit = BigDecimal.valueOf(5000000); // 5,000,000 VND default limit

    @Column(name = "is_cod_locked", nullable = false, columnDefinition = "boolean default false")
    @Builder.Default
    private Boolean isCodLocked = false;

    // --- NEW FIELDS FOR DRIVER FINANCIAL ECOSYSTEM ---
    
    @Column(name = "deposit_balance", nullable = false, precision = 19, scale = 2, columnDefinition = "numeric(19,2) default 0.00")
    @Builder.Default
    private BigDecimal depositBalance = BigDecimal.ZERO;

    @Column(name = "margin_loan_balance", nullable = false, precision = 19, scale = 2, columnDefinition = "numeric(19,2) default 0.00")
    @Builder.Default
    private BigDecimal marginLoanBalance = BigDecimal.ZERO;

    @Column(name = "credit_limit", nullable = false, precision = 19, scale = 2, columnDefinition = "numeric(19,2) default 0.00")
    @Builder.Default
    private BigDecimal creditLimit = BigDecimal.ZERO;

    @Column(name = "auto_deduct_rate", nullable = false, columnDefinition = "double precision default 0.5")
    @Builder.Default
    private Double autoDeductRate = 0.5; // 50% default deduction rate

    // --------------------------------------------------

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
