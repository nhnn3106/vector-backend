package iuh.fit.se.fleetservice.client;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Hỏi location-service vị trí cuối còn biết của tài xế, dùng khi tài xế báo
 * tai nạn / hỏng xe mà app không gửi kèm toạ độ. Không có toạ độ thì tài xế
 * thay không biết tới đâu lấy hàng, nên thà dùng một điểm cũ vài phút còn hơn.
 * Lỗi / không có / quá cũ đều trả Optional.empty() — báo sự cố không được
 * phụ thuộc vào location-service.
 */
@Slf4j
@Component
public class LastKnownLocationClient {

    public record LastKnownLocation(double lat, double lng, Instant recordedAt, String source) {
    }

    private final RestClient restClient;
    private final String internalApiKey;
    private final long maxAgeSeconds;

    public LastKnownLocationClient(
            @Value("${app.location-service-url:http://location-service:8085}") String baseUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${incident.last-known-location-max-age-seconds:1800}") long maxAgeSeconds) {
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(Duration.ofSeconds(2));
        requestFactory.setReadTimeout(Duration.ofSeconds(3));
        this.restClient = RestClient.builder().baseUrl(baseUrl).requestFactory(requestFactory).build();
        this.internalApiKey = internalApiKey;
        this.maxAgeSeconds = maxAgeSeconds;
    }

    public Optional<LastKnownLocation> find(UUID fleetDriverId) {
        if (fleetDriverId == null) {
            return Optional.empty();
        }
        try {
            Map<?, ?> body = restClient.get()
                    .uri("/api/v1/locations/internal/drivers/{id}/last-known?maxAgeSeconds={age}",
                            fleetDriverId, maxAgeSeconds)
                    .header("X-Internal-Api-Key", internalApiKey)
                    .retrieve()
                    .body(Map.class);
            return parse(body);
        } catch (Exception e) {
            log.warn("Không lấy được vị trí cuối của tài xế {} từ location-service: {}", fleetDriverId, e.getMessage());
            return Optional.empty();
        }
    }

    static Optional<LastKnownLocation> parse(Map<?, ?> body) {
        Object data = body != null ? body.get("data") : null;
        if (!(data instanceof Map<?, ?> location)
                || !(location.get("latitude") instanceof Number lat)
                || !(location.get("longitude") instanceof Number lng)) {
            return Optional.empty();
        }
        Instant recordedAt = null;
        if (location.get("recordedAt") instanceof String raw) {
            try {
                recordedAt = Instant.parse(raw);
            } catch (Exception ignored) {
                // Thiếu mốc giờ không làm hỏng toạ độ.
            }
        }
        Object source = location.get("source");
        return Optional.of(new LastKnownLocation(lat.doubleValue(), lng.doubleValue(), recordedAt,
                source != null ? source.toString() : null));
    }
}
