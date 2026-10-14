package fit.iuh.se.orderservice.dto.request;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Tạo / sửa chương trình khuyến mãi. Kiểm tra hợp lệ nằm ở
 * PromotionCampaignService để báo lỗi rõ từng trường bằng tiếng Việt.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class PromotionCampaignRequest {
    private String name;
    private String description;
    /** ORDER_MILESTONE | BULK_GRANT (MONTHLY_LOYALTY chỉ sửa, không tạo). */
    private String triggerType;

    private Integer requiredCompletedOrders;
    /** CAMPAIGN_PERIOD | PREVIOUS_MONTH | LAST_N_DAYS | LIFETIME */
    private String countingWindow;
    private Integer windowDays;
    private BigDecimal minCountedBaseFee;
    private Boolean repeatable;
    /** DONG | BAC | VANG | KIM_CUONG; rỗng = mọi hạng. */
    private List<String> eligibleTiers;
    private Boolean newEnterpriseOnly;
    /** Rỗng = mọi doanh nghiệp. */
    private List<UUID> targetEnterpriseIds;

    /** PERCENT | FIXED */
    private String discountType;
    /** PERCENT: 0–1 (vd. 0.2 = 20%); FIXED: số tiền. */
    private BigDecimal discountValue;
    private BigDecimal maxDiscountAmount;
    private BigDecimal minOrderBaseFee;
    /** STANDARD | EXPRESS; rỗng = mọi dịch vụ. */
    private List<String> serviceTypes;

    private Integer totalQuota;
    private Integer maxPerEnterprise;
    private BigDecimal budgetAmount;

    private LocalDateTime startsAt;
    private LocalDateTime endsAt;
    private Integer voucherValidDays;
    private LocalDateTime voucherExpiresAt;

    /** Chỉ cho chương trình tri ân tháng. */
    private List<Milestone> loyaltyMilestones;
    private BigDecimal minRedemptionRatio;

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class Milestone {
        private Integer orders;
        private BigDecimal rate;
    }
}
