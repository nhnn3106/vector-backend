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

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Hỏi dispatcher-service kiện nào của đơn đã thật sự được lấy (điểm PICKUP
 * COMPLETED). Trạng thái kiện trong order-service chỉ là bản sao cập nhật qua
 * RabbitMQ, nên ngay sau khi tài xế bấm "đã lấy hàng" nó có thể còn
 * PICKING_UP — huỷ đơn đúng lúc đó từng bị xử lý như huỷ trước khi lấy và mất
 * điểm hoàn (BUG-01). Lỗi gọi trả về rỗng để người gọi tự quyết.
 */
@Slf4j
@Component
public class DispatcherPickupStatusClient {

    private final RestClient restClient;
    private final String internalApiKey;

    public DispatcherPickupStatusClient(
            @Value("${dispatcher-service.url:http://localhost:8086}") String dispatcherServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${cancellation.pickup-status-timeout-ms:3000}") int timeoutMs) {
        ClientHttpRequestFactory factory = HttpClients.requestFactory(
                Duration.ofMillis(timeoutMs), Duration.ofMillis(timeoutMs));
        this.restClient = RestClient.builder()
                .requestFactory(factory)
                .baseUrl(dispatcherServiceUrl)
                .build();
        this.internalApiKey = internalApiKey;
    }

    public Optional<CompletedPickups> completedPickups(UUID orderId) {
        if (!StringUtils.hasText(internalApiKey)) {
            return Optional.empty();
        }
        try {
            return Optional.ofNullable(restClient.get()
                    .uri("/api/v1/dispatch/internal/orders/{orderId}/completed-pickups", orderId)
                    .header("X-Internal-Api-Key", internalApiKey)
                    .retrieve()
                    .body(CompletedPickups.class));
        } catch (Exception e) {
            log.warn("Không hỏi được dispatcher-service trạng thái lấy hàng của đơn {}: {}", orderId, e.getMessage());
            return Optional.empty();
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record CompletedPickups(boolean wholeOrder, List<UUID> unitIds) {
        public boolean covers(UUID unitId) {
            return wholeOrder || (unitIds != null && unitIds.contains(unitId));
        }
    }
}
