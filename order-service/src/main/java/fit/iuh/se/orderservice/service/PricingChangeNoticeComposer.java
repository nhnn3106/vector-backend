package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent;
import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent.Change;
import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent.Sample;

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
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;

/**
 * Soạn nội dung thông báo đổi bảng giá cho một nhóm người nhận (loại × hạng).
 *
 * Mọi mục thay đổi đều được liệt kê; ví dụ giá tính theo quyền lợi hạng của chính
 * người nhận: doanh nghiệp thấy phí ship sau giảm cước theo hạng, tài xế thấy thu
 * nhập ước tính sau phí nền tảng theo hạng (tài xế được trả trên cước gốc).
 * Không phụ thuộc Spring để test thuần.
 */
public final class PricingChangeNoticeComposer {

    public enum Audience { BUSINESS, DRIVER }

    public record Content(String title, String body, String detail) {}

    private static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm");
    /** Chuông/push chỉ hiện vài dòng — tóm tắt tối đa chừng này mục, phần còn lại ở chi tiết. */
    private static final int SUMMARY_CHANGES = 2;

    private PricingChangeNoticeComposer() {}

    /**
     * @param rate với DN: tỉ lệ giảm cước (0.05 = 5%); với tài xế: tỉ lệ phí nền tảng (0.10 = 10%).
     */
    public static Content compose(PricingChangeNoticeEvent event, Audience audience, String tierLabel, BigDecimal rate) {
        String day = formatDay(event.getEffectiveAt());
        String moment = formatMoment(event.getEffectiveAt());
        String stage = Objects.requireNonNullElse(event.getStage(), PricingChangeNoticeEvent.STAGE_SCHEDULED);
        List<Change> changes = event.getChanges() == null ? List.of() : event.getChanges();
        BigDecimal safeRate = rate == null ? BigDecimal.ZERO : rate;

        if (PricingChangeNoticeEvent.STAGE_CANCELED.equals(stage)) {
            return canceled(event, day);
        }

        String title = switch (stage) {
            case PricingChangeNoticeEvent.STAGE_REMINDER -> "Nhắc lại: bảng giá cước mới áp dụng từ " + day;
            case PricingChangeNoticeEvent.STAGE_APPLIED -> "Bảng giá cước mới đã áp dụng từ " + day;
            default -> "Bảng giá cước thay đổi từ " + day;
        };

        String exampleLine = firstExample(event.getSamples(), audience, safeRate);
        String changeSummary = changes.stream().limit(SUMMARY_CHANGES)
                .map(change -> change.getLabel() + " " + formatValue(change.getField(), change.getBefore())
                        + " → " + formatValue(change.getField(), change.getAfter()))
                .collect(Collectors.joining("; "));
        if (changes.size() > SUMMARY_CHANGES) {
            changeSummary += " (+" + (changes.size() - SUMMARY_CHANGES) + " mục khác)";
        }
        if (changes.isEmpty() && "RESET".equals(event.getAction())) {
            changeSummary = "Quay về bảng giá mặc định";
        }
        String body = (changeSummary.isEmpty() ? "" : changeSummary + ". ") + exampleLine + " Bấm để xem chi tiết.";

        StringBuilder detail = new StringBuilder();
        switch (stage) {
            case PricingChangeNoticeEvent.STAGE_REMINDER -> detail.append("Nhắc lại: bảng giá cước mới sẽ áp dụng từ ")
                    .append(moment).append(" (giờ Việt Nam).\n");
            case PricingChangeNoticeEvent.STAGE_APPLIED -> detail.append("Bảng giá cước mới đã áp dụng từ ")
                    .append(moment).append(" (giờ Việt Nam).\n");
            default -> detail.append("Vector thông báo thay đổi bảng giá cước, áp dụng từ ")
                    .append(moment).append(" (giờ Việt Nam).\n");
        }
        if (notBlank(event.getReason())) {
            detail.append("\nLý do: ").append(event.getReason().trim()).append('\n');
        }
        detail.append("\nCác mục thay đổi:\n");
        if (changes.isEmpty()) {
            detail.append("• Quay về bảng giá mặc định.\n");
        }
        for (Change change : changes) {
            detail.append("• ").append(change.getLabel()).append(": ")
                    .append(formatValue(change.getField(), change.getBefore())).append(" → ")
                    .append(formatValue(change.getField(), change.getAfter()))
                    .append(direction(change)).append('\n');
        }
        detail.append('\n').append(examplesHeading(audience, tierLabel, safeRate)).append('\n');
        for (Sample sample : samplesOf(event)) {
            detail.append("• ").append(sample.getLabel()).append(": ").append(exampleRange(sample, audience, safeRate))
                    .append('\n');
        }
        detail.append('\n');
        if (audience == Audience.BUSINESS) {
            detail.append("Đơn tạo trước ").append(moment)
                    .append(" (hoặc dùng báo giá lấy trước thời điểm đó) giữ nguyên giá cũ. ")
                    .append("Giá thực tế còn tuỳ quãng đường, giờ cao điểm, thời tiết và lượng tài xế lúc đặt đơn.\n");
        } else {
            detail.append("Đơn được đặt trước ").append(moment).append(" vẫn tính theo giá cũ. ")
                    .append("Thu nhập thực tế còn tuỳ quãng đường, giờ cao điểm, thời tiết và hạng của bạn lúc giao.\n");
        }
        detail.append("Xem bảng giá đầy đủ trong mục \"Bảng giá cước\".");
        return new Content(title, body, detail.toString());
    }

