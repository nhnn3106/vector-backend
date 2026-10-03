package fit.iuh.se.iamservice.util;

import java.text.Normalizer;
import java.util.Locale;

/**
 * Loại thùng xe suy từ dòng "Loại phương tiện" trên giấy đăng kiểm
 * (vd "Ô tô tải (đông lạnh)"). Dùng chung cho AI đọc đăng kiểm và lúc tài xế
 * nộp hồ sơ, để hai nơi không hiểu cùng một dòng chữ theo hai cách.
 */
public final class VehicleBodyTypes {
    public static final String THUONG = "THUONG";
    public static final String BAO_ON = "BAO_ON";
    public static final String DONG_LANH = "DONG_LANH";
    public static final String XE_MAY = "XE_MAY";
    public static final String KHAC = "KHAC";

    private VehicleBodyTypes() {
    }

    /**
     * Loại thùng khi chính dòng chữ nói rõ ("đông lạnh", "bảo ôn", mô tô/xe máy);
     * null khi chữ không có từ khoá nào (để bên gọi tự quyết).
     */
    public static String fromText(String vehicleType) {
        if (vehicleType == null || vehicleType.isBlank()) {
            return null;
        }
        // Model/bàn phím có thể trả chữ có dấu ở dạng tổ hợp (NFD).
        String text = Normalizer.normalize(vehicleType, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
        if (text.contains("đông lạnh")) {
            return DONG_LANH;
        }
        if (text.contains("bảo ôn")) {
            return BAO_ON;
        }
        if (text.contains("mô tô") || text.contains("xe máy") || text.contains("gắn máy")
                || text.contains("motorbike") || text.contains("scooter")) {
            return XE_MAY;
        }
        return null;
    }

    public static boolean isMotorbike(String vehicleType) {
        return XE_MAY.equals(fromText(vehicleType));
    }

    /** NONE / CHILLED / FROZEN; null cho XE_MAY / KHAC (không phải xe chở hàng được nhận). */
    public static String refrigerationOf(String bodyType) {
        if (bodyType == null) {
            return null;
        }
        return switch (bodyType) {
            case DONG_LANH -> "FROZEN";
            case BAO_ON -> "CHILLED";
            case THUONG -> "NONE";
            default -> null;
        };
    }
}
