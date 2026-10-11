package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;

import java.math.BigDecimal;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Tình trạng tiền giữ phí ship đơn trả trước, suy từ sổ của MỘT ví.
 *
 * Giữ tiền ghi dòng PAYMENT PENDING; tất toán ghi thêm PAYMENT SUCCESS, hoàn
 * ghi thêm REFUND SUCCESS — cùng orderId. Dòng giữ gốc không bao giờ đổi trạng
 * thái (bảng kê {@link WalletStatementCalculator} dựa vào nó), nên phần còn giữ
 * của một đơn = tổng giữ − tổng đã tất toán/hoàn.
 */
public final class PrepaidHoldStates {
    public static final String HELD = "HELD";
    public static final String SETTLED = "SETTLED";
    public static final String REFUNDED = "REFUNDED";

    private PrepaidHoldStates() {
    }

    public static boolean isHold(PaymentTransaction tx) {
        return tx.getTransactionType() == TransactionType.PAYMENT && tx.getStatus() == TransactionStatus.PENDING;
    }

    /** Điền {@code holdState} cho mọi dòng giữ trong danh sách (sổ của một ví). */
    public static List<PaymentTransaction> annotate(List<PaymentTransaction> transactions) {
        Map<String, Totals> byOrder = new HashMap<>();
        for (PaymentTransaction tx : transactions) {
            if (tx.getOrderId() == null || tx.getStatus() == null || tx.getTransactionType() == null) {
                continue;
            }
            Totals totals = byOrder.computeIfAbsent(tx.getOrderId(), id -> new Totals());
            BigDecimal amount = tx.getAmount() != null ? tx.getAmount() : BigDecimal.ZERO;
            if (isHold(tx)) {
                totals.held = totals.held.add(amount);
            } else if (tx.getStatus() == TransactionStatus.SUCCESS
                    && tx.getTransactionType() == TransactionType.PAYMENT) {
                totals.settled = totals.settled.add(amount);
            } else if (tx.getStatus() == TransactionStatus.SUCCESS
                    && tx.getTransactionType() == TransactionType.REFUND) {
                totals.refunded = totals.refunded.add(amount);
            }
        }
        for (PaymentTransaction tx : transactions) {
            if (!isHold(tx)) {
                continue;
            }
            Totals totals = tx.getOrderId() != null ? byOrder.get(tx.getOrderId()) : null;
            tx.setHoldState(totals != null ? totals.state() : HELD);
        }
        return transactions;
    }

    private static final class Totals {
        private BigDecimal held = BigDecimal.ZERO;
        private BigDecimal settled = BigDecimal.ZERO;
        private BigDecimal refunded = BigDecimal.ZERO;

        String state() {
            if (settled.add(refunded).compareTo(held) < 0) {
                return HELD;
            }
            // Giao thất bại / huỷ một phần: có cả tất toán lẫn hoàn — doanh nghiệp
            // đã bị thu cước, ghi là đã tất toán.
            return settled.signum() > 0 ? SETTLED : REFUNDED;
        }
    }
}
