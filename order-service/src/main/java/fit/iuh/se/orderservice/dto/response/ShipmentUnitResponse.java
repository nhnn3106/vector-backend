package fit.iuh.se.orderservice.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import fit.iuh.se.orderservice.config.UtcTimestamps;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.enums.PickupProgress;
import lombok.*;

import java.time.LocalDateTime;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class ShipmentUnitResponse {
    private UUID id;
    private UUID orderItemId;
    private String unitCode;
    private Integer unitNumber;
    private ShipmentUnitStatus status;
    private PickupProgress pickupProgress;
    // Một đơn có thể bị chia cho nhiều tài xế khác nhau (mỗi xe chở một số
    // kiện) — trước đây field này bị bỏ sót nên phía web luôn phải suy tài
    // xế từ order.driverId (chỉ giữ được MỘT tài xế), không bao giờ biết đơn
    // đang có nhiều tài xế cùng lúc. Xem ShipmentUnit#driverId.
    private UUID driverId;
    /** NOT_HANDED_OVER (shop giao thiếu lúc lấy), MISSING_ON_ARRIVAL / CLAIM_APPROVED (thất lạc). */
    private String missingReason;
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime createdAt;
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime updatedAt;
}
