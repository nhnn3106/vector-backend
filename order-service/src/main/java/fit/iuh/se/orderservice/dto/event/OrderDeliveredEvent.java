package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderDeliveredEvent implements Serializable {
    private UUID orderId;
    private String orderCode;
    private UUID driverId;
    private UUID businessUserId;
    private String paymentMethod;
    private BigDecimal codAmount;
    private BigDecimal declaredValue;
    private BigDecimal shippingFee;
    private LocalDateTime deliveredAt;
}
