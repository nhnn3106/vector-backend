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
    /** Cước gốc (trước ưu đãi hạng) và phí kiện dễ vỡ trong đó — dispatcher chia phí dễ vỡ cho riêng kiện dễ vỡ. */
    private java.math.BigDecimal baseShippingFee;
    private java.math.BigDecimal fragileFee;
    private java.math.BigDecimal totalDeclaredValue;
    private List<ShipmentUnitDispatchDto> shipmentUnits;
    
    private LocalDateTime timestamp;
}
