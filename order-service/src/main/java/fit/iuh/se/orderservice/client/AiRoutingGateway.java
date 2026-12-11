package fit.iuh.se.orderservice.client;

import fit.iuh.se.orderservice.config.HttpClients;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.retry.Retry;
import io.github.resilience4j.retry.RetryRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

/**
 * Cổng gọi ai-routing-service.
 *
 * <p>Báo giá dùng breaker riêng ({@link ResilienceConfig#AI_ROUTING_PRICING}, chỉ tính
 * lỗi kết nối/timeout) và KHÔNG retry: báo giá tốn CPU (tìm đường), thử lại lúc
 * pricing quá tải chỉ làm tải nặng thêm (kiểm thử tải 24/11/2026). Lấy cường độ mưa
 * vẫn dùng breaker + retry chung.
 */
@Component
public class AiRoutingGateway {

    private static final DateTimeFormatter ISO_MINUTES = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm");
    private static final String KEY_HEADER = "X-Internal-Api-Key";

    private final RestClient quoteClient;
    private final RestClient rainClient;
    private final String internalApiKey;
    private final CircuitBreaker breaker;
    private final CircuitBreaker quoteBreaker;
    private final Retry retry;

    public AiRoutingGateway(
            @Value("${ai-routing-service.url:http://localhost:8087}") String aiRoutingServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${ai-routing-service.quote-timeout-ms:5000}") long quoteTimeoutMs,
            @Value("${tier.driver.rain-timeout-ms:3000}") int rainTimeoutMs,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries,
            CircuitBreakerConfig pricingBreakerConfig) {
        this.quoteClient = RestClient.builder()
                .requestFactory(HttpClients.requestFactory(Duration.ofSeconds(2), Duration.ofMillis(quoteTimeoutMs)))
                .baseUrl(aiRoutingServiceUrl)
                .build();
        this.rainClient = RestClient.builder()
                .requestFactory(HttpClients.requestFactory(Duration.ofMillis(rainTimeoutMs), Duration.ofMillis(rainTimeoutMs)))
                .baseUrl(aiRoutingServiceUrl)
                .build();
        this.internalApiKey = internalApiKey;
        this.breaker = breakers.circuitBreaker(ResilienceConfig.AI_ROUTING);
        this.quoteBreaker = breakers.circuitBreaker(ResilienceConfig.AI_ROUTING_PRICING, pricingBreakerConfig);
        this.retry = retries.retry(ResilienceConfig.AI_ROUTING);
    }

    public boolean configured() {
        return StringUtils.hasText(internalApiKey);
    }

    /** POST báo giá (không gắn khoá nội bộ, như trước đây). Không retry. */
    public <T> T quote(Object payload, Class<T> type) {
        return Resilient.call(quoteBreaker, null, () -> quoteClient.post()
                .uri("/api/v1/pricing/quote")
                .contentType(MediaType.APPLICATION_JSON)
                .body(payload)
                .retrieve()
                .body(type));
    }

    /** GET cường độ mưa lớn nhất trong khoảng [startUtc, endUtc]. */
    public <T> T rainWindow(double lat, double lng, LocalDateTime startUtc, LocalDateTime endUtc, Class<T> type) {
        return Resilient.call(breaker, retry, () -> rainClient.get()
                .uri(uri -> uri.path("/api/v1/weather/rain-window")
                        .queryParam("lat", lat)
                        .queryParam("lng", lng)
                        .queryParam("start", startUtc.format(ISO_MINUTES))
                        .queryParam("end", endUtc.format(ISO_MINUTES))
                        .build())
                .header(KEY_HEADER, internalApiKey)
                .retrieve()
                .body(type));
    }
}
