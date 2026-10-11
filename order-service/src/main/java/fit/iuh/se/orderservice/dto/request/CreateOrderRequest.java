package fit.iuh.se.orderservice.dto.request;

import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import lombok.*;

import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CreateOrderRequest {
    @NotNull(message = "Customer IAM user ID is required")
    private UUID customerId;

    @NotNull(message = "Enterprise ID is required for a business order")
    private UUID enterpriseId;

    private UUID loyaltyVoucherId;

    private BigDecimal shippingFee;

    /**
     * Mã báo giá lấy từ {@code POST /orders/quote}. Có thì giữ đúng giá đã báo
     * (báo giá phải còn hạn, khớp địa chỉ và loại dịch vụ); bỏ trống thì tính
     * giá mới ngay lúc tạo đơn.
     */
    private UUID quoteId;

    @NotBlank(message = "Payment method is required")
    private String paymentMethod;

    private ServiceType serviceType;

    private PriorityType priorityType;

    private String notes;

    @NotNull(message = "Order contact information is required")
    @Valid
    private CreateOrderContactRequest contact;

    @NotEmpty(message = "Order items list cannot be empty")
    @Valid
    private List<CreateOrderItemRequest> items;
}
