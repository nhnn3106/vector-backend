package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;

@Component
@RequiredArgsConstructor
public class EnterpriseLoyaltyPolicy {
    private final EnterpriseLoyaltyProperties properties;
    public record Award(int milestone, BigDecimal rate, BigDecimal average, BigDecimal amount, BigDecimal minimum) { }

    /**
     * Mốc / trần / tỉ lệ tối thiểu của voucher tri ân tháng. Lấy từ chương trình
     * MONTHLY_LOYALTY trong DB (admin sửa được); {@link #defaults()} là giá trị
     * trong cấu hình, dùng khi chưa có chương trình.
     */
    public record Settings(Map<Integer, BigDecimal> milestones, BigDecimal maxVoucherAmount,
                           int expiryDays, BigDecimal minRedemptionAverageRatio) { }

    public Settings defaults() {
        return new Settings(properties.getMilestones(), properties.getMaxVoucherAmount(),
                properties.getExpiryDays(), properties.getMinRedemptionAverageRatio());
    }

    public Optional<Award> evaluate(int count, BigDecimal average) {
        return evaluate(count, average, defaults());
    }

    public Optional<Award> evaluate(int count, BigDecimal average, Settings settings) {
        if (!properties.isEnabled() || count <= 0 || average == null || average.signum() < 0) return Optional.empty();
        var milestone = new TreeMap<>(settings.milestones()).floorEntry(count);
        if (milestone == null) return Optional.empty();
        return Optional.of(new Award(milestone.getKey(), milestone.getValue(), average,
                roundFreight(average.multiply(milestone.getValue())).min(settings.maxVoucherAmount()),
                roundFreight(average.multiply(settings.minRedemptionAverageRatio()))));
    }

    public static BigDecimal roundFreight(BigDecimal amount) {
        return amount.divide(new BigDecimal("1000"), 0, RoundingMode.HALF_UP).multiply(new BigDecimal("1000"));
    }
}
