package fit.iuh.se.orderservice.dto.request;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import lombok.*;

import java.math.BigDecimal;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CreateOrderItemRequest {
    @NotBlank(message = "Item name is required")
    @Size(max = 100, message = "Item name must be at most 100 characters")
    private String itemName;

    @NotNull(message = "Item length is required")
    @Positive(message = "Item length must be greater than 0")
    private Double length;

    @NotNull(message = "Item height is required")
    @Positive(message = "Item height must be greater than 0")
    private Double height;

    @NotNull(message = "Item width is required")
    @Positive(message = "Item width must be greater than 0")
    private Double width;

    @NotNull(message = "Item weight is required")
    @Positive(message = "Item weight must be greater than 0")
    private Double weight;

    @Min(value = 1, message = "Quantity must be at least 1")
    private int quantity;

    private Boolean isFragile;

    @NotNull(message = "Declared value is required")
    @Positive(message = "Declared value must be greater than 0")
    private BigDecimal declaredValue;

    /** Người nhận đã trả tiền hàng — tài xế không thu tiền hàng của quy cách này. */
    private Boolean goodsPaid;

    private String notes;
}
