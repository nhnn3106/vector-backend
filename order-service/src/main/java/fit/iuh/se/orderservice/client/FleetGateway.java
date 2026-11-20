package fit.iuh.se.orderservice.client;

import fit.iuh.se.orderservice.config.HttpClients;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.retry.Retry;
import io.github.resilience4j.retry.RetryRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Cổng gọi fleet-service. Toàn lời gọi đọc (GET), retry được; riêng 2 lời gọi
 * tracking* không retry để giữ độ trễ trang theo dõi công khai.
 *
 * <p>Lỗi 4xx (404...) được ném nguyên cho chỗ gọi ánh xạ sang lỗi nghiệp vụ;
 * breaker đang mở thì ném {@code ResourceAccessException} (xem {@link Resilient}).
 * {@link RestTemplate} đã tự gắn khoá nội bộ (xem RestTemplateConfig); riêng
 * {@link RestClient} của trang theo dõi (timeout ngắn) tự gắn ở đây.
 */
@Component
public class FleetGateway {

    private static final String KEY_HEADER = "X-Internal-Api-Key";

    private final RestTemplate restTemplate;
    private final RestClient trackingClient;
    private final String fleetServiceUrl;
    private final String internalApiKey;
    private final CircuitBreaker breaker;
    private final Retry retry;

    public FleetGateway(
            RestTemplate restTemplate,
            @Value("${fleet-service.url:http://localhost:8082}") String fleetServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${tracking.fleet-timeout-ms:1500}") int trackingTimeoutMs,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries) {
        this.restTemplate = restTemplate;
        this.fleetServiceUrl = fleetServiceUrl;
        this.internalApiKey = internalApiKey;
        this.trackingClient = RestClient.builder()
                .requestFactory(HttpClients.requestFactory(
                        Duration.ofMillis(trackingTimeoutMs), Duration.ofMillis(trackingTimeoutMs)))
                .baseUrl(fleetServiceUrl)
                .build();
        this.breaker = breakers.circuitBreaker(ResilienceConfig.FLEET);
        this.retry = retries.retry(ResilienceConfig.FLEET);
    }

    /** Hồ sơ tài xế theo id người dùng IAM (JWT sub). */
    public Map<?, ?> driverByUserId(UUID iamUserId) {
        return Resilient.call(breaker, retry, () -> restTemplate.getForObject(
                fleetServiceUrl + "/api/v1/drivers/user/" + iamUserId, Map.class));
    }

    /** Hồ sơ tài xế theo id fleet (cần userId để đổi sang id IAM). */
    public ResponseEntity<Map> driverById(UUID fleetDriverId) {
        HttpHeaders headers = new HttpHeaders();
        headers.set(KEY_HEADER, internalApiKey);
        return Resilient.call(breaker, retry, () -> restTemplate.exchange(
                fleetServiceUrl + "/api/v1/drivers/" + fleetDriverId,
                HttpMethod.GET,
                new HttpEntity<>(headers),
                Map.class));
    }

    /** Người nhận thông báo đổi bảng giá (tài xế + hạng). */
    public List<Map<String, Object>> notificationRecipients() {
        return Resilient.call(breaker, retry, () -> restTemplate.exchange(
                fleetServiceUrl + "/api/v1/drivers/notification-recipients",
                HttpMethod.GET, null,
                new ParameterizedTypeReference<List<Map<String, Object>>>() {}).getBody());
    }

    /**
     * Hồ sơ tài xế cho trang theo dõi công khai (timeout ngắn riêng). Không retry để
     * giữ độ trễ như trước: trang này đã có cache trúng/trượt ở TrackingDriverDirectory.
     */
    public <T> T trackingDriver(UUID fleetDriverId, Class<T> type) {
        return Resilient.call(breaker, null, () -> trackingClient.get()
                .uri("/api/v1/drivers/{id}", fleetDriverId)
                .headers(this::applyKey)
                .retrieve()
                .body(type));
    }

    /** Xe của tài xế cho trang theo dõi công khai (timeout ngắn riêng, không retry như trên). */
    public <T> T trackingVehicle(UUID vehicleId, Class<T> type) {
        return Resilient.call(breaker, null, () -> trackingClient.get()
                .uri("/api/v1/vehicles/{id}", vehicleId)
                .headers(this::applyKey)
                .retrieve()
                .body(type));
    }

    private void applyKey(HttpHeaders headers) {
        if (StringUtils.hasText(internalApiKey)) {
            headers.set(KEY_HEADER, internalApiKey);
        }
    }
}
