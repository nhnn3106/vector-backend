package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.config.TierProperties.DriverLevel;
import fit.iuh.se.orderservice.config.TierProperties.EnterpriseLevel;
import fit.iuh.se.orderservice.enums.MembershipTier;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Comparator;
import java.util.Optional;

/**
 * Luật xếp hạng thuần (không đụng DB) — mọi con số lấy từ {@link TierProperties}.
 * Một bậc chỉ đạt được khi thoả TẤT CẢ tiêu chí của bậc đó; xét từ bậc cao
 * xuống, bậc đầu tiên thoả là kết quả.
 */
@Component
@RequiredArgsConstructor
public class TierPolicy {
    private final TierProperties properties;

    /** Số liệu thô của một tài xế trong cửa sổ xét hạng. */
    public record DriverStats(
            long sumStars,
            int ratingCount,
            int successCount,
            int failedCount,
            int onTimeCount,
            int timedCount) {
    }

    public record DriverEvaluation(
            MembershipTier tier,
            BigDecimal avgRating,
            BigDecimal successRate,
            BigDecimal onTimeRate,
            int deliveryCount,
            BigDecimal platformFeeRate) {
    }

    public DriverEvaluation evaluateDriver(DriverStats stats) {
        TierProperties.Driver config = properties.getDriver();

        // Trộn điểm mặc định như priorWeight đánh giá ảo: tài xế mới là 5,0 và
        // một đánh giá 1 sao đầu tiên không kéo tụt hạng ngay lập tức.
        double avg = (stats.sumStars() + config.getPriorStars() * config.getPriorWeight())
                / (stats.ratingCount() + config.getPriorWeight());
        int outcomes = stats.successCount() + stats.failedCount();
        double successRate = outcomes < config.getMinOutcomesForRates()
                ? 1.0
                : (double) stats.successCount() / outcomes;
        double onTimeRate = stats.timedCount() < config.getMinOutcomesForRates()
                ? 1.0
                : (double) stats.onTimeCount() / stats.timedCount();

        DriverLevel level = config.getLevels().stream()
                .sorted(Comparator.comparing(DriverLevel::getTier).reversed())
                .filter(candidate -> avg >= candidate.getMinAvgRating()
                        && successRate >= candidate.getMinSuccessRate()
                        && onTimeRate >= candidate.getMinOnTimeRate()
                        && stats.successCount() >= candidate.getMinDeliveries())
                .findFirst()
                .orElseGet(() -> lowestDriverLevel());

        return new DriverEvaluation(
                level.getTier(),
                BigDecimal.valueOf(avg).setScale(2, RoundingMode.HALF_UP),
                BigDecimal.valueOf(successRate).setScale(4, RoundingMode.HALF_UP),
                BigDecimal.valueOf(onTimeRate).setScale(4, RoundingMode.HALF_UP),
                stats.successCount(),
                level.getPlatformFeeRate());
    }

    /** Tiền ưu đãi, làm tròn tới 100đ gần nhất. */
    public static BigDecimal discountAmount(BigDecimal base, BigDecimal rate) {
        if (base == null || rate == null || rate.signum() <= 0 || base.signum() <= 0) {
            return BigDecimal.ZERO;
        }
        BigDecimal hundred = BigDecimal.valueOf(100);
        return base.multiply(rate)
                .divide(hundred, 0, RoundingMode.HALF_UP)
                .multiply(hundred);
    }

    public EnterpriseLevel evaluateEnterprise(int deliveredOrders) {
        return properties.getEnterprise().getLevels().stream()
                .sorted(Comparator.comparing(EnterpriseLevel::getTier).reversed())
                .filter(candidate -> deliveredOrders >= candidate.getMinDeliveredOrders())
                .findFirst()
                .orElseGet(() -> lowestEnterpriseLevel());
    }

    public DriverLevel lowestDriverLevel() {
        return properties.getDriver().getLevels().stream()
                .min(Comparator.comparing(DriverLevel::getTier))
                .orElseThrow(() -> new IllegalStateException("tier.driver.levels must not be empty"));
    }

    public EnterpriseLevel lowestEnterpriseLevel() {
        return properties.getEnterprise().getLevels().stream()
                .min(Comparator.comparing(EnterpriseLevel::getTier))
                .orElseThrow(() -> new IllegalStateException("tier.enterprise.levels must not be empty"));
    }

    public Optional<DriverLevel> nextDriverLevel(MembershipTier current) {
        return properties.getDriver().getLevels().stream()
                .filter(level -> level.getTier().compareTo(current) > 0)
                .min(Comparator.comparing(DriverLevel::getTier));
    }

    public Optional<EnterpriseLevel> nextEnterpriseLevel(MembershipTier current) {
        return properties.getEnterprise().getLevels().stream()
                .filter(level -> level.getTier().compareTo(current) > 0)
                .min(Comparator.comparing(EnterpriseLevel::getTier));
    }
}
