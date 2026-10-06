package fit.iuh.se.orderservice.dto.response;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/**
 * Phần "đối soát ví" của bảng kê, nhận nguyên từ payment-service
 * ({@code POST /api/v1/payments/internal/wallet-statements}) — payment-service
 * là nguồn duy nhất của sổ ví, order-service chỉ chuyển tiếp và gắn mã đơn.
 * Mốc thời gian là chuỗi ISO-8601 instant (có hậu tố Z).
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@JsonIgnoreProperties(ignoreUnknown = true)
public class WalletStatementSection {
    private String userId;
    private boolean walletFound;
    private String currency;
    private String periodStart;
    private String periodEnd;
    private String generatedAt;
    private Balances opening;
    private Balances closing;
    private Balances walletClosing;
    private Balances currentWallet;
    private Balances difference;
    private BigDecimal unrecordedAdjustments;
    private boolean balanced;
    private List<CategoryLine> categories;
    private List<Movement> movements;
    private Map<String, OrderLedger> orderLedger;

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    @JsonIgnoreProperties(ignoreUnknown = true)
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
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class CategoryLine {
        private String category;
        private int count;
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
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class Movement {
        private Long transactionId;
        private String category;
        private String at;
        private BigDecimal amount;
        private BigDecimal availableDelta;
        private BigDecimal heldDelta;
        private BigDecimal totalDelta;
        private String transactionType;
        private String status;
        private String orderId;
        /** Gắn ở order-service: mã đơn của orderId (nếu đơn thuộc doanh nghiệp này). */
        private String orderCode;
        private String description;
        private String referenceCode;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class OrderLedger {
        private BigDecimal held;
        private BigDecimal settled;
        private BigDecimal refunded;
        private BigDecimal codCredited;
        private BigDecimal returnFee;
        private BigDecimal failedDeliveryFee;
    }
}
