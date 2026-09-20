package fit.iuh.se.paymentservice.dto;

import lombok.Data;

import java.math.BigDecimal;

@Data
public class CodCollectionContractDto {
    private String orderId;
    private String orderCode;
    private String fleetDriverId;
    private String driverUserId;
    private String businessUserId;
    private String paymentMethod;
    private String orderStatus;
    private BigDecimal declaredValue;
    private boolean collectionEligible;
}
