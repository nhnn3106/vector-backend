package fit.iuh.se.orderservice.dto.request;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.*;

import java.math.BigDecimal;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CreateOrderItemRequest {
    @NotBlank(message = "Item name is required")
    private String itemName;

    private Double length;

    private Double height;

    private Double width;

    private Double weight;

    @Min(value = 1, message = "Quantity must be at least 1")
    private int quantity;

    private boolean isFragile;

    private BigDecimal declaredValue;

    private String notes;
}
