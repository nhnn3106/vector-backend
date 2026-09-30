package fit.iuh.se.orderservice.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import fit.iuh.se.orderservice.config.UtcTimestamps;
import fit.iuh.se.orderservice.enums.MembershipTier;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverTierResponse {
    private UUID driverId;
    private MembershipTier tier;
    private String tierLabel;
    /** Điểm trung bình của lần xét gần nhất (đã trộn điểm mặc định 5 sao). */
    private BigDecimal avgRating;
    private Integer ratingCount;
    private BigDecimal successRate;
    private BigDecimal onTimeRate;
    /** Số đơn giao thành công trong cửa sổ xét hạng. */
    private Integer deliveryCount;
    private Integer windowDays;
    private BigDecimal platformFeeRate;
    /** Null khi tài xế chưa qua lần xét hạng nào — đang ở mặc định. */
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime evaluatedAt;
    /** Điều kiện của hạng kế tiếp; null khi đã ở hạng cao nhất. */
    private NextLevel nextTier;

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class NextLevel {
        private MembershipTier tier;
        private String tierLabel;
        private Double minAvgRating;
        private Double minSuccessRate;
        private Double minOnTimeRate;
        private Integer minDeliveries;
        private BigDecimal platformFeeRate;
    }
}
