package fit.iuh.se.paymentservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;

/**
 * Admin đã chốt hồ sơ thiếu/mất kiện (order-service). Một event cho cả hồ sơ;
 * xử lý idempotent theo claimId.
 * <ul>
 *   <li>DRIVER: đền DN đủ giá khai, lấy từ ký quỹ còn giữ của kiện rồi tới ví tài xế (được âm);
 *       hoàn cước kiện mất cho DN và trừ lại tài xế phần cước đó.</li>
 *   <li>PLATFORM: nền tảng đền + hoàn cước; ký quỹ còn giữ trả về tài xế.</li>
 *   <li>NONE (bác): không đền; ký quỹ còn giữ trả về tài xế.</li>
 * </ul>
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ParcelClaimDecidedEvent {
    private String claimId;
    private String claimCode;
    private String orderId;
    private String orderCode;
    private String businessUserId;
    /** DRIVER / PLATFORM / NONE. */
    private String liability;
    @Builder.Default
    private List<DriverPart> drivers = new ArrayList<>();

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class DriverPart {
        private String driverId;
        /** Tổng giá khai các kiện mất tài xế này cầm — số đền DN. */
        private BigDecimal declaredValue;
        /** Phần cước của các kiện đó — số hoàn DN (và trừ lại tài xế nếu lỗi tài xế). */
        private BigDecimal fareShare;
        /** Kiện thiếu ngay lúc giao: ký quỹ của chúng chưa nhả, còn giữ trên sổ. */
        private boolean escrowStillHeld;
    }
}
