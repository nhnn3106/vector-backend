package fit.iuh.se.orderservice.client;

import fit.iuh.se.orderservice.config.HttpClients;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.retry.Retry;
import io.github.resilience4j.retry.RetryRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.util.UUID;

/**
 * Cổng gọi dispatcher-service (nội bộ). Chỉ có lời gọi đọc nên đều retry được.
 * Mỗi lời gọi giữ timeout riêng như trước khi có gateway.
 */
@Component
public class DispatcherGateway {

    private static final String KEY_HEADER = "X-Internal-Api-Key";

    private final RestClient demandClient;
    private final RestClient pickupClient;
    private final String internalApiKey;
    private final CircuitBreaker breaker;
    private final Retry retry;

    public DispatcherGateway(
            @Value("${dispatcher-service.url:http://localhost:8086}") String dispatcherServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${pricing.demand-timeout-ms:1500}") int demandTimeoutMs,
            @Value("${cancellation.pickup-status-timeout-ms:3000}") int pickupStatusTimeoutMs,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries) {
        this.demandClient = client(dispatcherServiceUrl, demandTimeoutMs);
        this.pickupClient = client(dispatcherServiceUrl, pickupStatusTimeoutMs);
        this.internalApiKey = internalApiKey;
        this.breaker = breakers.circuitBreaker(ResilienceConfig.DISPATCHER);
        this.retry = retries.retry(ResilienceConfig.DISPATCHER);
    }

    private static RestClient client(String baseUrl, int timeoutMs) {
        return RestClient.builder()
                .requestFactory(HttpClients.requestFactory(Duration.ofMillis(timeoutMs), Duration.ofMillis(timeoutMs)))
                .baseUrl(baseUrl)
                .build();
    }

    /** Chưa cấu hình khoá nội bộ thì không gọi (dispatcher sẽ từ chối). */
    public boolean configured() {
        return StringUtils.hasText(internalApiKey);
    }

    /** GET tỉ lệ cầu/cung quanh điểm lấy. */
    public <T> T demandPressure(double pickupLat, double pickupLng, Class<T> type) {
        return Resilient.call(breaker, retry, () -> demandClient.get()
                .uri(uri -> uri.path("/api/v1/dispatch/internal/demand-pressure")
                        .queryParam("lat", pickupLat)
                        .queryParam("lng", pickupLng)
                        .build())
                .header(KEY_HEADER, internalApiKey)
                .retrieve()
                .body(type));
    }

    /** GET các kiện của đơn đã thật sự được lấy (điểm PICKUP COMPLETED). */
    public <T> T completedPickups(UUID orderId, Class<T> type) {
        return Resilient.call(breaker, retry, () -> pickupClient.get()
                .uri("/api/v1/dispatch/internal/orders/{orderId}/completed-pickups", orderId)
                .header(KEY_HEADER, internalApiKey)
                .retrieve()
                .body(type));
    }
}
