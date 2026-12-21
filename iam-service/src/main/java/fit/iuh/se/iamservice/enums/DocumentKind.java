package fit.iuh.se.iamservice.enums;

import java.util.Arrays;
import java.util.Optional;

/** Loại giấy tờ Gemini nhận ra trong ảnh (không phụ thuộc ô mà app đang tải ảnh vào). */
public enum DocumentKind {
    NATIONAL_ID_FRONT("mặt trước CCCD (căn cước công dân)"),
    NATIONAL_ID_BACK("mặt sau CCCD (căn cước công dân)"),
    DRIVER_LICENSE("giấy phép lái xe (GPLX)"),
    VEHICLE_REGISTRATION("giấy chứng nhận kiểm định (đăng kiểm) xe"),
    OTHER("giấy tờ khác hoặc không phải giấy tờ");

    private final String label;

    DocumentKind(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }

    /** Không đọc được hoặc giá trị lạ thì trả rỗng (không đủ cơ sở để chặn). */
    public static Optional<DocumentKind> parse(String raw) {
        if (raw == null || raw.isBlank()) {
            return Optional.empty();
        }
        String text = raw.trim();
        return Arrays.stream(values()).filter(k -> k.name().equalsIgnoreCase(text)).findFirst();
    }
}
