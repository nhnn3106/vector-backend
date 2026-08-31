package fit.iuh.se.paymentservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderDeliveredEvent {
    private String eventId;
    private String eventType;
    private String orderId;
    private String orderCode;
    private String driverId;
    private String manifestId;
    private String businessUserId;
    private String paymentMethod; // "COD", "PREPAID", "WALLET", etc.
    private BigDecimal codAmount;
    private BigDecimal declaredValue;
    private BigDecimal shippingFee;
    private String currency;
    private LocalDateTime deliveredAt;
}
