package fit.iuh.se.orderservice.dto.response;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Chương trình khuyến mãi kèm số liệu cho trang admin. {@code conditionsLocked}
 * = đã phát voucher nên chỉ còn sửa được tên, mô tả, tăng quota/ngân sách và lùi
 * ngày kết thúc.
 */
public record PromotionCampaignResponse(
        UUID id, String name, String description, String status, String triggerType,
        Integer requiredCompletedOrders, String countingWindow, Integer windowDays, BigDecimal minCountedBaseFee,
        boolean repeatable, List<String> eligibleTiers, boolean newEnterpriseOnly, List<UUID> targetEnterpriseIds,
        String discountType, BigDecimal discountValue, BigDecimal maxDiscountAmount, BigDecimal minOrderBaseFee,
        List<String> serviceTypes, Integer totalQuota, int maxPerEnterprise, BigDecimal budgetAmount,
        LocalDateTime startsAt, LocalDateTime endsAt, int voucherValidDays, LocalDateTime voucherExpiresAt,
        List<Milestone> loyaltyMilestones, BigDecimal minRedemptionRatio,
        int issuedCount, BigDecimal issuedValue, int usedCount, BigDecimal usedAmount, int availableCount,
        int revokedCount, int enterpriseCount, boolean conditionsLocked,
        UUID createdBy, LocalDateTime createdAt, LocalDateTime updatedAt) {

    public record Milestone(int orders, BigDecimal rate) {
    }
}
