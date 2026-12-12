package fit.iuh.se.orderservice.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import fit.iuh.se.orderservice.config.UtcTimestamps;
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
    /** Tiền hàng tài xế thu của người nhận (Σ giá khai các quy cách chưa thanh toán), không gồm phí ship. */
    private BigDecimal codAmount;
    /** Cước trước ưu đãi hạng; shippingFee là cước sau ưu đãi. */
    private BigDecimal baseShippingFee;
    private BigDecimal tierDiscountRate;
    private BigDecimal tierDiscountAmount;
    private java.util.UUID pricingQuoteId;
    private UUID loyaltyVoucherId;
    private String loyaltyVoucherCode;
    private BigDecimal loyaltyVoucherAmount;
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime deliveredAt;
    private String paymentMethod;
    private String paymentStatus;
    private OrderStatus status;
    private ServiceType serviceType;
    private PriorityType priorityType;
    private String notes;
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime createdAt;
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime updatedAt;

    private OrderContactResponse contact;
    private List<OrderItemResponse> items;
    private List<ShipmentUnitResponse> shipmentUnits;
    private List<OrderHistoryResponse> histories;
}
