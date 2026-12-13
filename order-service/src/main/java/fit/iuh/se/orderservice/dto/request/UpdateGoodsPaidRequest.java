package fit.iuh.se.orderservice.dto.request;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.util.List;
import java.util.UUID;

/** Doanh nghiệp sửa cờ "Đã thanh toán" của các quy cách khi tài xế chưa lấy hàng. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UpdateGoodsPaidRequest {

    @NotEmpty(message = "items is required")
    @Valid
    private List<Item> items;

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class Item {
        @NotNull(message = "itemId is required")
        private UUID itemId;

        @NotNull(message = "goodsPaid is required")
        private Boolean goodsPaid;
    }
}
