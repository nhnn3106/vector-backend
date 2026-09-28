package fit.iuh.se.paymentservice.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * Một lệnh rút tiền về tài khoản ngân hàng.
 *
 * Thông tin ngân hàng được chụp lại tại thời điểm tạo lệnh thay vì tham chiếu
 * tới {@link BankAccount}: người dùng có thể sửa hoặc xoá tài khoản sau đó, còn
 * chứng từ đối soát thì phải giữ nguyên số đã chuyển tới đâu.
 */
@Entity
@Table(name = "withdrawal_requests")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WithdrawalRequest {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "request_code", nullable = false, unique = true, length = 50)
    private String requestCode;

    @Column(name = "user_id", nullable = false, length = 100)
    private String userId;

    /** Số tiền trừ khỏi ví. */
    @Column(name = "amount", nullable = false, precision = 19, scale = 2)
    private BigDecimal amount;

    @Column(name = "fee_amount", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal feeAmount = BigDecimal.ZERO;

    /** Số tiền thực chuyển vào ngân hàng, bằng amount trừ phí. */
    @Column(name = "net_amount", nullable = false, precision = 19, scale = 2)
    private BigDecimal netAmount;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    @Builder.Default
    private WithdrawalStatus status = WithdrawalStatus.PENDING;

    @Column(name = "bank_code", nullable = false, length = 20)
    private String bankCode;

    @Column(name = "bank_name", nullable = false, length = 150)
    private String bankName;

    @Column(name = "account_number", nullable = false, length = 50)
    private String accountNumber;

    @Column(name = "account_holder", nullable = false, length = 150)
    private String accountHolder;

    /** Rút từ số dư thường hay hoàn ký quỹ. Dòng cũ (trước khi có cột) coi là BALANCE. */
    @Enumerated(EnumType.STRING)
    @Column(name = "source", length = 20, columnDefinition = "varchar(20) default 'BALANCE'")
    @Builder.Default
    private WithdrawalSource source = WithdrawalSource.BALANCE;

    /**
     * Ảnh VietQR để kế toán quét chuyển khoản tới tài khoản người rút (không lưu DB,
     * tính khi trả về danh sách chờ duyệt).
     */
    @Transient
    private String transferQrUrl;

    /** Nội dung chuyển khoản gắn trong transferQrUrl, để kế toán đối chiếu sau khi quét. */
    @Transient
    private String transferContent;

    @Column(name = "reject_reason", length = 255)
    private String rejectReason;

    /** Id người duyệt hoặc từ chối, lấy từ token của quản trị viên. */
    @Column(name = "processed_by", length = 100)
    private String processedBy;

    @CreationTimestamp
    @Column(name = "requested_at", updatable = false)
    private LocalDateTime requestedAt;

    @Column(name = "processed_at")
    private LocalDateTime processedAt;
}