    private static Content canceled(PricingChangeNoticeEvent event, String day) {
        String title = "Huỷ thay đổi bảng giá dự kiến áp dụng " + day;
        boolean replaced = notBlank(event.getReplacedBy());
        String tail = replaced
                ? " Thay bằng một thay đổi mới, bạn sẽ nhận thông báo riêng."
                : " Bảng giá hiện hành giữ nguyên.";
        String reason = notBlank(event.getCancelReason()) ? " Lý do: " + event.getCancelReason().trim() + "." : "";
        String body = "Thay đổi bảng giá dự kiến áp dụng từ " + day + " đã được huỷ." + reason + tail;
        StringBuilder detail = new StringBuilder(body).append("\n\nCác mục lẽ ra thay đổi:\n");
        List<Change> changes = event.getChanges() == null ? List.of() : event.getChanges();
        for (Change change : changes) {
            detail.append("• ").append(change.getLabel()).append(": ")
                    .append(formatValue(change.getField(), change.getBefore())).append(" → ")
                    .append(formatValue(change.getField(), change.getAfter())).append(" (không áp dụng)\n");
        }
        if (changes.isEmpty()) {
            detail.append("• Quay về bảng giá mặc định (không áp dụng).\n");
        }
        return new Content(title, body, detail.toString().trim());
    }

    // ---- ví dụ giá ----------------------------------------------------------------

    private static List<Sample> samplesOf(PricingChangeNoticeEvent event) {
        return event.getSamples() == null ? List.of() : event.getSamples();
    }

    private static String firstExample(List<Sample> samples, Audience audience, BigDecimal rate) {
        if (samples == null || samples.isEmpty()) {
            return "";
        }
        Sample sample = samples.get(0);
        String km = formatNumber(sample.getDistanceKm() == null ? 0 : sample.getDistanceKm());
        return audience == Audience.BUSINESS
                ? "Tuyến " + km + " km của bạn: " + range(businessPrice(sample.getBefore(), rate),
                        businessPrice(sample.getAfter(), rate)) + "."
                : "Bạn nhận chuyến " + km + " km: " + range(driverIncome(sample.getBefore(), rate),
                        driverIncome(sample.getAfter(), rate)) + ".";
    }

    private static String examplesHeading(Audience audience, String tierLabel, BigDecimal rate) {
        String tier = notBlank(tierLabel) ? "hạng " + tierLabel : "hạng hiện tại";
        if (audience == Audience.BUSINESS) {
            return rate.signum() > 0
                    ? "Ví dụ phí ship cho bạn (" + tier + ", giảm " + percent(rate) + " cước):"
                    : "Ví dụ phí ship cho bạn (" + tier + "):";
        }
        return "Ví dụ thu nhập ước tính của bạn (" + tier + ", phí nền tảng " + percent(rate) + "):";
    }

    private static String exampleRange(Sample sample, Audience audience, BigDecimal rate) {
        if (audience == Audience.BUSINESS) {
            return range(businessPrice(sample.getBefore(), rate), businessPrice(sample.getAfter(), rate));
        }
        return "cước " + range(value(sample.getBefore()), value(sample.getAfter())) + ", bạn nhận ≈ "
                + range(driverIncome(sample.getBefore(), rate), driverIncome(sample.getAfter(), rate));
    }

    static BigDecimal businessPrice(Long base, BigDecimal discountRate) {
        BigDecimal amount = value(base);
        return amount.subtract(TierPolicy.discountAmount(amount, discountRate));
    }

    static BigDecimal driverIncome(Long base, BigDecimal platformFeeRate) {
        BigDecimal amount = value(base);
        BigDecimal fee = amount.multiply(platformFeeRate).setScale(0, RoundingMode.HALF_UP);
        return amount.subtract(fee);
    }

