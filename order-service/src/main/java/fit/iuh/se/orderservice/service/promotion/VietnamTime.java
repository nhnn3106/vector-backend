package fit.iuh.se.orderservice.service.promotion;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;

/**
 * Giờ của chương trình khuyến mãi: admin nhập và xem theo giờ Việt Nam
 * (ô datetime-local trên web), còn order-service chạy JVM ở UTC
 * ({@code OrderServiceApplication}) nên mọi LocalDateTime khác (đơn giao lúc nào,
 * voucher phát/hết hạn lúc nào, {@code LocalDateTime.now()}) đều là UTC.
 * Đổi ở biên API để bên trong chỉ có một múi giờ; trước đây lưu thẳng giờ VN
 * nên chương trình bắt đầu/kết thúc trễ 7 tiếng.
 */
final class VietnamTime {

    static final ZoneId ZONE = ZoneId.of("Asia/Ho_Chi_Minh");

    private VietnamTime() {
    }

    /** Giờ VN người dùng nhập → UTC để lưu và so sánh. */
    static LocalDateTime toUtc(LocalDateTime vietnam) {
        return vietnam == null ? null
                : vietnam.atZone(ZONE).withZoneSameInstant(ZoneOffset.UTC).toLocalDateTime();
    }

    /** UTC đã lưu → giờ VN để trả về cho web hiển thị / điền form. */
    static LocalDateTime toVietnam(LocalDateTime utc) {
        return utc == null ? null : utc.atOffset(ZoneOffset.UTC).atZoneSameInstant(ZONE).toLocalDateTime();
    }
}
