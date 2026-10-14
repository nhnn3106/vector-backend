package fit.iuh.se.orderservice.dto.response;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Một voucher của doanh nghiệp. Các trường kỳ xét / số đơn / mốc chỉ có ở
 * voucher tri ân tháng; voucher chương trình khuyến mãi để null. Với
 * {@code discountType = PERCENT}, {@code voucherAmount} là mức giảm tối đa.
 */
public record LoyaltyVoucherResponse(UUID id, String code, UUID enterpriseId, UUID ownerUserId,
        LocalDateTime sourcePeriodStart, LocalDateTime sourcePeriodEnd, Integer deliveredOrderCount,
        BigDecimal historicalAverageBaseShippingFee, Integer milestoneOrderCount, BigDecimal milestoneRate,
        BigDecimal voucherAmount, BigDecimal minimumEligibleBaseShippingFee, String status,
        LocalDateTime issuedAt, LocalDateTime expiresAt, LocalDateTime usedAt, UUID usedOrderId,
        String usedOrderCode, BigDecimal appliedAmount,
        UUID campaignId, String campaignName, String discountType, BigDecimal discountRate,
        List<String> serviceTypes, LocalDateTime revokedAt) { }
