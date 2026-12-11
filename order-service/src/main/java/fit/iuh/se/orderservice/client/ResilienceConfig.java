package fit.iuh.se.orderservice.client;

import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.retry.RetryConfig;
import io.github.resilience4j.retry.RetryRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpStatusCode;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

import java.time.Duration;

/**
 * Dựng circuit breaker + retry (resilience4j lõi, cấu hình bằng code, không
 * starter/AOP) cho các lời gọi HTTP nội bộ. Mỗi đích một breaker, đặt tên theo
 * hằng số bên dưới; ngưỡng đọc từ {@code app.resilience.*}.
 *
 * <ul>
 *   <li>Breaker chỉ tính lỗi IO/timeout ({@link ResourceAccessException}) và 5xx;
 *       4xx là lỗi nghiệp vụ nên bị bỏ qua.</li>
 *   <li>Retry chỉ cho lời gọi đọc: thêm vài lần, chờ ngắn, chỉ với IO và 502/503/504.</li>
 * </ul>
 *
 * File này có bản sao ở order-service và payment-service (chỉ khác dòng package);
 * sửa một nơi thì sửa nơi kia.
 */
@Configuration
public class ResilienceConfig {

    public static final String PAYMENT = "payment";
    public static final String FLEET = "fleet";
    public static final String IAM = "iam";
    public static final String DISPATCHER = "dispatcher";
    public static final String AI_ROUTING = "ai-routing";
    /** Báo giá: breaker riêng, xem {@link #pricingBreakerConfig}. */
    public static final String AI_ROUTING_PRICING = "ai-routing-pricing";
    public static final String ORDER = "order";

    @Bean
    public CircuitBreakerRegistry circuitBreakerRegistry(
            @Value("${app.resilience.window-size:20}") int windowSize,
            @Value("${app.resilience.minimum-calls:10}") int minimumCalls,
            @Value("${app.resilience.failure-rate-threshold:50}") float failureRateThreshold,
            @Value("${app.resilience.open-duration-ms:30000}") long openDurationMs,
            @Value("${app.resilience.half-open-calls:5}") int halfOpenCalls) {
        return newCircuitBreakerRegistry(windowSize, minimumCalls, failureRateThreshold,
                Duration.ofMillis(openDurationMs), halfOpenCalls);
    }

    @Bean
    public RetryRegistry retryRegistry(
            @Value("${app.resilience.retry-extra-attempts:2}") int extraAttempts,
            @Value("${app.resilience.retry-wait-ms:200}") long waitMs) {
        return newRetryRegistry(extraAttempts, Duration.ofMillis(waitMs));
    }

    /**
     * Breaker riêng cho báo giá (kiểm thử tải 24/11/2026). Breaker chung tính cả 5xx, nên
     * khi ai-routing-pricing bận và trả 503 thì breaker mở 30 s, lượt nửa mở lại gặp lúc
     * quá tải và mở tiếp: 1.609 lượt tạo đơn bị từ chối dù pricing vẫn đang trả lời.
     * Ở đây chỉ tính lỗi kết nối/timeout (đích chết hoặc treo thật); 5xx là đích còn sống,
     * trả lời nhanh, để nó tự từ chối. Mở ngắn hơn để hồi phục sớm.
     */
    @Bean
    public CircuitBreakerConfig pricingBreakerConfig(
            @Value("${app.resilience.pricing.window-size:50}") int windowSize,
            @Value("${app.resilience.pricing.minimum-calls:20}") int minimumCalls,
            @Value("${app.resilience.pricing.failure-rate-threshold:50}") float failureRateThreshold,
            @Value("${app.resilience.pricing.open-duration-ms:10000}") long openDurationMs,
            @Value("${app.resilience.pricing.half-open-calls:10}") int halfOpenCalls) {
        return newPricingBreakerConfig(windowSize, minimumCalls, failureRateThreshold,
                Duration.ofMillis(openDurationMs), halfOpenCalls);
    }

    public static CircuitBreakerConfig newPricingBreakerConfig(
            int windowSize, int minimumCalls, float failureRateThreshold, Duration openDuration, int halfOpenCalls) {
        return CircuitBreakerConfig.custom()
                .slidingWindowType(CircuitBreakerConfig.SlidingWindowType.COUNT_BASED)
                .slidingWindowSize(windowSize)
                .minimumNumberOfCalls(minimumCalls)
                .failureRateThreshold(failureRateThreshold)
                .waitDurationInOpenState(openDuration)
                .permittedNumberOfCallsInHalfOpenState(halfOpenCalls)
                .recordExceptions(ResourceAccessException.class)
                .ignoreExceptions(HttpClientErrorException.class, HttpServerErrorException.class)
                .build();
    }

    /** Mặc định của breaker báo giá (cửa sổ 50, tối thiểu 20, 50%, mở 10s, nửa mở 10) — dùng cho test. */
    public static CircuitBreakerConfig defaultPricingBreakerConfig() {
        return newPricingBreakerConfig(50, 20, 50f, Duration.ofSeconds(10), 10);
    }

    public static CircuitBreakerRegistry newCircuitBreakerRegistry(
            int windowSize, int minimumCalls, float failureRateThreshold, Duration openDuration, int halfOpenCalls) {
        return CircuitBreakerRegistry.of(CircuitBreakerConfig.custom()
                .slidingWindowType(CircuitBreakerConfig.SlidingWindowType.COUNT_BASED)
                .slidingWindowSize(windowSize)
                .minimumNumberOfCalls(minimumCalls)
                .failureRateThreshold(failureRateThreshold)
                .waitDurationInOpenState(openDuration)
                .permittedNumberOfCallsInHalfOpenState(halfOpenCalls)
                .recordExceptions(ResourceAccessException.class, HttpServerErrorException.class)
                .ignoreExceptions(HttpClientErrorException.class)
                .build());
    }

    public static RetryRegistry newRetryRegistry(int extraAttempts, Duration wait) {
        return RetryRegistry.of(RetryConfig.custom()
                .maxAttempts(extraAttempts + 1)
                .waitDuration(wait)
                .retryOnException(ResilienceConfig::retryable)
                .build());
    }

    /** Mặc định theo plan (cửa sổ 20, tối thiểu 10, 50%, mở 30s, nửa mở 5) — dùng cho test. */
    public static CircuitBreakerRegistry defaultCircuitBreakerRegistry() {
        return newCircuitBreakerRegistry(20, 10, 50f, Duration.ofSeconds(30), 5);
    }

    /** Mặc định theo plan (thêm 2 lần, chờ 200ms) — dùng cho test. */
    public static RetryRegistry defaultRetryRegistry() {
        return newRetryRegistry(2, Duration.ofMillis(200));
    }

    /**
     * Chỉ retry lỗi xảy ra nhanh (từ chối kết nối, reset, 502/503/504). Hết thời gian
     * chờ (connect/read timeout) thì không retry: thử lại sẽ nhân độ trễ lên nhiều lần
     * timeout (báo giá 5s → 15s) trước khi breaker kịp mở.
     */
    static boolean retryable(Throwable error) {
        if (error instanceof ResourceAccessException) {
            return !causedByTimeout(error);
        }
        if (error instanceof HttpServerErrorException serverError) {
            HttpStatusCode status = serverError.getStatusCode();
            return status.value() == 502 || status.value() == 503 || status.value() == 504;
        }
        return false;
    }

    static boolean causedByTimeout(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof java.net.http.HttpTimeoutException
                    || cause instanceof java.net.SocketTimeoutException) {
                return true;
            }
            if (cause.getCause() == cause) {
                break;
            }
        }
        return false;
    }
}
