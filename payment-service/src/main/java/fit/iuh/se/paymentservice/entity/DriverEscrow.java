package fit.iuh.se.paymentservice.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * Ký quỹ tiền hàng của MỘT tài xế cho MỘT đơn. {@code wallets.hold_balance}
 * là con số gộp (ký quỹ mọi đơn + lệnh rút đang chờ) nên không được dùng để
 * quyết định trả/chuyển bao nhiêu cho một đơn — trước đây đơn thiếu ký quỹ
 * lấy nhầm tiền của đơn khác. Mọi thao tác chỉ chạm tới phần còn lại của
 * đúng dòng này (xem DriverEscrowLedger).
 */
@Entity
@Table(name = "driver_escrows", uniqueConstraints =
        @UniqueConstraint(name = "uk_driver_escrow_order_driver", columnNames = {"order_id", "driver_user_id"}))
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverEscrow {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "order_id", nullable = false, length = 100)
    private String orderId;

    /** Khoá ví chuẩn (id người dùng IAM), như wallets.user_id. */
    @Column(name = "driver_user_id", nullable = false, length = 100)
    private String driverUserId;

    @Column(name = "order_code", length = 100)
    private String orderCode;

    @Column(name = "held_amount", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal heldAmount = BigDecimal.ZERO;

    @Column(name = "released_amount", nullable = false, precision = 19, scale = 2)
    @Builder.Default
    private BigDecimal releasedAmount = BigDecimal.ZERO;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    @Version
    @Column(name = "version", nullable = false)
    private long version;

    public BigDecimal available() {
        return heldAmount.subtract(releasedAmount);
    }
}
