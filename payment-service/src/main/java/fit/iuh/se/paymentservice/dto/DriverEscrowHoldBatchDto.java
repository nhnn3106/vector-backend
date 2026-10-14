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
 * Compensation requires operationId ownership; reservationId alone is not release authority.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverEscrowHoldBatchDto {
    /** Id hồ sơ Fleet hoặc id người dùng IAM — payment-service tự chuẩn hoá. */
    private String driverId;
    /** Durable Dispatcher acceptance attempt. Required for compensation. */
    private String operationId;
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
        /** Exact Payment ledger row when its receipt is known; omit after a lost hold response. */
        private Long reservationId;
    }
}
