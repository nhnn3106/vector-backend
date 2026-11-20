package fit.iuh.se.paymentservice.client;

import io.github.resilience4j.circuitbreaker.CallNotPermittedException;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.retry.Retry;
import org.springframework.web.client.ResourceAccessException;

import java.util.function.Supplier;

/**
 * Bọc một lời gọi HTTP bằng circuit breaker (và retry nếu là lời gọi đọc).
 *
 * <p>Giữ nguyên hành vi lỗi ở chỗ gọi: breaker đang mở thì
 * {@link CallNotPermittedException} được đổi thành {@link ResourceAccessException}
 * (một {@code RestClientException}), nên các khối {@code catch} hiện có xử lý như
 * "đích tạm chết", không có nhánh lỗi mới.
 *
 * <p>Retry đặt ngoài breaker nên mỗi lần thử đều được breaker đếm; khi breaker mở
 * giữa chừng thì không thử tiếp.
 *
 * <p>File này có bản sao ở order-service và payment-service (chỉ khác dòng package).
 */
public final class Resilient {

    private Resilient() {
    }

    /**
     * @param retry {@code null} = không retry (lời gọi ghi tiền, hoặc không idempotent)
     */
    public static <T> T call(CircuitBreaker breaker, Retry retry, Supplier<T> supplier) {
        Supplier<T> guarded = CircuitBreaker.decorateSupplier(breaker, supplier);
        if (retry != null) {
            guarded = Retry.decorateSupplier(retry, guarded);
        }
        try {
            return guarded.get();
        } catch (CallNotPermittedException open) {
            throw new ResourceAccessException("Circuit breaker '" + breaker.getName() + "' đang mở, bỏ qua lời gọi");
        }
    }

    public static void run(CircuitBreaker breaker, Retry retry, Runnable runnable) {
        call(breaker, retry, () -> {
            runnable.run();
            return null;
        });
    }
}
