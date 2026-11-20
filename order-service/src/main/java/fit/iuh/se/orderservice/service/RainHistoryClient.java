package fit.iuh.se.orderservice.service;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import fit.iuh.se.orderservice.client.AiRoutingGateway;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.time.LocalDateTime;
import java.util.Optional;

/**
 * Hỏi ai-routing-service (Open-Meteo) cường độ mưa lớn nhất tại một điểm trong
 * một khoảng thời gian đã qua. Lỗi hoặc thiếu cấu hình trả về rỗng — khi đó
 * dung sai đúng hạn giữ mức thường, không nới cũng không chặn việc ghi kết quả.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class RainHistoryClient {

    private final AiRoutingGateway aiRouting;

    /** {@code startUtc}/{@code endUtc} là giờ UTC (cùng quy ước với các mốc trong event). */
    public Optional<Double> maxRainMmPerHour(double lat, double lng, LocalDateTime startUtc, LocalDateTime endUtc) {
        if (!aiRouting.configured()) {
            return Optional.empty();
        }
        try {
            RainWindowResponse response = aiRouting.rainWindow(lat, lng, startUtc, endUtc, RainWindowResponse.class);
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
