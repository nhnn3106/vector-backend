package fit.iuh.se.paymentservice.listener;

import fit.iuh.se.paymentservice.config.RabbitMQConfig;
import fit.iuh.se.paymentservice.outbox.OutboxWriter;
import org.springframework.beans.factory.ObjectProvider;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import jakarta.persistence.PostPersist;
import jakarta.persistence.PostUpdate;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.text.NumberFormat;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * JPA entity listener gan tren {@link PaymentTransaction}: moi lan mot but toan
 * duoc tao/cap nhat toi trang thai cuoi cung (khong con PENDING), phat mot su
 * kien "wallet.transaction.recorded" len exchange {@code vector.events} de
 * notification-service day push notification cho tai xe/khach hang, ke ca khi
 * ho da tat app.
 *
 * Hibernate tu khoi tao entity listener (khong phai Spring bean) nen khong the
 * @Autowired truc tiep — dung 1 static holder duoc Spring gan luc khoi dong.
 */
@Slf4j
@Component
public class PaymentTransactionNotifyListener {

    private static final String ROUTING_KEY = "wallet.transaction.recorded";
    private static final NumberFormat VND_FORMAT = NumberFormat.getInstance(new Locale("vi", "VN"));

    /** Cac loai but toan lam tang tien "thuc su" nhan duoc, dung de chon dau +/-. */
    private static final Set<TransactionType> CREDIT_TYPES = EnumSet.of(
            TransactionType.DEPOSIT,
            TransactionType.COLLATERAL_DEPOSIT,
            TransactionType.GROSS_EARNING,
            TransactionType.ADVANCE_T0_DISBURSEMENT,
            TransactionType.MARGIN_LOAN_DISBURSEMENT,
            TransactionType.NET_PAYOUT,
            TransactionType.REFUND,
            TransactionType.DRIVER_ESCROW_REFUND,
            TransactionType.SHIPPING_FEE_PAYOUT,
            TransactionType.COD_REMITTANCE_TO_BUSINESS,
            TransactionType.PARCEL_CLAIM_COMPENSATION,
            TransactionType.PARCEL_CLAIM_FARE_REFUND
    );

    /**
     * But toan tao ra o trang thai PENDING nhung tien DA roi khoi so du kha
     * dung ngay luc do va se khong bao gio duoc cap nhat sang trang thai cuoi
     * cung — DRIVER_ESCROW_HOLD chi duoc "dong lai" bang mot but toan
     * DRIVER_ESCROW_REFUND rieng (xem WalletService#refundDriverEscrow).
     *
     * Bo qua chung nhu moi PENDING khac se khien tai xe khong bao gio nhan
     * duoc thong bao giu ky quy, va so du tren app chi cap nhat o vong poll 20s
     * thay vi ngay sau khi nhan don.
     */
    private static final Set<TransactionType> NOTIFY_WHILE_PENDING = EnumSet.of(
            TransactionType.DRIVER_ESCROW_HOLD
    );

    // ObjectProvider (lấy lúc dùng): Hibernate dựng entity listener trong lúc tạo
    // EntityManagerFactory, còn OutboxWriter cần transaction manager dựng từ chính EMF đó.
    private static ObjectProvider<OutboxWriter> outbox;

    public PaymentTransactionNotifyListener(ObjectProvider<OutboxWriter> outbox) {
        PaymentTransactionNotifyListener.outbox = outbox;
    }

    @PostPersist
    public void onCreated(PaymentTransaction tx) {
        publish(tx);
    }

    @PostUpdate
    public void onUpdated(PaymentTransaction tx) {
        publish(tx);
    }

    private void publish(PaymentTransaction tx) {
        // Durable C3 fencing entries move no money and must not notify the driver.
        if ("ESCROW_ACCEPTANCE_OPERATION".equals(tx.getReferenceType())) return;
        TransactionStatus status = tx.getStatus();
        if (status == null || outbox == null) {
            return;
        }
        // PENDING thuong nghia la tien chua thuc su di/den dau ca (vd lenh rut
        // vua tao) — cho toi khi co trang thai cuoi cung moi bao cho nguoi dung.
        // Tru cac loai trong NOTIFY_WHILE_PENDING: tien da tru that roi.
        if (status == TransactionStatus.PENDING && !NOTIFY_WHILE_PENDING.contains(tx.getTransactionType())) {
            return;
        }
        // NEEDS_REVIEW gắn vào ví hệ thống dùng chung (không phải ví người
        // chuyển tiền thật), báo push cho "chủ ví" đó vô nghĩa — chỉ để lại
        // dấu vết trong payment_transactions cho ops tra soát.
        if (status == TransactionStatus.NEEDS_REVIEW) {
            return;
        }
        if (tx.getWallet() == null || tx.getWallet().getUserId() == null) {
            return;
        }

        try {
            boolean isTerminal = status == TransactionStatus.CANCELLED || status == TransactionStatus.FAILED;
            boolean isCredit = !isTerminal && CREDIT_TYPES.contains(tx.getTransactionType());
            String amountText = formatVnd(tx.getAmount());
            String desc = tx.getDescription() != null ? tx.getDescription() : tx.getTransactionType().name();

            String title = isTerminal ? "Giao dịch bị huỷ" : titleFor(tx.getTransactionType(), status);
            String body = isTerminal ? desc : ((isCredit ? "+" : "-") + amountText + " — " + desc);

            Map<String, Object> event = new HashMap<>();
            event.put("userId", tx.getWallet().getUserId());
            event.put("transactionId", tx.getId());
            event.put("transactionType", tx.getTransactionType().name());
            event.put("status", status.name());
            event.put("amount", tx.getAmount());
            event.put("isCredit", isCredit);
            event.put("title", title);
            event.put("body", body);

            // Ghi outbox ngay trong flush của transaction đang lưu bút toán: rollback thì
            // không còn thông báo "ma" cho giao dịch không tồn tại.
            outbox.getObject().enqueue("Wallet:" + tx.getWallet().getUserId(), "WalletTransactionRecorded",
                    RabbitMQConfig.VECTOR_EVENTS_EXCHANGE, ROUTING_KEY, event);
        } catch (Exception e) {
            log.warn("Không thể phát sự kiện {} cho giao dịch {}: {}", ROUTING_KEY, tx.getId(), e.getMessage());
        }
    }

