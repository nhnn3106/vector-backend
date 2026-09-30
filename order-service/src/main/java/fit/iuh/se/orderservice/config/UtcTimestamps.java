package fit.iuh.se.orderservice.config;

/**
 * Định dạng thời gian trả ra REST API. Mọi {@code LocalDateTime} của
 * order-service là giờ UTC (JVM chạy UTC, xem {@code OrderServiceApplication})
 * nhưng bản thân kiểu này không mang múi giờ: trước đây API trả
 * {@code "2026-09-29T16:48:33"} và trình duyệt hiểu thành giờ địa phương, nên web
 * doanh nghiệp hiện lệch 7 tiếng (16:48 thay vì 23:48). Gắn hậu tố {@code Z} để
 * mọi client tự đổi đúng sang giờ của người xem.
 */
public final class UtcTimestamps {
    public static final String PATTERN = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'";

    private UtcTimestamps() {
    }
}
