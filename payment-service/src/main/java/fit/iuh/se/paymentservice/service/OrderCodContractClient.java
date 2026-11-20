package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.client.OrderGateway;
import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;

import java.util.List;

@Component
@RequiredArgsConstructor
public class OrderCodContractClient {
    private final OrderGateway orderGateway;

    public CodCollectionContractDto get(String orderId, String fleetDriverId) {
        return get(orderId, fleetDriverId, null);
    }

    /** {@code shipmentUnitIds} khác rỗng: hợp đồng chỉ gồm các kiện đó (nhả ký quỹ khi huỷ một phần). */
    public CodCollectionContractDto get(String orderId, String fleetDriverId, List<String> shipmentUnitIds) {
        String units = shipmentUnitIds == null || shipmentUnitIds.isEmpty() ? ""
                : "&shipmentUnitIds=" + String.join(",", shipmentUnitIds);
        ResponseEntity<CodCollectionContractDto> response = orderGateway.codCollectionContract(orderId, fleetDriverId, units);
        if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
            throw new IllegalStateException("Order service did not return a COD collection contract.");
        }
        return response.getBody();
    }
}
