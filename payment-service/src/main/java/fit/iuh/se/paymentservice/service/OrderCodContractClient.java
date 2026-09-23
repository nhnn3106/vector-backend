package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

@Component
@RequiredArgsConstructor
public class OrderCodContractClient {
    private final RestTemplate restTemplate;

    @Value("${order-service.url:http://localhost:8083}")
    private String orderServiceUrl;

    @Value("${app.internal-api-key:}")
    private String internalApiKey;

    public CodCollectionContractDto get(String orderId, String fleetDriverId) {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Internal-Api-Key", internalApiKey);
        ResponseEntity<CodCollectionContractDto> response = restTemplate.exchange(
                orderServiceUrl + "/api/v1/orders/internal/" + orderId
                        + "/cod-collection?fleetDriverId=" + fleetDriverId,
                HttpMethod.GET,
                new HttpEntity<>(headers),
                CodCollectionContractDto.class);
        if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
            throw new IllegalStateException("Order service did not return a COD collection contract.");
        }
        return response.getBody();
    }
}
