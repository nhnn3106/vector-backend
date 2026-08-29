package fit.iuh.se.orderservice.dto.event;

import fit.iuh.se.orderservice.enums.OrderStatus;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderStatusChangedEvent implements Serializable {
    private UUID orderId;
    private String orderCode;
    private UUID customerId;
    private OrderStatus status;
    private String description;
    private LocalDateTime timestamp;
}