    private static BigDecimal value(Long amount) {
        return amount == null ? BigDecimal.ZERO : BigDecimal.valueOf(amount);
    }

    private static String range(BigDecimal before, BigDecimal after) {
        String text = vnd(before) + " → " + vnd(after);
        int compare = after.compareTo(before);
        if (compare > 0) {
            return text + " (tăng " + vnd(after.subtract(before)) + ")";
        }
        if (compare < 0) {
            return text + " (giảm " + vnd(before.subtract(after)) + ")";
        }
        return text + " (không đổi)";
    }

    // ---- định dạng giá trị bảng giá ---------------------------------------------

    static String formatValue(String field, Object value) {
        if (value == null) {
            return "—";
        }
        return switch (field == null ? "" : field) {
            case "baseFare", "ratePerKm" -> vnd(toDecimal(value));
            case "expressMultiplier", "peakHourMultiplier", "maxSurgeMultiplier" -> "×" + formatNumber(toDecimal(value).doubleValue());
            case "peakWindows" -> peakWindows(value);
            case "demandTiers" -> tiers(value, "minDemandRatio", "cầu/cung ≥ ", "");
            case "rainTiers" -> tiers(value, "minMmPerHour", "mưa ≥ ", " mm/h");
            default -> String.valueOf(value);
        };
    }

    private static String direction(Change change) {
        if (change.getBefore() instanceof Number before && change.getAfter() instanceof Number after) {
            int compare = toDecimal(after).compareTo(toDecimal(before));
            return compare > 0 ? " (tăng)" : compare < 0 ? " (giảm)" : "";
        }
        return "";
    }

    private static String peakWindows(Object value) {
        List<Map<String, Object>> windows = PricingChangeNoticeEvent.asList(value);
        if (windows.isEmpty()) {
            return "không có giờ cao điểm";
        }
        List<String> parts = new ArrayList<>();
        for (Map<String, Object> window : windows) {
            parts.add(window.get("startHour") + "–" + window.get("endHour") + "h");
        }
        return String.join(", ", parts);
    }

    private static String tiers(Object value, String thresholdKey, String prefix, String unit) {
        List<Map<String, Object>> tiers = PricingChangeNoticeEvent.asList(value);
        if (tiers.isEmpty()) {
            return "không áp dụng";
        }
        List<String> parts = new ArrayList<>();
        for (Map<String, Object> tier : tiers) {
            parts.add(prefix + formatNumber(toDecimal(tier.get(thresholdKey)).doubleValue()) + unit
                    + ": +" + percent(toDecimal(tier.get("surcharge"))));
        }
        return String.join("; ", parts);
    }

    // ---- tiện ích ---------------------------------------------------------------

    private static BigDecimal toDecimal(Object value) {
        if (value instanceof BigDecimal decimal) {
            return decimal;
        }
        if (value instanceof Number number) {
            return new BigDecimal(number.toString());
        }
        try {
            return new BigDecimal(String.valueOf(value));
        } catch (NumberFormatException error) {
            return BigDecimal.ZERO;
        }
    }

    static String vnd(BigDecimal amount) {
        DecimalFormatSymbols symbols = new DecimalFormatSymbols(Locale.ROOT);
        symbols.setGroupingSeparator('.');
        return new DecimalFormat("#,##0", symbols).format(amount.setScale(0, RoundingMode.HALF_UP)) + "đ";
    }

    private static String percent(BigDecimal fraction) {
        return formatNumber(fraction.multiply(BigDecimal.valueOf(100)).doubleValue()) + "%";
    }

    private static String formatNumber(double value) {
        DecimalFormatSymbols symbols = new DecimalFormatSymbols(Locale.ROOT);
        symbols.setDecimalSeparator(',');
        symbols.setGroupingSeparator('.');
        return new DecimalFormat("#,##0.##", symbols).format(value);
    }

    private static String formatDay(String instant) {
        OffsetDateTime at = parse(instant);
        return at == null ? "(chưa rõ ngày)" : at.atZoneSameInstant(VIETNAM).format(DATE);
    }

    private static String formatMoment(String instant) {
        OffsetDateTime at = parse(instant);
        return at == null ? "(chưa rõ ngày)"
                : at.atZoneSameInstant(VIETNAM).format(TIME) + " ngày " + at.atZoneSameInstant(VIETNAM).format(DATE);
    }

    private static OffsetDateTime parse(String instant) {
        if (!notBlank(instant)) {
            return null;
        }
        try {
            return OffsetDateTime.parse(instant.replace("Z", "+00:00"));
        } catch (RuntimeException error) {
            return null;
        }
    }

    private static boolean notBlank(String value) {
        return value != null && !value.isBlank();
    }
}
