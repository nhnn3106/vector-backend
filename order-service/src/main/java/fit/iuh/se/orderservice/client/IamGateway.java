package fit.iuh.se.orderservice.client;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.EnterpriseOwnerResponse;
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
import org.springframework.web.client.RestTemplate;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Cổng gọi iam-service. Toàn lời gọi đọc (GET) nên đều retry được. 400/401/403/404
 * được ném nguyên (HttpClientErrorException) cho chỗ gọi ánh xạ sang lỗi nghiệp vụ.
 */
@Component
public class IamGateway {

    private final RestTemplate restTemplate;
    private final String iamServiceUrl;
    private final CircuitBreaker breaker;
    private final Retry retry;

    public IamGateway(
            RestTemplate restTemplate,
            @Value("${iam-service.url:http://localhost:8081}") String iamServiceUrl,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries) {
        this.restTemplate = restTemplate;
        this.iamServiceUrl = iamServiceUrl;
        this.breaker = breakers.circuitBreaker(ResilienceConfig.IAM);
        this.retry = retries.retry(ResilienceConfig.IAM);
    }

    /** Chủ sở hữu doanh nghiệp; chuyển tiếp nguyên Authorization của người dùng. */
    public ResponseEntity<ApiResponse<EnterpriseOwnerResponse>> enterpriseOwner(
            UUID enterpriseId, String authorizationHeader) {
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.AUTHORIZATION, authorizationHeader);
        String url = iamServiceUrl + "/v1/enterprises/" + enterpriseId + "/owner";
        return Resilient.call(breaker, retry, () -> restTemplate.exchange(
                url,
                HttpMethod.GET,
                new HttpEntity<>(headers),
                new ParameterizedTypeReference<ApiResponse<EnterpriseOwnerResponse>>() {}));
    }

    /** Người nhận thông báo đổi bảng giá (doanh nghiệp + hạng). */
    public List<Map<String, Object>> businessNotificationRecipients() {
        return Resilient.call(breaker, retry, () -> restTemplate.exchange(
                iamServiceUrl + "/v1/auth/internal/notification-recipients/businesses",
                HttpMethod.GET, null,
                new ParameterizedTypeReference<List<Map<String, Object>>>() {}).getBody());
    }
}
