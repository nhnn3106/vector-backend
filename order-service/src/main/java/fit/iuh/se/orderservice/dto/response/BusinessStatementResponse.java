package fit.iuh.se.orderservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * Bảng kê đối soát của một doanh nghiệp cho một kỳ (mặc định một tháng dương
 * lịch, giờ Việt Nam). Đây là chứng từ đối soát nội bộ giữa Vector và doanh
 * nghiệp, KHÔNG phải hoá đơn GTGT.
 *
 * <p>Đơn được đưa vào kỳ theo <b>ngày chốt</b>: lúc giao xong ({@code deliveredAt})
 * với đơn đã giao / giao một phần đã chốt, lúc cập nhật cuối ({@code updatedAt})
 * với đơn hoàn hoặc huỷ — cùng mốc mà xét hạng doanh nghiệp đang dùng. Đơn
 * còn đang chạy không có trong bảng kê; chúng vào bảng kê của kỳ chúng chốt.
 *
 * <p>Mốc thời gian là chuỗi ISO-8601 instant (có hậu tố Z).
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class BusinessStatementResponse {
    /** Số bảng kê suy ra từ kỳ + chủ doanh nghiệp, lập lại cùng kỳ ra cùng số. */
    private String statementNumber;
    private UUID customerId;
    /** Ngày đầu kỳ (gồm), theo lịch Việt Nam. */
    private LocalDate fromDate;
    /** Ngày cuối kỳ (gồm), theo lịch Việt Nam. */
    private LocalDate toDate;
    private String timeZone;
    private String periodStart;
    private String periodEnd;
    private String generatedAt;
    /** false = kỳ chưa kết thúc lúc lập, số cuối kỳ là số tại thời điểm lập. */
    private boolean periodClosed;
    /** Mốc đưa đơn vào kỳ — luôn FINALIZED_AT (xem javadoc lớp). */
    private String dateBasis;
    private String currency;

    private List<OrderLine> orders;
    private OrderTotals orderTotals;
    private InProgressSummary inProgress;
    private WalletStatementSection wallet;
    /** Đối chiếu tổng sổ theo đơn trong bảng kê với phát sinh ví trong kỳ (chỉ để tham khảo). */
    private List<CrossCheckLine> crossCheck;
    /** Mã cảnh báo cấp bảng kê: WALLET_NOT_BALANCED, ORDER_FLAGS, PERIOD_OPEN. */
    private List<String> warnings;

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class OrderLine {
        private UUID orderId;
        private String orderCode;
        private String createdAt;
        /** Ngày chốt — mốc đưa đơn vào kỳ. */
        private String finalizedAt;
        private String status;
        private String serviceType;
        /** PREPAID | COD. */
        private String paymentMethod;
        private String paymentStatus;
        private String pickupDistrict;
        private String dropoffDistrict;
        private int units;

        /** Cước cơ bản (mở cửa + theo km, đã nhân hệ số dịch vụ); null khi không còn báo giá gốc để tách. */
        private BigDecimal baseFare;
        private BigDecimal peakSurcharge;
        private BigDecimal rainSurcharge;
        private BigDecimal demandSurcharge;
        /** Cước theo bảng giá trước ưu đãi (= cước cơ bản + phụ phí). */
        private BigDecimal listPrice;
        private BigDecimal tierDiscount;
        private BigDecimal voucherDiscount;
        private String voucherCode;
        /** Cước sau ưu đãi. */
        private BigDecimal shippingFee;
        /** Phần cước của các kiện huỷ trước khi lên xe — không tính phí. */
        private BigDecimal cancelledBeforePickupShare;
        /** BUSINESS_WALLET | RECIPIENT | NONE (đơn huỷ). */
        private String shippingFeePayer;
        /** Phí ship người nhận đã trả cho tài xế (đơn COD). */
        private BigDecimal recipientPaidShippingFee;

        // ── Theo sổ ví (payment-service, mọi thời điểm của đơn) ──
        private BigDecimal prepaidHeld;
        private BigDecimal prepaidSettled;
        private BigDecimal prepaidRefunded;
        private BigDecimal failedDeliveryFee;
        private BigDecimal returnFee;
        /** prepaidSettled + failedDeliveryFee + returnFee: tổng đã trừ ví cho đơn. */
        private BigDecimal walletCharged;
        /** Tiền giữ chưa tất toán/hoàn: prepaidHeld − prepaidSettled − prepaidRefunded. */
        private BigDecimal stillHeld;

        // ── COD ──
        /** Tiền hàng thu hộ của các kiện đã giao (= giá trị khai báo). */
        private BigDecimal codCollected;
        private BigDecimal codCredited;

        /** Mã bất thường: PREPAID_STILL_HELD, PREPAID_SETTLEMENT_MISMATCH, COD_CREDIT_MISMATCH, RETURN_FEE_MISSING. */
        private List<String> flags;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class OrderTotals {
        private int orders;
        private int delivered;
        private int partiallyDelivered;
        private int returned;
        private int canceled;
        private int flaggedOrders;

        /** Các tổng cước dưới đây không tính đơn huỷ. */
        private BigDecimal baseFare;
        private BigDecimal peakSurcharge;
        private BigDecimal rainSurcharge;
        private BigDecimal demandSurcharge;
        private BigDecimal listPrice;
        private BigDecimal tierDiscount;
        private BigDecimal voucherDiscount;
        private BigDecimal shippingFee;
        private BigDecimal recipientPaidShippingFee;

        private BigDecimal prepaidSettled;
        private BigDecimal prepaidRefunded;
        private BigDecimal failedDeliveryFee;
        private BigDecimal returnFee;
        private BigDecimal walletCharged;
        private BigDecimal stillHeld;
        private BigDecimal codCollected;
        private BigDecimal codCredited;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class InProgressSummary {
        /** Đơn tạo trước cuối kỳ nhưng chưa chốt lúc lập bảng kê. */
        private long orders;
        /** Phí ship trả trước đang giữ cho các đơn đó. */
        private BigDecimal prepaidAmount;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class CrossCheckLine {
        /** FEE_SETTLED | FEE_REFUND | COD_CREDIT | RETURN_FEE | FAILED_DELIVERY_FEE. */
        private String category;
        /** Tổng sổ ví theo đơn của các đơn trong bảng kê. */
        private BigDecimal fromOrders;
        /** Phát sinh cùng loại trên ví trong kỳ. */
        private BigDecimal fromWallet;
        private BigDecimal difference;
    }
}
