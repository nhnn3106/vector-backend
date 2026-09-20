package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.enums.OrderStatus;
import lombok.Builder;
import lombok.Value;

import java.math.BigDecimal;
import java.util.UUID;

@Value
@Builder
public class CodCollectionContractResponse {
    UUID orderId;
    String orderCode;
    UUID fleetDriverId;
    UUID driverUserId;
    UUID businessUserId;
    String paymentMethod;
    OrderStatus orderStatus;
    BigDecimal declaredValue;
    boolean collectionEligible;
}
