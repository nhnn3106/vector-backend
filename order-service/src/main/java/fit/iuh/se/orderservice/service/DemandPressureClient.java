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

import java.util.Optional;

/**
 * Hỏi dispatcher-service tỉ lệ cầu/cung quanh điểm lấy để ai-routing-service
 * cộng phụ phí khi thiếu tài xế. Mọi lỗi (timeout, dispatcher tắt, chưa cấu
 * hình key) đều trả về rỗng — báo giá khi đó không có phụ phí cung – cầu chứ
 * không được chặn doanh nghiệp đặt đơn chỉ vì thiếu một tín hiệu định giá.
 */
@Slf4j
@Component
public class DemandPressureClient {
    private final RestClient restClient;
    private final String internalApiKey;

    public DemandPressureClient(
            @Value("${dispatcher-service.url:http://localhost:8086}") String dispatcherServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${pricing.demand-timeout-ms:1500}") int timeoutMs) {
        ClientHttpRequestFactory factory = HttpClients.requestFactory(
                Duration.ofMillis(timeoutMs), Duration.ofMillis(timeoutMs));
        this.restClient = RestClient.builder()
                .requestFactory(factory)
                .baseUrl(dispatcherServiceUrl)
                .build();
        this.internalApiKey = internalApiKey;
    }

    public Optional<Double> demandRatio(double pickupLat, double pickupLng) {
        if (!StringUtils.hasText(internalApiKey)) {
            return Optional.empty();
        }
        try {
            DemandPressure pressure = restClient.get()
                    .uri(uri -> uri.path("/api/v1/dispatch/internal/demand-pressure")
                            .queryParam("lat", pickupLat)
                            .queryParam("lng", pickupLng)
                            .build())
                    .header("X-Internal-Api-Key", internalApiKey)
                    .retrieve()
                    .body(DemandPressure.class);
            if (pressure == null || pressure.demandRatio() == null
                    || !Double.isFinite(pressure.demandRatio()) || pressure.demandRatio() < 0) {
                return Optional.empty();
            }
            return Optional.of(pressure.demandRatio());
        } catch (Exception e) {
            log.warn("Không lấy được tỉ lệ cầu/cung từ dispatcher-service, báo giá không có phụ phí cung – cầu: {}",
                    e.getMessage());
            return Optional.empty();
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record DemandPressure(Double demandRatio) {
    }
}
