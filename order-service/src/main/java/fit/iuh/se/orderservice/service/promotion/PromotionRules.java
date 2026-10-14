package fit.iuh.se.orderservice.service.promotion;

import fit.iuh.se.orderservice.service.EnterpriseLoyaltyPolicy;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.util.Set;

/** Các phép tính thuần của chương trình khuyến mãi — không đụng DB để test được từng con số. */
public final class PromotionRules {

    static final ZoneId EVALUATION_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");

    private PromotionRules() {
    }

    /** Khoảng thời gian {@code [from, to)} đếm đơn hoàn thành; null = không chặn phía đó. */
    public record Window(LocalDateTime from, LocalDateTime to) {
    }

    /**
     * Số tiền một voucher giảm cho đơn có cước (sau ưu đãi hạng) {@code fee}.
     * PERCENT: cước × tỉ lệ, làm tròn tới 1.000đ, không quá trần; FIXED: số tiền
     * cố định. Không bao giờ quá cước.
     */
    public static BigDecimal discountFor(BigDecimal voucherAmount, BigDecimal discountRate, BigDecimal fee) {
        BigDecimal safeFee = fee == null ? BigDecimal.ZERO : fee.max(BigDecimal.ZERO);
        BigDecimal cap = voucherAmount == null ? BigDecimal.ZERO : voucherAmount;
        if (discountRate != null) {
            return EnterpriseLoyaltyPolicy.roundFreight(safeFee.multiply(discountRate)).min(cap).min(safeFee);
        }
        return cap.min(safeFee);
    }

    /**
     * Số voucher một doanh nghiệp được nhận từ chương trình theo mốc khi đã có
     * {@code completedOrders} đơn: mỗi {@code required} đơn một voucher nếu lặp
     * lại (tối đa {@code maxPerEnterprise}), không thì nhiều nhất một.
     */
    public static int entitledVouchers(int completedOrders, int required, boolean repeatable, int maxPerEnterprise) {
        if (required <= 0 || completedOrders < required) {
            return 0;
        }
        int earned = completedOrders / required;
        return repeatable ? Math.min(earned, maxPerEnterprise) : 1;
    }

    /**
     * Còn bao nhiêu đơn nữa để nhận voucher kế tiếp; null khi đã nhận đủ số voucher
     * tối đa của chương trình.
     */
    public static Integer ordersToNextVoucher(int completedOrders, int required, int alreadyIssued,
                                              boolean repeatable, int maxPerEnterprise) {
        int cap = repeatable ? maxPerEnterprise : 1;
        if (alreadyIssued >= cap) {
            return null;
        }
        return Math.max(0, required * (alreadyIssued + 1) - completedOrders);
    }

    /** Khoảng đếm đơn của chương trình tại thời điểm {@code now} (giờ lưu trong DB = giờ máy chủ). */
    public static Window countingWindow(PromotionCampaign campaign, LocalDateTime now) {
        PromotionCampaign.CountingWindow window = campaign.countingWindow();
        if (window == null) {
            return new Window(null, null);
        }
        return switch (window) {
            case CAMPAIGN_PERIOD -> new Window(campaign.startsAt(), campaign.endsAt());
            case LAST_N_DAYS -> new Window(now.minusDays(campaign.windowDays()), null);
            case LIFETIME -> new Window(null, null);
            case PREVIOUS_MONTH -> {
                YearMonth previous = YearMonth.from(now.atZone(ZoneId.systemDefault())
                        .withZoneSameInstant(EVALUATION_ZONE)).minusMonths(1);
                yield new Window(toStored(previous.atDay(1).atStartOfDay()),
                        toStored(previous.plusMonths(1).atDay(1).atStartOfDay()));
            }
        };
    }

    /** Hạng của doanh nghiệp có được nhận không; doanh nghiệp chưa xét hạng coi như hạng thấp nhất. */
    public static boolean tierAllowed(Set<String> eligibleTiers, String enterpriseTier) {
        return eligibleTiers == null || eligibleTiers.isEmpty()
                || eligibleTiers.contains(enterpriseTier == null ? "DONG" : enterpriseTier);
    }

    /** Voucher có dùng được cho loại dịch vụ của đơn không; voucher không giới hạn dịch vụ thì luôn được. */
    public static boolean serviceAllowed(Set<String> serviceTypes, String serviceType) {
        return serviceTypes == null || serviceTypes.isEmpty() || serviceType == null || serviceTypes.contains(serviceType);
    }

    /** Hạn dùng của voucher phát lúc {@code now}: sau số ngày hiệu lực, không quá ngày hết hạn cố định. */
    public static LocalDateTime voucherExpiry(PromotionCampaign campaign, LocalDateTime now) {
        LocalDateTime byDays = now.plusDays(campaign.voucherValidDays());
        return campaign.voucherExpiresAt() != null && campaign.voucherExpiresAt().isBefore(byDays)
                ? campaign.voucherExpiresAt() : byDays;
    }

    /** Còn quota và ngân sách để phát thêm {@code extra} voucher không. */
    public static boolean canIssue(PromotionCampaign campaign, int alreadyIssuedNow, BigDecimal valueIssuedNow) {
        if (campaign.totalQuota() != null && alreadyIssuedNow >= campaign.totalQuota()) {
            return false;
        }
        return campaign.budgetAmount() == null
                || valueIssuedNow.add(campaign.voucherFaceValue()).compareTo(campaign.budgetAmount()) <= 0;
    }

    private static LocalDateTime toStored(LocalDateTime vietnamTime) {
        return vietnamTime.atZone(EVALUATION_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
    }
}
