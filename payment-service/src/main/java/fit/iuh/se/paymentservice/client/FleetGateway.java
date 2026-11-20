package fit.iuh.se.paymentservice.client;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.retry.Retry;
import io.github.resilience4j.retry.RetryRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.util.Map;

/** Cổng gọi fleet-service (nội bộ). Chỉ có lời gọi đọc nên retry được. */
@Component
public class FleetGateway {

    private final RestTemplate restTemplate;
    private final String fleetServiceUrl;
    private final String internalApiKey;
    private final CircuitBreaker breaker;
    private final Retry retry;

    public FleetGateway(
            RestTemplate restTemplate,
            @Value("${fleet-service.url:http://localhost:8082}") String fleetServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries) {
        this.restTemplate = restTemplate;
        this.fleetServiceUrl = fleetServiceUrl;
        this.internalApiKey = internalApiKey;
        this.breaker = breakers.circuitBreaker(ResilienceConfig.FLEET);
        this.retry = retries.retry(ResilienceConfig.FLEET);
    }

    /** GET hồ sơ tài xế theo id fleet (cần {@code userId} để đổi sang id IAM). */
    public ResponseEntity<Map> driverById(String driverId) {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Internal-Api-Key", internalApiKey);
        return Resilient.call(breaker, retry, () -> restTemplate.exchange(
                fleetServiceUrl + "/api/v1/drivers/" + driverId,
                HttpMethod.GET,
                new HttpEntity<>(headers),
                Map.class));
    }
}
