package fit.iuh.se.orderservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PricingQuoteResponse {
    /** Cước phải trả — đã trừ ưu đãi hạng doanh nghiệp nếu có. */
    private BigDecimal shippingFee;
    /** Cước theo bảng giá, trước ưu đãi hạng. */
    private BigDecimal baseShippingFee;
    private fit.iuh.se.orderservice.enums.MembershipTier tier;
    private String tierLabel;
    private BigDecimal tierDiscountRate;
    private BigDecimal tierDiscountAmount;
    private java.util.UUID loyaltyVoucherId;
    private String loyaltyVoucherCode;
    private BigDecimal loyaltyVoucherAmount;
    private String currency;
    private Double distanceKm;
    private Double durationMinutes;
    private BigDecimal baseFare;
    private BigDecimal distanceFee;
    private BigDecimal serviceMultiplier;
    private BigDecimal surgeMultiplier;
    private BigDecimal surgeFee;
    private boolean peakTime;
    private Integer packageCount;
    private Double totalWeightKg;
    private Double totalVolumeCbm;
}
