package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.util.List;

/**
 * dispatcher-service giữ ký quỹ cho mọi đơn của một chuyến trong MỘT giao
 * dịch, ngay trước khi chấp nhận chuyến / đơn ghép (xem DriverEscrowLedger#holdBatch).
 * Cũng dùng để huỷ đúng các lần giữ đó (chỉ cần holdKey) khi nhận thất bại.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverEscrowHoldBatchDto {
    /** Id hồ sơ Fleet hoặc id người dùng IAM — payment-service tự chuẩn hoá. */
    private String driverId;
    private List<Hold> holds;

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class Hold {
        private String orderId;
        private String orderCode;
        private BigDecimal amount;
        /** ESCROW-HOLD:{manifestId}:{orderId} — trùng khoá order-service dùng sau driver.assigned. */
        private String holdKey;
    }
}
