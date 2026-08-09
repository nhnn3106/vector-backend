package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class OrderResponse {
    private UUID id;
    private String orderCode;
    private UUID customerId;
    private BigDecimal totalAmount;
    private BigDecimal shippingFee;
    private BigDecimal finalAmount;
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
    private List<OrderHistoryResponse> histories;

    public static OrderResponse fromEntity(Order entity) {
        if (entity == null) return null;

        List<OrderItemResponse> itemResponses = entity.getItems() != null
                ? entity.getItems().stream().map(OrderItemResponse::fromEntity).collect(Collectors.toList())
                : Collections.emptyList();

        List<OrderHistoryResponse> historyResponses = entity.getHistories() != null
                ? entity.getHistories().stream().map(OrderHistoryResponse::fromEntity).collect(Collectors.toList())
                : Collections.emptyList();

        return OrderResponse.builder()
                .id(entity.getId())
                .orderCode(entity.getOrderCode())
                .customerId(entity.getCustomerId())
                .totalAmount(entity.getTotalAmount())
                .shippingFee(entity.getShippingFee())
                .finalAmount(entity.getFinalAmount())
                .paymentMethod(entity.getPaymentMethod())
                .paymentStatus(entity.getPaymentStatus())
                .status(entity.getStatus())
                .serviceType(entity.getServiceType())
                .priorityType(entity.getPriorityType())
                .notes(entity.getNotes())
                .createdAt(entity.getCreatedAt())
                .updatedAt(entity.getUpdatedAt())
                .contact(OrderContactResponse.fromEntity(entity.getContact()))
                .items(itemResponses)
                .histories(historyResponses)
                .build();
    }
}
