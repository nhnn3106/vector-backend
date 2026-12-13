package fit.iuh.se.orderservice.dto.event;

import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;
import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderCreatedEvent implements Serializable {
    private UUID orderId;
    private String orderCode;
    private UUID customerId;
    private UUID enterpriseId;
    
    private String senderName;
    private String senderPhone;
    private String senderAddress;
    private Double senderLat;
    private Double senderLng;

    private String receiverName;
    private String receiverPhone;
    private String receiverAddress;
    private Double receiverLat;
    private Double receiverLng;
    
    private ServiceType serviceType;
    private PriorityType priorityType;
    private Double totalWeight;
    private String paymentMethod;
    private java.math.BigDecimal shippingFee;
    private java.math.BigDecimal totalDeclaredValue;
    /** Tổng tiền hàng tài xế thu (Σ giá khai các quy cách chưa "Đã thanh toán"), không gồm phí ship. */
    private java.math.BigDecimal totalCodValue;
    private List<ShipmentUnitDispatchDto> shipmentUnits;
    
    private LocalDateTime timestamp;
}
