package fit.iuh.se.orderservice.entities;

import java.security.SecureRandom;
import java.util.Base64;
import java.util.regex.Pattern;

/**
 * Token của link theo dõi công khai ({@code /track/{token}}).
 *
 * <p>Chọn token ngẫu nhiên lưu theo đơn thay vì HMAC(orderId): không cần thêm
 * một secret phải cấu hình đồng bộ ở mọi môi trường, thu hồi/đổi được cho
 * từng đơn (đặt lại cột), và tra cứu bằng một unique index. 128 bit từ
 * {@link SecureRandom} nên dò vét cạn là bất khả thi — khác hẳn mã đơn
 * {@code ORD-xxxxxx-XXXX} vốn chỉ có vài chục bit và lộ theo thời gian tạo.
 */
public final class TrackingTokens {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder ENCODER = Base64.getUrlEncoder().withoutPadding();

    /**
     * Định dạng hợp lệ: base64url, 16–64 ký tự (token sinh ra dài 22). Request
     * sai định dạng bị trả 404 ngay, không chạm DB.
     */
    private static final Pattern FORMAT = Pattern.compile("^[A-Za-z0-9_-]{16,64}$");

    private TrackingTokens() {
    }

    public static String newToken() {
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        return ENCODER.encodeToString(bytes);
    }

    public static boolean isWellFormed(String token) {
        return token != null && FORMAT.matcher(token).matches();
    }
}
