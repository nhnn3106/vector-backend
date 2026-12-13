package fit.iuh.se.orderservice.entities.claim;

import jakarta.persistence.*;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** Hồ sơ thiếu/mất kiện — xem PLAN_BaoThieuKien.md mục 3. */
@Entity
@Table(name = "parcel_claims")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ParcelClaim {
    @Id
    private UUID id;

    @Column(name = "claim_code", nullable = false, unique = true, length = 30)
    private String claimCode;

    @Column(name = "order_id", nullable = false)
    private UUID orderId;

    @Column(name = "order_code", length = 50)
    private String orderCode;

    @Column(name = "business_user_id")
    private UUID businessUserId;

    @Enumerated(EnumType.STRING)
    @Column(name = "source", nullable = false, length = 20)
    private ClaimSource source;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    private ClaimStatus status;

    /** DRIVER / PLATFORM / NONE — chốt khi admin quyết định. */
    @Column(name = "liability", length = 20)
    private String liability;

    @Column(name = "reason", length = 30)
    private String reason;

    @Column(name = "description", columnDefinition = "text")
    private String description;

    /** Mảng JSON các URL ảnh do DN/người nhận cung cấp. */
    @Column(name = "evidence_urls", columnDefinition = "text")
    private String evidenceUrls;

    @Column(name = "requested_amount", precision = 15, scale = 2)
    private BigDecimal requestedAmount;

    @Column(name = "approved_amount", precision = 15, scale = 2)
    private BigDecimal approvedAmount;

    @Column(name = "fare_refund_amount", precision = 15, scale = 2)
    private BigDecimal fareRefundAmount;

    /** NONE / WARNING / SUSPEND_7D / SUSPEND_30D / BAN — admin chọn tay. */
    @Column(name = "driver_sanction", length = 20)
    private String driverSanction;

    @Column(name = "decided_by")
    private UUID decidedBy;

    @Column(name = "decided_at")
    private LocalDateTime decidedAt;

    @Column(name = "decision_note", columnDefinition = "text")
    private String decisionNote;

    /** NONE / PENDING_TRIP (chờ xong chuyến mới khoá, Q10) / APPLIED. */
    @Column(name = "sanction_status", length = 20)
    private String sanctionStatus;

    @Column(name = "sanction_applied_at")
    private LocalDateTime sanctionAppliedAt;

    /** Lời giải trình của tài xế (gửi từ app), nối thêm mỗi lần. */
    @Column(name = "driver_explanation", columnDefinition = "text")
    private String driverExplanation;

    @Column(name = "driver_explained_at")
    private LocalDateTime driverExplainedAt;

    /** Hạn DN xác nhận báo của người nhận / hạn bổ sung khi NEED_INFO. */
    @Column(name = "due_at")
    private LocalDateTime dueAt;

    @Column(name = "created_at", nullable = false)
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;

    @Version
    private Long version;

    @OneToMany(mappedBy = "claim", cascade = CascadeType.ALL, orphanRemoval = true, fetch = FetchType.EAGER)
    @OrderBy("unitCode ASC")
    @Builder.Default
    private List<ParcelClaimUnit> units = new ArrayList<>();
}
