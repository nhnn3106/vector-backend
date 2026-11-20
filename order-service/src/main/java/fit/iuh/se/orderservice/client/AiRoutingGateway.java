package fit.iuh.se.orderservice.client;

import fit.iuh.se.orderservice.config.HttpClients;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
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
 * Cổng gọi ai-routing-service. Báo giá là POST nhưng chỉ tính toán, không ghi
 * trạng thái, nên retry được như lời gọi đọc.
 */
@Component
public class AiRoutingGateway {

    private static final DateTimeFormatter ISO_MINUTES = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm");
    private static final String KEY_HEADER = "X-Internal-Api-Key";

    private final RestClient quoteClient;
    private final RestClient rainClient;
    private final String internalApiKey;
    private final CircuitBreaker breaker;
    private final Retry retry;

    public AiRoutingGateway(
            @Value("${ai-routing-service.url:http://localhost:8087}") String aiRoutingServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${ai-routing-service.quote-timeout-ms:5000}") long quoteTimeoutMs,
            @Value("${tier.driver.rain-timeout-ms:3000}") int rainTimeoutMs,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries) {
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
        this.retry = retries.retry(ResilienceConfig.AI_ROUTING);
    }

    public boolean configured() {
        return StringUtils.hasText(internalApiKey);
    }

    /** POST báo giá (không gắn khoá nội bộ, như trước đây). */
    public <T> T quote(Object payload, Class<T> type) {
        return Resilient.call(breaker, retry, () -> quoteClient.post()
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
