package fit.iuh.se.paymentservice.entity;

import fit.iuh.se.paymentservice.listener.PaymentTransactionNotifyListener;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;

@Entity
@Table(name = "payment_transactions")
@EntityListeners(PaymentTransactionNotifyListener.class)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PaymentTransaction {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "wallet_id", nullable = false)
    private Wallet wallet;

    @Column(name = "amount", nullable = false, precision = 19, scale = 2)
    private BigDecimal amount;

    // --- DOUBLE-ENTRY LEDGER FIELDS ---
    @Column(name = "balance_before", precision = 19, scale = 2)
    private BigDecimal balanceBefore;

    @Column(name = "balance_after", precision = 19, scale = 2)
    private BigDecimal balanceAfter;

    @Column(name = "reference_id", length = 100)
    private String referenceId;

    @Column(name = "reference_type", length = 50)
    private String referenceType; // e.g. TRIP, MARGIN_LOAN, WITHDRAWAL
    // -----------------------------------

    @Enumerated(EnumType.STRING)
    @Column(name = "transaction_type", nullable = false, length = 50)
    private TransactionType transactionType;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    private TransactionStatus status;

    @Column(name = "order_id")
    private String orderId;

    @Column(name = "description", length = 255)
    private String description;

    @Column(name = "reference_code", length = 100, unique = true)
    private String referenceCode; // External ref like Sepay transaction ID

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;

    /**
     * Chỉ để hiển thị, không lưu DB: dòng giữ phí ship đơn trả trước (PAYMENT
     * PENDING) giữ nguyên PENDING mãi vì tất toán/hoàn ghi dòng riêng — bảng kê
     * đối soát cần đúng dòng giữ gốc. Sổ ví điền trường này (HELD / SETTLED /
     * REFUNDED, xem {@code PrepaidHoldStates}) để web không hiện "PENDING" cho
     * đơn đã xong.
     */
    @Transient
    private String holdState;
}
