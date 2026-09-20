package fit.iuh.se.paymentservice.service;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestTemplate;

import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Quy mọi cách gọi tên một người về **một khoá ví duy nhất: id người dùng IAM**.
 *
 * <p>Trước đây mỗi phía gọi payment-service bằng một loại id khác nhau:
 * <ul>
 *   <li>app tài xế và event {@code order.delivered} dùng id hồ sơ Fleet;</li>
 *   <li>order-service dùng {@code Math.abs(customerId.getMostSignificantBits())}
 *       — một số băm mất mát, không tra ngược được và có thể đụng độ;</li>
 *   <li>token thì luôn mang id người dùng IAM.</li>
 * </ul>
 * Hệ quả là một người có thể có nhiều ví, và cổng doanh nghiệp không tìm được
 * ví của chính mình.
 *
 * <p>Thay vì bắt mọi phía sửa cùng lúc, lớp này chuẩn hoá ngay tại cửa ngõ
 * payment-service: id hồ sơ Fleet được đổi sang id chủ sở hữu, các id khác giữ
 * nguyên. Nhờ vậy client cũ vẫn gọi được mà dữ liệu chỉ còn một ví cho mỗi người.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class WalletKeyResolver {

    private final RestTemplate restTemplate;

    @Value("${fleet-service.url:http://localhost:8082}")
    private String fleetServiceUrl;

    @Value("${app.internal-api-key:}")
    private String internalApiKey;

    /** Ánh xạ id hồ sơ Fleet sang id người dùng IAM; không đổi nên nhớ luôn. */
    private final Map<String, String> driverOwnerCache = new ConcurrentHashMap<>();

    /** Khoá ví chuẩn cho một id bất kỳ mà phía gọi đưa vào. */
    public String canonical(String rawId) {
        if (!StringUtils.hasText(rawId)) {
            throw new IllegalArgumentException("Thiếu định danh người dùng.");
        }
        return resolveDriverOwner(rawId).orElse(rawId);
    }

    /**
     * Id người dùng IAM sở hữu hồ sơ tài xế Fleet.
     *
     * <p>Rỗng nghĩa là {@code rawId} không phải hồ sơ tài xế — hoặc nó vốn đã là
     * id người dùng IAM, hoặc fleet-service không trả lời được. Cả hai trường hợp
     * đều giữ nguyên id, vì đoán bừa ra một khoá khác sẽ tạo ví lạc.
     */
    public Optional<String> resolveDriverOwner(String driverId) {
        String cached = driverOwnerCache.get(driverId);
        if (cached != null) {
            return Optional.of(cached);
        }
        try {
            @SuppressWarnings("unchecked")
            HttpHeaders headers = new HttpHeaders();
            headers.set("X-Internal-Api-Key", internalApiKey);
            ResponseEntity<Map> response = restTemplate.exchange(
                    fleetServiceUrl + "/api/v1/drivers/" + driverId,
                    HttpMethod.GET,
                    new HttpEntity<>(headers),
                    Map.class);
            Map<String, Object> driver = response.getBody();
            Object ownerId = driver != null ? driver.get("userId") : null;
            if (ownerId != null) {
                driverOwnerCache.put(driverId, ownerId.toString());
                return Optional.of(ownerId.toString());
            }
        } catch (Exception ex) {
            log.debug("Không tra được chủ sở hữu hồ sơ {} (có thể vốn là id IAM): {}", driverId, ex.getMessage());
        }
        return Optional.empty();
    }
}
