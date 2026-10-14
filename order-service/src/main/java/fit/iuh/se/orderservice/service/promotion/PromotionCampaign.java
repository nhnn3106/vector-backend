package fit.iuh.se.orderservice.service.promotion;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.Set;
import java.util.UUID;

/**
 * Một chương trình khuyến mãi (bảng {@code promotion_campaigns}). Đọc/ghi bằng
 * JdbcTemplate như EnterpriseLoyaltyService — không phải entity JPA.
 */
public record PromotionCampaign(
        UUID id,
        String name,
        String description,
        Status status,
        TriggerType triggerType,
        Integer requiredCompletedOrders,
        CountingWindow countingWindow,
        Integer windowDays,
        BigDecimal minCountedBaseFee,
        boolean repeatable,
        Set<String> eligibleTiers,
        boolean newEnterpriseOnly,
        DiscountType discountType,
        BigDecimal discountValue,
        BigDecimal maxDiscountAmount,
        BigDecimal minOrderBaseFee,
        Set<String> serviceTypes,
        Integer totalQuota,
        int maxPerEnterprise,
        BigDecimal budgetAmount,
        int issuedCount,
        BigDecimal issuedValue,
        LocalDateTime startsAt,
        LocalDateTime endsAt,
        int voucherValidDays,
        LocalDateTime voucherExpiresAt,
        String loyaltyMilestones,
        BigDecimal minRedemptionRatio,
        UUID createdBy,
        LocalDateTime createdAt,
        LocalDateTime updatedAt) {

    /** Chương trình tri ân tháng có sẵn (V10) — không tạo thêm được, không xoá được. */
    public static final UUID MONTHLY_LOYALTY_ID = UUID.fromString("00000000-0000-0000-0000-00000000a001");

    public enum Status { DRAFT, ACTIVE, PAUSED, ENDED }

    public enum TriggerType { ORDER_MILESTONE, BULK_GRANT, MONTHLY_LOYALTY }

    public enum DiscountType { PERCENT, FIXED }

    public enum CountingWindow { CAMPAIGN_PERIOD, PREVIOUS_MONTH, LAST_N_DAYS, LIFETIME }

    /**
     * Giá trị tối đa một voucher của chương trình có thể giảm — dùng để trừ ngân
     * sách lúc phát (Q7: tính theo giá trị tối đa, không bao giờ vượt ngân sách).
     */
    public BigDecimal voucherFaceValue() {
        return discountType == DiscountType.PERCENT ? maxDiscountAmount : discountValue;
    }

    /** Đang trong thời gian chạy và ở trạng thái ACTIVE. */
    public boolean runningAt(LocalDateTime now) {
        return status == Status.ACTIVE && !now.isBefore(startsAt) && (endsAt == null || now.isBefore(endsAt));
    }
}
