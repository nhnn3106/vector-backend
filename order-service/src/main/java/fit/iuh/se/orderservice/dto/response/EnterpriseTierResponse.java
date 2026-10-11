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
public class EnterpriseTierResponse {
    private UUID enterpriseId;
    private MembershipTier tier;
    private String tierLabel;
    /** Số đơn giao thành công trong {@link #windowDays} ngày, tại lần xét gần nhất. */
    private Integer deliveredOrders;
    private Integer windowDays;
    private BigDecimal discountRate;
    /** Null khi doanh nghiệp chưa qua lần xét hạng nào — đang ở mặc định. */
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
        private Integer minDeliveredOrders;
        private BigDecimal discountRate;
    }
}
