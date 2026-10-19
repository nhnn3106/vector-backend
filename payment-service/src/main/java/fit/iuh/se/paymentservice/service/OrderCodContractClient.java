package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.util.List;

@Component
@RequiredArgsConstructor
public class OrderCodContractClient {
    private final RestTemplate restTemplate;

    @Value("${order-service.url:http://localhost:8083}")
    private String orderServiceUrl;

    @Value("${app.internal-api-key:}")
    private String internalApiKey;

    public CodCollectionContractDto get(String orderId, String fleetDriverId) {
        return get(orderId, fleetDriverId, null);
    }

    /** {@code shipmentUnitIds} khác rỗng: hợp đồng chỉ gồm các kiện đó (nhả ký quỹ khi huỷ một phần). */
    public CodCollectionContractDto get(String orderId, String fleetDriverId, List<String> shipmentUnitIds) {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Internal-Api-Key", internalApiKey);
        String units = shipmentUnitIds == null || shipmentUnitIds.isEmpty() ? ""
                : "&shipmentUnitIds=" + String.join(",", shipmentUnitIds);
        ResponseEntity<CodCollectionContractDto> response = restTemplate.exchange(
                orderServiceUrl + "/api/v1/orders/internal/" + orderId
                        + "/cod-collection?fleetDriverId=" + fleetDriverId + units,
                HttpMethod.GET,
                new HttpEntity<>(headers),
                CodCollectionContractDto.class);
        if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
            throw new IllegalStateException("Order service did not return a COD collection contract.");
        }
        return response.getBody();
    }
}
