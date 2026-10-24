package fit.iuh.se.iamservice.service;

import java.text.Normalizer;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.format.ResolverStyle;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Locale;
import java.util.Optional;

/**
 * Hạn GPLX / giấy đăng kiểm được lưu dạng chuỗi dd/MM/yyyy đúng như in trên
 * giấy (AI đọc ra, tài xế có thể sửa tay). Gom việc đọc chuỗi đó thành ngày và
 * so với "hôm nay" theo giờ Việt Nam vào một chỗ, để bước quét, bước nộp hồ sơ
 * và job theo dõi hết hạn dùng cùng một cách hiểu.
 */
public final class DocumentExpiry {

    public static final ZoneId VIETNAM_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");
    public static final DateTimeFormatter DISPLAY_FORMAT = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    private static final List<DateTimeFormatter> ACCEPTED_FORMATS = List.of(
            DateTimeFormatter.ofPattern("d/M/uuuu").withResolverStyle(ResolverStyle.STRICT),
            DateTimeFormatter.ofPattern("d-M-uuuu").withResolverStyle(ResolverStyle.STRICT),
            DateTimeFormatter.ofPattern("d.M.uuuu").withResolverStyle(ResolverStyle.STRICT),
            DateTimeFormatter.ofPattern("uuuu-M-d").withResolverStyle(ResolverStyle.STRICT));

    private DocumentExpiry() {
    }

    /** Kết quả đọc một chuỗi hạn sử dụng. */
    public sealed interface Parsed permits Dated, NoExpiry, Invalid {
    }

    public record Dated(LocalDate date) implements Parsed {
    }

    /** GPLX ghi "Không thời hạn". */
    public record NoExpiry() implements Parsed {
    }

    public record Invalid() implements Parsed {
    }

    public static Parsed parse(String raw) {
        if (raw == null || raw.isBlank()) {
            return new Invalid();
        }
        String text = raw.trim();
        String normalized = Normalizer.normalize(text, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
        if (normalized.contains("không thời hạn") || normalized.contains("khong thoi han")) {
            return new NoExpiry();
        }
        for (DateTimeFormatter format : ACCEPTED_FORMATS) {
            try {
                return new Dated(LocalDate.parse(text, format));
            } catch (DateTimeParseException ignored) {
                // thử định dạng kế tiếp
            }
        }
        return new Invalid();
    }

    /** Ngày hết hạn nếu chuỗi đọc được thành ngày cụ thể. */
    public static Optional<LocalDate> dateOf(String raw) {
        return parse(raw) instanceof Dated dated ? Optional.of(dated.date()) : Optional.empty();
    }

    public static LocalDate today() {
        return LocalDate.now(VIETNAM_ZONE);
    }

    /**
     * Giấy tờ còn giá trị hết ngày ghi trên giấy, nên chỉ coi là hết hạn từ
     * ngày hôm sau trở đi.
     */
    public static boolean isExpired(LocalDate expiryDate, LocalDate today) {
        return expiryDate.isBefore(today);
    }

    public static long daysLeft(LocalDate expiryDate, LocalDate today) {
        return ChronoUnit.DAYS.between(today, expiryDate);
    }

    public static String format(LocalDate date) {
        return date.format(DISPLAY_FORMAT);
    }
}
