package fit.iuh.se.paymentservice.service;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.util.Map;

/**
 * Hoàn ký quỹ chỉ khi tài xế không đang chạy chuyến: ký quỹ là bảo đảm cho hàng
 * tài xế đang cầm. fleet-service là nguồn trạng thái (BUSY = đang có chuyến,
 * INCIDENT = đang có sự cố chưa xử lý).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DriverActivityGuard {

    private final RestTemplate restTemplate;

    @Value("${fleet-service.url:http://localhost:8082}")
    private String fleetServiceUrl;

    /** userId là id người dùng IAM (khoá ví). Không phải tài xế (404) thì bỏ qua. */
    public void assertNoActiveTrip(String userId) {
        Object status;
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> driver = restTemplate.getForObject(
                    fleetServiceUrl + "/api/v1/drivers/user/" + userId, Map.class);
            status = driver != null ? driver.get("status") : null;
        } catch (HttpClientErrorException.NotFound notFound) {
            return;
        } catch (RestClientException exception) {
            log.warn("Không kiểm tra được trạng thái tài xế {} trước khi hoàn ký quỹ: {}", userId, exception.getMessage());
            throw new IllegalStateException("Chưa kiểm tra được trạng thái chuyến đi, vui lòng thử lại sau.");
        }
        if ("BUSY".equals(status)) {
            throw new IllegalStateException("Bạn đang có chuyến chưa hoàn tất. Hoàn tất chuyến trước khi rút ký quỹ.");
        }
        if ("INCIDENT".equals(status)) {
            throw new IllegalStateException("Bạn đang có sự cố chưa được xử lý nên chưa thể rút ký quỹ.");
        }
    }
}
