package fit.iuh.se.paymentservice.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;

/**
 * Tài khoản ngân hàng nhận tiền khi rút. Dùng chung cho cả tài xế và doanh
 * nghiệp nên khoá theo {@code userId} thay vì {@code driverId}.
 */
@Entity
@Table(
        name = "bank_accounts",
        uniqueConstraints = @UniqueConstraint(
                name = "uk_bank_accounts_user_number",
                columnNames = {"user_id", "account_number"})
)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class BankAccount {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "user_id", nullable = false, length = 100)
    private String userId;

    /** Mã ngân hàng theo chuẩn VietQR, ví dụ MB, VCB, TCB. */
    @Column(name = "bank_code", nullable = false, length = 20)
    private String bankCode;

    @Column(name = "bank_name", nullable = false, length = 150)
    private String bankName;

    @Column(name = "account_number", nullable = false, length = 50)
    private String accountNumber;

    @Column(name = "account_holder", nullable = false, length = 150)
    private String accountHolder;

    @Column(name = "is_default", nullable = false, columnDefinition = "boolean default false")
    @Builder.Default
    private Boolean isDefault = false;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private LocalDateTime updatedAt;
}
