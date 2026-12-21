package fit.iuh.se.iamservice.service;

import java.text.Normalizer;
import java.util.Locale;
import java.util.Optional;

/**
 * CCCD và GPLX nộp cùng hồ sơ phải của một người: cùng họ tên và cùng ngày sinh.
 * Họ tên so không phân biệt hoa/thường và khoảng trắng thừa, nhưng PHÂN BIỆT dấu
 * (vd. "Hà" và "Hạ" là hai người khác nhau). Ngày sinh so theo ngày thật, không so chuỗi
 * ("5/1/1990" và "05/01/1990" là một).
 */
public final class IdentityMatch {

    private IdentityMatch() {
    }

    public static String normalizeName(String name) {
        if (name == null) {
            return "";
        }
        return Normalizer.normalize(name, Normalizer.Form.NFC)
                .trim().replaceAll("\\s+", " ").toUpperCase(Locale.ROOT);
    }

    public static boolean sameName(String a, String b) {
        String x = normalizeName(a);
        return !x.isEmpty() && x.equals(normalizeName(b));
    }

    public static boolean sameBirthDate(String a, String b) {
        Optional<java.time.LocalDate> x = DocumentExpiry.dateOf(a);
        Optional<java.time.LocalDate> y = DocumentExpiry.dateOf(b);
        return x.isPresent() && y.isPresent() && x.get().equals(y.get());
    }

    /**
     * Thông báo lỗi nếu hai giấy tờ không cùng một người; null nếu khớp.
     * Bốn giá trị là những gì AI đọc được trên từng giấy (tài xế có thể đã sửa tay).
     */
    public static String mismatchMessage(String nationalIdName, String nationalIdBirthDate,
                                         String licenseName, String licenseBirthDate) {
        if (!sameName(nationalIdName, licenseName)) {
            return "Họ tên trên CCCD (" + nationalIdName.trim() + ") không khớp họ tên trên GPLX ("
                    + licenseName.trim() + "). CCCD và GPLX phải là của cùng một người.";
        }
        if (!sameBirthDate(nationalIdBirthDate, licenseBirthDate)) {
            return "Ngày sinh trên CCCD (" + nationalIdBirthDate.trim() + ") không khớp ngày sinh trên GPLX ("
                    + licenseBirthDate.trim() + "). CCCD và GPLX phải là của cùng một người.";
        }
        return null;
    }
}
