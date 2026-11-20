package fit.iuh.se.orderservice.service;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import fit.iuh.se.orderservice.config.HttpClients;
import org.springframework.http.client.ClientHttpRequestFactory;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClient;

import java.time.Duration;

import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Optional;

/**
 * Hỏi ai-routing-service (Open-Meteo) cường độ mưa lớn nhất tại một điểm trong
 * một khoảng thời gian đã qua. Lỗi hoặc thiếu cấu hình trả về rỗng — khi đó
 * dung sai đúng hạn giữ mức thường, không nới cũng không chặn việc ghi kết quả.
 */
@Slf4j
@Component
public class RainHistoryClient {
    private static final DateTimeFormatter ISO_MINUTES = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm");

    private final RestClient restClient;
    private final String internalApiKey;

    public RainHistoryClient(
            @Value("${ai-routing-service.url:http://localhost:8087}") String aiRoutingServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${tier.driver.rain-timeout-ms:3000}") int timeoutMs) {
        ClientHttpRequestFactory factory = HttpClients.requestFactory(
                Duration.ofMillis(timeoutMs), Duration.ofMillis(timeoutMs));
        this.restClient = RestClient.builder().requestFactory(factory).baseUrl(aiRoutingServiceUrl).build();
        this.internalApiKey = internalApiKey;
    }

    /** {@code startUtc}/{@code endUtc} là giờ UTC (cùng quy ước với các mốc trong event). */
    public Optional<Double> maxRainMmPerHour(double lat, double lng, LocalDateTime startUtc, LocalDateTime endUtc) {
        if (!StringUtils.hasText(internalApiKey)) {
            return Optional.empty();
        }
        try {
            RainWindowResponse response = restClient.get()
                    .uri(uri -> uri.path("/api/v1/weather/rain-window")
                            .queryParam("lat", lat)
                            .queryParam("lng", lng)
                            .queryParam("start", startUtc.format(ISO_MINUTES))
                            .queryParam("end", endUtc.format(ISO_MINUTES))
                            .build())
                    .header("X-Internal-Api-Key", internalApiKey)
                    .retrieve()
                    .body(RainWindowResponse.class);
            Double value = response != null && response.data() != null ? response.data().maxMmPerHour() : null;
            return value != null && Double.isFinite(value) && value >= 0 ? Optional.of(value) : Optional.empty();
        } catch (Exception e) {
            log.warn("Không tra được lượng mưa lúc giao, giữ dung sai đúng hạn mặc định: {}", e.getMessage());
            return Optional.empty();
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record RainWindowResponse(RainWindow data) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record RainWindow(Double maxMmPerHour) {
    }
}
