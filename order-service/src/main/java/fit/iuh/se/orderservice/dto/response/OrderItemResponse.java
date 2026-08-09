package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.entities.OrderItem;
import lombok.*;

import java.math.BigDecimal;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class OrderItemResponse {
    private UUID id;
    private String itemName;
    private Double length;
    private Double height;
    private Double width;
    private Double weight;
    private Integer quantity;
    private Boolean isFragile;
    private BigDecimal declaredValue;
    private String notes;

    public static OrderItemResponse fromEntity(OrderItem entity) {
        if (entity == null) return null;
        return OrderItemResponse.builder()
                .id(entity.getId())
                .itemName(entity.getItemName())
                .length(entity.getLength())
                .height(entity.getHeight())
                .width(entity.getWidth())
                .weight(entity.getWeight())
                .quantity(entity.getQuantity())
                .isFragile(entity.getIsFragile())
                .declaredValue(entity.getDeclaredValue())
                .notes(entity.getNotes())
                .build();
    }
}
