package fit.iuh.se.storageservice.stamp;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Nội dung khối chữ đóng lên ảnh. App tài xế dựng bản xem trước theo đúng thứ tự
 * và câu chữ này (src/utils/evidenceStamp.ts) — sửa ở đây thì sửa cả bên đó.
 */
public final class EvidenceStampLines {

    public static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm:ss dd/MM/yyyy", Locale.ROOT);
    private static final int MAX_CODES_SHOWN = 3;

    private EvidenceStampLines() {
    }

    public record Info(
            String stopType,
            boolean failedDelivery,
            Instant capturedAt,
            Double latitude,
            Double longitude,
            String address,
            List<String> packageCodes,
            String orderCode,
            String driverName,
            String plateNumber) {
    }

    public static List<String> build(Info info) {
        List<String> lines = new ArrayList<>();
        lines.add(title(info.stopType(), info.failedDelivery()) + " lúc " + TIME.format(info.capturedAt().atZone(VIETNAM)));
        lines.add("Toạ độ: " + (info.latitude() != null && info.longitude() != null
                ? String.format(Locale.ROOT, "%.6f, %.6f", info.latitude(), info.longitude())
                : "không xác định"));
        lines.add("Địa chỉ: " + orDash(info.address()));
        lines.add(codesLine(info.packageCodes(), info.orderCode()));
        lines.add("Tài xế: " + orDash(info.driverName()));
        lines.add("Biển số: " + orDash(info.plateNumber()));
        return lines;
    }

    static String title(String stopType, boolean failedDelivery) {
        if (failedDelivery) {
            return "Giao không thành công";
        }
        return switch (stopType == null ? "" : stopType) {
            case "PICKUP" -> "Lấy hàng";
            case "RETURN" -> "Hoàn hàng";
            default -> "Giao hàng";
        };
    }

    static String codesLine(List<String> codes, String orderCode) {
        List<String> present = codes == null ? List.of()
                : codes.stream().filter(c -> c != null && !c.isBlank()).toList();
        if (present.isEmpty()) {
            return "Mã đơn: " + orDash(orderCode);
        }
        String shown = String.join(", ", present.subList(0, Math.min(MAX_CODES_SHOWN, present.size())));
        if (present.size() > MAX_CODES_SHOWN) {
            shown += " (+" + (present.size() - MAX_CODES_SHOWN) + " kiện)";
        }
        return "Mã đơn-kiện: " + shown;
    }

    private static String orDash(String value) {
        return value == null || value.isBlank() ? "—" : value.trim();
    }
}
