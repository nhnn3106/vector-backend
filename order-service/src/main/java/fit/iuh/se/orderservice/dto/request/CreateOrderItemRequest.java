package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.TemperatureRequirement;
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

    /** Hàng có chiều (chỉ xoay quanh trục đứng). Mặc định false. */
    private Boolean keepUpright;

    /** Mặc định AMBIENT. Mọi kiện trong một đơn phải cùng một mức. */
    private TemperatureRequirement temperatureRequirement;

    private BigDecimal declaredValue;

    private String notes;
}
