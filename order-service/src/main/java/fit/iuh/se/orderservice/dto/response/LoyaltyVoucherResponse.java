package fit.iuh.se.orderservice.dto.response;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

public record LoyaltyVoucherResponse(UUID id, String code, UUID enterpriseId, UUID ownerUserId,
        LocalDateTime sourcePeriodStart, LocalDateTime sourcePeriodEnd, int deliveredOrderCount,
        BigDecimal historicalAverageBaseShippingFee, int milestoneOrderCount, BigDecimal milestoneRate,
        BigDecimal voucherAmount, BigDecimal minimumEligibleBaseShippingFee, String status,
        LocalDateTime issuedAt, LocalDateTime expiresAt, LocalDateTime usedAt, UUID usedOrderId,
        String usedOrderCode, BigDecimal appliedAmount) { }
