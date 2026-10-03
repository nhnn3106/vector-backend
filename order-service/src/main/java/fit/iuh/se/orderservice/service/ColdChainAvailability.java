package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Cảnh báo sớm lúc báo giá khi cả hệ thống chưa có xe lạnh nào (đã duyệt, đang
 * hoạt động) chở được mức nhiệt của đơn — đơn vẫn tạo được, chỉ là sẽ phải chờ.
 * RestTemplate đã tự gắn khoá nội bộ (xem RestTemplateConfig).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ColdChainAvailability {
    private final RestTemplate restTemplate;

    @Value("${fleet-service.url:http://localhost:8082}")
    private String fleetServiceUrl;

    /** Lời cảnh báo, hoặc rỗng khi hàng thường / có xe phù hợp / không tra được fleet. */
    public Optional<String> warningFor(TemperatureRequirement requirement) {
        if (requirement == null || requirement == TemperatureRequirement.AMBIENT) {
            return Optional.empty();
        }
        try {
            Object[] vehicles = restTemplate.getForObject(fleetServiceUrl + "/api/v1/vehicles", Object[].class);
            long suitable = vehicles == null ? 0 : List.of(vehicles).stream()
                    .filter(Map.class::isInstance)
                    .map(Map.class::cast)
                    .filter(v -> "ACTIVE".equals(v.get("status")))
                    .filter(v -> Boolean.TRUE.equals(v.get("refrigerationVerified")))
                    .filter(v -> carries(String.valueOf(v.get("refrigeration")), requirement))
                    .count();
            if (suitable > 0) {
                return Optional.empty();
            }
            return Optional.of(requirement == TemperatureRequirement.FROZEN
                    ? "Hiện chưa có xe đông lạnh nào sẵn sàng. Đơn vẫn tạo được nhưng có thể phải chờ lâu để có tài xế."
                    : "Hiện chưa có xe lạnh (bảo ôn/đông lạnh) nào sẵn sàng. Đơn vẫn tạo được nhưng có thể phải chờ lâu để có tài xế.");
        } catch (RestClientException exception) {
            // Không tra được thì không cảnh báo — không được làm hỏng báo giá.
            log.warn("Could not check cold-chain vehicles: {}", exception.getMessage());
            return Optional.empty();
        }
    }

    private static boolean carries(String refrigeration, TemperatureRequirement requirement) {
        return "FROZEN".equals(refrigeration)
                || (requirement == TemperatureRequirement.CHILLED && "CHILLED".equals(refrigeration));
    }
}
