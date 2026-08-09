package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import lombok.*;

import java.math.BigDecimal;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UpdateOrderRequest {
    private BigDecimal shippingFee;
    private String paymentMethod;
    private String paymentStatus;
    private ServiceType serviceType;
    private PriorityType priorityType;
    private String notes;
}
