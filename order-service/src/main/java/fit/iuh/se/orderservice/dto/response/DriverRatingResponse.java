package fit.iuh.se.orderservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.LocalDateTime;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverRatingResponse {
    private UUID orderId;
    private String orderCode;
    private UUID driverId;
    private Integer stars;
    private String comment;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
    /** Hạn doanh nghiệp còn được sửa; sau mốc này đánh giá bị khoá. */
    private LocalDateTime editableUntil;
    private boolean editable;
}
