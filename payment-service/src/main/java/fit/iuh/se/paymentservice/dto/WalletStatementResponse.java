package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/**
 * Phần "đối soát ví" của bảng kê đối soát doanh nghiệp — xem
 * {@link fit.iuh.se.paymentservice.service.WalletStatementCalculator} về cách
 * quy từng bút toán ra biến động số dư. Mốc thời gian là chuỗi ISO-8601
 * instant (có hậu tố Z).
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WalletStatementResponse {
    private String userId;
    /** false = doanh nghiệp chưa từng có ví (mọi số bằng 0); không tự tạo ví khi chỉ đọc. */
    private boolean walletFound;
    private String currency;
    private String periodStart;
    private String periodEnd;
    private String generatedAt;

    /** Số dư đầu kỳ, cộng dồn sổ từ bút toán đầu tiên. */
    private Balances opening;
    /** Đầu kỳ + phát sinh trong kỳ. */
    private Balances closing;
    /** Cuối kỳ tính lùi từ số dư ví thật hiện tại. */
    private Balances walletClosing;
    /** Số dư ví thật lúc lập bảng kê. */
    private Balances currentWallet;
    /** walletClosing − closing; khác 0 là sổ không giải thích được số dư. */
    private Balances difference;
    /** Tổng biến động không có chứng từ phát hiện trong kỳ (ngăn khả dụng). */
    private BigDecimal unrecordedAdjustments;
    /** Khớp: chênh lệch bằng 0 và không có biến động không chứng từ trong kỳ. */
    private boolean balanced;

    private List<CategoryLine> categories;
    private List<Movement> movements;
    /** orderId → tổng sổ theo đơn (mọi thời điểm), chỉ cho các đơn được hỏi. */
    private Map<String, OrderLedger> orderLedger;

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class Balances {
        private BigDecimal available;
        private BigDecimal held;
        private BigDecimal total;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class CategoryLine {
        private String category;
        private int count;
        /** Tổng số tiền (luôn dương) của các biến động thuộc nhóm. */
        private BigDecimal amount;
        private BigDecimal availableDelta;
        private BigDecimal heldDelta;
        private BigDecimal totalDelta;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class Movement {
        private Long transactionId;
        private String category;
        /** Thời điểm biến động có hiệu lực (có thể khác createdAt — xem calculator). */
        private String at;
        private BigDecimal amount;
        private BigDecimal availableDelta;
        private BigDecimal heldDelta;
        private BigDecimal totalDelta;
        private String transactionType;
        private String status;
        private String orderId;
        private String description;
        private String referenceCode;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class OrderLedger {
        /** Phí ship đã giữ lúc tạo đơn trả trước. */
        private BigDecimal held;
        /** Phí ship đã tất toán (thực trừ). */
        private BigDecimal settled;
        /** Phí ship hoàn lại. */
        private BigDecimal refunded;
        /** Tiền thu hộ đã ghi có vào ví. */
        private BigDecimal codCredited;
        private BigDecimal returnFee;
        /** Cước đơn COD giao không thành công, thu từ ví. */
        private BigDecimal failedDeliveryFee;
    }
}
