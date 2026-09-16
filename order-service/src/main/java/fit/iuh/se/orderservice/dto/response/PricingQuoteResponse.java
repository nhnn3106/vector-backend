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
    private BigDecimal shippingFee;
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
