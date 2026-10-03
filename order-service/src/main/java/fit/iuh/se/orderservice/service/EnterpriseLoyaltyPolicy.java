package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Optional;
import java.util.TreeMap;

@Component
@RequiredArgsConstructor
public class EnterpriseLoyaltyPolicy {
    private final EnterpriseLoyaltyProperties properties;
    public record Award(int milestone, BigDecimal rate, BigDecimal average, BigDecimal amount, BigDecimal minimum) { }

    public Optional<Award> evaluate(int count, BigDecimal average) {
        if (!properties.isEnabled() || count <= 0 || average == null || average.signum() < 0) return Optional.empty();
        var milestone = new TreeMap<>(properties.getMilestones()).floorEntry(count);
        if (milestone == null) return Optional.empty();
        return Optional.of(new Award(milestone.getKey(), milestone.getValue(), average,
                roundFreight(average.multiply(milestone.getValue())).min(properties.getMaxVoucherAmount()),
                roundFreight(average.multiply(properties.getMinRedemptionAverageRatio()))));
    }

    public static BigDecimal roundFreight(BigDecimal amount) {
        return amount.divide(new BigDecimal("1000"), 0, RoundingMode.HALF_UP).multiply(new BigDecimal("1000"));
    }
}
