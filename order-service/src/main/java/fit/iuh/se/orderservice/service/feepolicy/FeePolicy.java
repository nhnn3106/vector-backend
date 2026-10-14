package fit.iuh.se.orderservice.service.feepolicy;

import fit.iuh.se.orderservice.enums.MembershipTier;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Ưu đãi & phí theo hạng: giảm cước doanh nghiệp, phí nền tảng tài xế (tỉ lệ,
 * 0.05 = 5%) và phí hoàn hàng (tỉ lệ trên cước khi giao không thành công).
 * Bất biến; mặc định lấy từ {@code tier.*} và {@code app.return-fee-rate}.
 */
public record FeePolicy(
        Map<MembershipTier, BigDecimal> enterpriseDiscountRates,
        Map<MembershipTier, BigDecimal> driverPlatformFeeRates,
        BigDecimal returnFeeRate) {

    /** Một mục khác nhau giữa hai chính sách. */
    public record Change(String field, String label, BigDecimal before, BigDecimal after) {
        public int direction() {
            return after.compareTo(before);
        }
    }

    public FeePolicy {
        enterpriseDiscountRates = normalize(enterpriseDiscountRates);
        driverPlatformFeeRates = normalize(driverPlatformFeeRates);
        returnFeeRate = scale(Objects.requireNonNull(returnFeeRate, "returnFeeRate"));
    }

    public BigDecimal discountRate(MembershipTier tier) {
        return enterpriseDiscountRates.getOrDefault(tier, BigDecimal.ZERO);
    }

    public BigDecimal platformFeeRate(MembershipTier tier) {
        return driverPlatformFeeRates.getOrDefault(tier, BigDecimal.ZERO);
    }

    /** Mọi mục khác nhau, theo thứ tự: giảm cước DN, phí nền tảng, phí hoàn. */
    public List<Change> diff(FeePolicy after) {
        List<Change> changes = new ArrayList<>();
        for (MembershipTier tier : MembershipTier.values()) {
            BigDecimal before = discountRate(tier);
            BigDecimal next = after.discountRate(tier);
            if (before.compareTo(next) != 0) {
                changes.add(new Change("enterpriseDiscountRates." + tier.name(),
                        "Giảm cước doanh nghiệp hạng " + tier.getLabel(), before, next));
            }
        }
        for (MembershipTier tier : MembershipTier.values()) {
            BigDecimal before = platformFeeRate(tier);
            BigDecimal next = after.platformFeeRate(tier);
            if (before.compareTo(next) != 0) {
                changes.add(new Change("driverPlatformFeeRates." + tier.name(),
                        "Phí nền tảng tài xế hạng " + tier.getLabel(), before, next));
            }
        }
        if (returnFeeRate.compareTo(after.returnFeeRate) != 0) {
            changes.add(new Change("returnFeeRate", "Phí hoàn hàng (đơn không giao được)", returnFeeRate, after.returnFeeRate));
        }
        return changes;
    }

    public Map<String, Object> toJson() {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("enterpriseDiscountRates", toStringKeys(enterpriseDiscountRates));
        json.put("driverPlatformFeeRates", toStringKeys(driverPlatformFeeRates));
        json.put("returnFeeRate", returnFeeRate);
        return json;
    }

    /** Đọc JSON (từ DB hoặc từ admin); thiếu hạng nào thì ném IllegalArgumentException. */
    @SuppressWarnings("unchecked")
    public static FeePolicy fromJson(Map<String, Object> json) {
        if (json == null) {
            throw new IllegalArgumentException("Thiếu chính sách phí.");
        }
        return new FeePolicy(
                readTiers((Map<String, Object>) json.get("enterpriseDiscountRates"), "Giảm cước doanh nghiệp"),
                readTiers((Map<String, Object>) json.get("driverPlatformFeeRates"), "Phí nền tảng tài xế"),
                readRate(json.get("returnFeeRate"), "Phí hoàn hàng"));
    }

    private static Map<MembershipTier, BigDecimal> readTiers(Map<String, Object> raw, String label) {
        if (raw == null) {
            throw new IllegalArgumentException("Thiếu " + label + ".");
        }
        Map<MembershipTier, BigDecimal> result = new EnumMap<>(MembershipTier.class);
        for (MembershipTier tier : MembershipTier.values()) {
            if (!raw.containsKey(tier.name())) {
                throw new IllegalArgumentException(label + ": thiếu hạng " + tier.getLabel() + ".");
            }
            result.put(tier, readRate(raw.get(tier.name()), label + " hạng " + tier.getLabel()));
        }
        return result;
    }

    private static BigDecimal readRate(Object value, String label) {
        if (value instanceof Number || value instanceof String) {
            try {
                return new BigDecimal(value.toString().trim());
            } catch (NumberFormatException ignored) {
                // rơi xuống lỗi chung bên dưới
            }
        }
        throw new IllegalArgumentException(label + " phải là một số (tỉ lệ, 0.05 = 5%).");
    }

    private static Map<String, BigDecimal> toStringKeys(Map<MembershipTier, BigDecimal> rates) {
        Map<String, BigDecimal> json = new LinkedHashMap<>();
        rates.forEach((tier, rate) -> json.put(tier.name(), rate));
        return json;
    }

    private static Map<MembershipTier, BigDecimal> normalize(Map<MembershipTier, BigDecimal> rates) {
        Map<MembershipTier, BigDecimal> copy = new EnumMap<>(MembershipTier.class);
        Objects.requireNonNull(rates, "rates").forEach((tier, rate) -> copy.put(tier, scale(rate)));
        return java.util.Collections.unmodifiableMap(copy);
    }

    private static BigDecimal scale(BigDecimal rate) {
        return rate.setScale(4, RoundingMode.HALF_UP);
    }
}