    /**
     * Tiêu đề riêng cho từng loại bút toán thay vì chỉ 2 câu chung chung
     * "Ví được cộng tiền"/"Ví bị trừ tiền" — người nhận thấy ngay đây là loại
     * giao dịch gì trước cả khi mở app đọc phần nội dung chi tiết (desc).
     */
    private String titleFor(TransactionType type, TransactionStatus status) {
        return switch (type) {
            case DEPOSIT -> "Nạp tiền thành công";
            case COLLATERAL_DEPOSIT -> "Nạp ký quỹ thành công";
            case COLLATERAL_REFUND -> status == TransactionStatus.SUCCESS ? "Đã hoàn ký quỹ" : "Yêu cầu hoàn ký quỹ";
            case WITHDRAWAL -> status == TransactionStatus.SUCCESS ? "Rút tiền thành công" : "Yêu cầu rút tiền";
            // Bút toán giữ tiền lúc tạo đơn là PENDING, không phát thông báo
            // (xem publish()); chỉ lúc tất toán (SUCCESS) mới tới đây.
            case PAYMENT -> "Đã thanh toán phí ship";
            case REFUND -> "Đã hoàn tiền phí ship";
            case DRIVER_ESCROW_HOLD -> "Đã giữ ký quỹ tiền hàng";
            case DRIVER_ESCROW_REFUND -> "Đã hoàn ký quỹ tiền hàng";
            case DRIVER_ESCROW_REMITTED -> "Đã chuyển tiền hàng thu hộ cho doanh nghiệp";
            case COD_REMITTANCE_TO_BUSINESS -> "Đã nhận tiền hàng thu hộ";
            case GROSS_EARNING -> "Cước chuyến đã ghi nhận";
            case PLATFORM_FEE_DEDUCTION -> "Đã trừ phí nền tảng";
            case MARGIN_LOAN_DISBURSEMENT -> "Đã giải ngân vay ký quỹ";
            case MARGIN_LOAN_REPAYMENT -> "Đã trừ nợ vay ký quỹ";
            case NET_PAYOUT -> "Đã ghi nhận thực nhận";
            case ADVANCE_T0_DISBURSEMENT -> "Đã ứng tiền cước T+0";
            case SHIPPING_FEE_PAYOUT -> "Đã nhận phí vận chuyển";
            case SHIPPING_FEE_CHARGE -> "Đã trừ cước đơn giao không thành công";
            case RETURN_FEE_CHARGE -> "Đã trừ phí hoàn hàng";
            case HANDOFF_FARE_TRANSFER -> "Đã chuyển phần cước cho tài xế bàn giao";
            // Lịch sử — không code nào còn tạo 3 loại này (xem TransactionType).
            case COD_COLLECTED -> "Đã ghi nhận thu hộ tiền hàng";
            case COD_SETTLEMENT -> "Đã quyết toán tiền thu hộ";
            case OVERDUE_COD_DEDUCTION -> "Đã trừ nợ COD từ cước chuyến";
            // Không thực sự phát ra (status NEEDS_REVIEW bị chặn ở publish()
            // trước khi chạm titleFor) — vẫn cần case vì switch cạn kiệt theo enum.
            case UNMATCHED_SEPAY_TRANSFER -> "Giao dịch cần tra soát";
            case PARCEL_CLAIM_COMPENSATION -> "Đã nhận tiền đền kiện mất";
            case PARCEL_CLAIM_FARE_REFUND -> "Đã hoàn cước kiện mất";
            case PARCEL_CLAIM_DEDUCTION -> "Đã trừ tiền đền kiện mất";
            case PARCEL_CLAIM_FARE_CLAWBACK -> "Đã trừ lại cước kiện mất";
            case DRIVER_ESCROW_CLAIM_CONSUMED -> "Ký quỹ đã dùng đền kiện mất";
        };
    }

    private String formatVnd(BigDecimal amount) {
        if (amount == null) {
            return "0 đ";
        }
        return VND_FORMAT.format(amount.longValue()) + " đ";
    }
}
