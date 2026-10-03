package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class OrderResponse {
    private UUID id;
    private String orderCode;
    private UUID customerId;
    private UUID enterpriseId;
    private UUID driverId;
    private BigDecimal totalAmount;
    private BigDecimal shippingFee;
    private BigDecimal finalAmount;
    /** Cước trước ưu đãi hạng; shippingFee là cước sau ưu đãi. */
    private BigDecimal baseShippingFee;
    private BigDecimal tierDiscountRate;
    private BigDecimal tierDiscountAmount;
    private UUID loyaltyVoucherId;
    private String loyaltyVoucherCode;
    private BigDecimal loyaltyVoucherAmount;
    private LocalDateTime deliveredAt;
    private String paymentMethod;
    private String paymentStatus;
    private OrderStatus status;
    private ServiceType serviceType;
    private PriorityType priorityType;
    private String notes;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;

    private OrderContactResponse contact;
    private List<OrderItemResponse> items;
    private List<ShipmentUnitResponse> shipmentUnits;
    private List<OrderHistoryResponse> histories;
}
