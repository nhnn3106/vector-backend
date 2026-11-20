package fit.iuh.se.paymentservice.client;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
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

/**
 * Cổng gọi order-service (nội bộ). Cả hai lời gọi chỉ đọc (kể cả POST revenue-context,
 * chỉ tra cứu) nên đều retry được. Khoá nội bộ do RestTemplate gắn (xem RestTemplateConfig).
 */
@Component
public class OrderGateway {

    private final RestTemplate restTemplate;
    private final String orderServiceUrl;
    private final String internalApiKey;
    private final CircuitBreaker breaker;
    private final Retry retry;

    public OrderGateway(
            RestTemplate restTemplate,
            @Value("${order-service.url:http://localhost:8083}") String orderServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries) {
        this.restTemplate = restTemplate;
        this.orderServiceUrl = orderServiceUrl;
        this.internalApiKey = internalApiKey;
        this.breaker = breakers.circuitBreaker(ResilienceConfig.ORDER);
        this.retry = retries.retry(ResilienceConfig.ORDER);
    }

    /**
     * GET hợp đồng thu hộ COD của đơn. {@code unitsQuery} là phần query đã ghép sẵn
     * (rỗng hoặc {@code &shipmentUnitIds=a,b}).
     */
    public ResponseEntity<CodCollectionContractDto> codCollectionContract(
            String orderId, String fleetDriverId, String unitsQuery) {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Internal-Api-Key", internalApiKey);
        String url = orderServiceUrl + "/api/v1/orders/internal/" + orderId
                + "/cod-collection?fleetDriverId=" + fleetDriverId + unitsQuery;
        return Resilient.call(breaker, retry, () -> restTemplate.exchange(
                url,
                HttpMethod.GET,
                new HttpEntity<>(headers),
                CodCollectionContractDto.class));
    }

    /** POST tra cứu doanh nghiệp / phương thức thanh toán / loại dịch vụ của một lô đơn. */
    public List<Map<String, Object>> revenueContext(List<String> orderIds) {
        return Resilient.call(breaker, retry, () -> restTemplate.exchange(
                orderServiceUrl + "/api/v1/orders/internal/revenue-context",
                HttpMethod.POST,
                new HttpEntity<>(Map.of("orderIds", orderIds)),
                new ParameterizedTypeReference<List<Map<String, Object>>>() {
                }).getBody());
    }
}
