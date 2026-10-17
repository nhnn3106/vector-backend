package fit.iuh.se.orderservice.service.feepolicy;

import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Audience;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Content;
import fit.iuh.se.orderservice.service.TierPolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService.Schedule;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Soạn thông báo đổi ưu đãi & phí theo hạng cho một nhóm (loại người dùng × hạng).
 * Mọi mục thay đổi đều liệt kê; phần "ảnh hưởng tới bạn" tính theo hạng của
 * chính người nhận, trên một đơn mẫu cước gốc {@value #SAMPLE_FARE}đ.
 */
public final class FeePolicyNoticeComposer {

    static final long SAMPLE_FARE = 30_000L;
    private static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm");

    private FeePolicyNoticeComposer() {}

    public static Content compose(Schedule schedule, String stage, Audience audience, MembershipTier tier) {
        String day = day(schedule.effectiveAt());
        String moment = moment(schedule.effectiveAt());
        List<FeePolicy.Change> changes = schedule.changes();
        FeePolicy before = schedule.before();
        FeePolicy after = schedule.policy();

        if (FeePolicyService.STAGE_CANCELED.equals(stage)) {
            String reason = notBlank(schedule.cancelReason()) ? " Lý do: " + schedule.cancelReason().trim() + "." : "";
            String tail = schedule.replacedBy() != null
                    ? " Thay bằng một thay đổi mới, bạn sẽ nhận thông báo riêng."
                    : " Ưu đãi và phí hiện hành giữ nguyên.";
            String body = "Thay đổi ưu đãi & phí theo hạng dự kiến áp dụng từ " + day + " đã được huỷ." + reason + tail;
            StringBuilder detail = new StringBuilder(body).append("\n\nCác mục lẽ ra thay đổi:\n");
            changes.forEach(change -> detail.append("• ").append(line(change)).append(" (không áp dụng)\n"));
            return new Content("Huỷ thay đổi ưu đãi & phí dự kiến áp dụng " + day, body, detail.toString().trim());
        }

        String title = switch (stage) {
            case FeePolicyService.STAGE_REMINDER -> "Nhắc lại: ưu đãi & phí theo hạng mới áp dụng từ " + day;
            case FeePolicyService.STAGE_APPLIED -> "Ưu đãi & phí theo hạng mới đã áp dụng từ " + day;
            default -> "Ưu đãi & phí theo hạng thay đổi từ " + day;
        };

        String tierLabel = tier.getLabel();
        List<String> personal = new ArrayList<>();
        String headline;
        if (audience == Audience.BUSINESS) {
            BigDecimal was = before.discountRate(tier);
            BigDecimal now = after.discountRate(tier);
            headline = was.compareTo(now) == 0
                    ? "Mức giảm cước hạng " + tierLabel + " của bạn giữ nguyên " + percent(now) + "."
                    : "Hạng " + tierLabel + " của bạn: giảm cước " + percent(was) + " → " + percent(now) + ".";
            personal.add("Đơn cước gốc " + vnd(SAMPLE_FARE) + ": bạn trả " + range(
                    businessPays(was), businessPays(now)));
            if (before.returnFeeRate().compareTo(after.returnFeeRate()) != 0) {
                personal.add("Đơn " + vnd(SAMPLE_FARE) + " phải hoàn vì không có người nhận: phí hoàn " + range(
                        returnFee(before.returnFeeRate()), returnFee(after.returnFeeRate())));
            }
        } else {
            BigDecimal was = before.platformFeeRate(tier);
            BigDecimal now = after.platformFeeRate(tier);
            headline = was.compareTo(now) == 0
                    ? "Phí nền tảng hạng " + tierLabel + " của bạn giữ nguyên " + percent(now) + "."
                    : "Hạng " + tierLabel + " của bạn: phí nền tảng " + percent(was) + " → " + percent(now) + ".";
            personal.add("Chuyến cước gốc " + vnd(SAMPLE_FARE) + ": bạn nhận ≈ " + range(driverEarns(was), driverEarns(now)));
            if (before.returnFeeRate().compareTo(after.returnFeeRate()) != 0) {
                personal.add("Đơn " + vnd(SAMPLE_FARE) + " phải hoàn vì không có người nhận: phí hoàn trả cho bạn " + range(
                        returnFee(before.returnFeeRate()), returnFee(after.returnFeeRate())));
            }
        }
        long otherChanges = changes.stream().filter(change -> !concerns(change, audience, tier)).count();
        String body = headline + (personal.isEmpty() ? "" : " " + personal.get(0) + ".")
                + (otherChanges > 0 ? " (+" + otherChanges + " mục khác)" : "") + " Bấm để xem chi tiết.";

        StringBuilder detail = new StringBuilder();
        switch (stage) {
            case FeePolicyService.STAGE_REMINDER -> detail.append("Nhắc lại: ưu đãi & phí theo hạng mới sẽ áp dụng từ ");
            case FeePolicyService.STAGE_APPLIED -> detail.append("Ưu đãi & phí theo hạng mới đã áp dụng từ ");
            default -> detail.append("Vector thông báo thay đổi ưu đãi & phí theo hạng, áp dụng từ ");
        }
        detail.append(moment).append(" (giờ Việt Nam).\n");
        if (notBlank(schedule.reason())) {
            detail.append("\nLý do: ").append(schedule.reason().trim()).append('\n');
        }
        detail.append("\nCác mục thay đổi:\n");
        if (changes.isEmpty()) {
            detail.append("• Quay về mức mặc định.\n");
        }
        changes.forEach(change -> detail.append("• ").append(line(change)).append('\n'));
        detail.append("\nẢnh hưởng tới bạn (hạng ").append(tierLabel).append("):\n");
        personal.forEach(text -> detail.append("• ").append(text).append('\n'));
        detail.append('\n');
        if (audience == Audience.BUSINESS) {
            detail.append("Áp dụng cho đơn tạo từ ").append(moment)
                    .append(". Đơn tạo trước đó giữ mức cũ, kể cả khi giao hoặc hoàn sau thời điểm này. ");
        } else {
            detail.append("Áp dụng cho đơn được đặt từ ").append(moment)
                    .append(". Đơn đặt trước đó tính theo mức cũ, kể cả khi bạn giao sau thời điểm này. ");
        }
        detail.append("Hạng của bạn có thể đổi theo kết quả xét hạng hằng tuần.\n")
                .append("Xem đầy đủ trong mục \"Bảng giá cước\".");
        return new Content(title, body, detail.toString());
    }

    /** Mục này đã nói trong dòng tóm tắt của người nhận chưa (để đếm "+N mục khác"). */
    private static boolean concerns(FeePolicy.Change change, Audience audience, MembershipTier tier) {
        return change.field().equals(audience == Audience.BUSINESS
                ? "enterpriseDiscountRates." + tier.name()
                : "driverPlatformFeeRates." + tier.name());
    }

    private static String line(FeePolicy.Change change) {
        String direction = change.direction() > 0 ? " (tăng)" : change.direction() < 0 ? " (giảm)" : "";
        String suffix = "returnFeeRate".equals(change.field()) ? " cước" : "";
        return change.label() + ": " + percent(change.before()) + suffix + " → " + percent(change.after()) + suffix + direction;
    }

    private static BigDecimal businessPays(BigDecimal discountRate) {
        BigDecimal fare = BigDecimal.valueOf(SAMPLE_FARE);
        return fare.subtract(TierPolicy.discountAmount(fare, discountRate));
    }

    private static BigDecimal driverEarns(BigDecimal platformFeeRate) {
        BigDecimal fare = BigDecimal.valueOf(SAMPLE_FARE);
        return fare.subtract(fare.multiply(platformFeeRate).setScale(0, RoundingMode.HALF_UP));
    }

    private static BigDecimal returnFee(BigDecimal rate) {
        return BigDecimal.valueOf(SAMPLE_FARE).multiply(rate).setScale(0, RoundingMode.HALF_UP);
    }

    private static String range(BigDecimal before, BigDecimal after) {
        int compare = after.compareTo(before);
        String text = vnd(before) + " → " + vnd(after);
        if (compare > 0) return text + " (tăng " + vnd(after.subtract(before)) + ")";
        if (compare < 0) return text + " (giảm " + vnd(before.subtract(after)) + ")";
        return text + " (không đổi)";
    }

    static String percent(BigDecimal rate) {
        DecimalFormatSymbols symbols = new DecimalFormatSymbols(Locale.ROOT);
        symbols.setDecimalSeparator(',');
        return new DecimalFormat("0.##", symbols).format(rate.multiply(BigDecimal.valueOf(100))) + "%";
    }

    private static String vnd(long amount) {
        return vnd(BigDecimal.valueOf(amount));
    }

    private static String vnd(BigDecimal amount) {
        DecimalFormatSymbols symbols = new DecimalFormatSymbols(Locale.ROOT);
        symbols.setGroupingSeparator('.');
        return new DecimalFormat("#,##0", symbols).format(amount.setScale(0, RoundingMode.HALF_UP)) + "đ";
    }

    private static String day(OffsetDateTime at) {
        return at.atZoneSameInstant(VIETNAM).format(DATE);
    }

    private static String moment(OffsetDateTime at) {
        return at.atZoneSameInstant(VIETNAM).format(TIME) + " ngày " + day(at);
    }

    private static boolean notBlank(String value) {
        return value != null && !value.isBlank();
    }
}
