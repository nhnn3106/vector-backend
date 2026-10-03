package fit.iuh.se.orderservice.enums;

/**
 * Mức nhiệt hàng cần khi vận chuyển. Khớp loại thùng trên giấy đăng kiểm:
 * CHILLED ↔ xe bảo ôn, FROZEN ↔ xe đông lạnh. Xem PLAN_XeChuyenDung_HangDacThu.md.
 */
public enum TemperatureRequirement {
    /** Hàng thường. */
    AMBIENT,
    /** Hàng mát (0–8°C). */
    CHILLED,
    /** Hàng đông (≤ −18°C). */
    FROZEN
}
