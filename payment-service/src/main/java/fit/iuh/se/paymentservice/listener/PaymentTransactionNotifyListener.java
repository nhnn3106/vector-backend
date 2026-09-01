package fit.iuh.se.paymentservice.listener;

import fit.iuh.se.paymentservice.config.RabbitMQConfig;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import jakarta.persistence.PostPersist;
import jakarta.persistence.PostUpdate;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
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
            TransactionType.GROSS_EARNING,
            TransactionType.ADVANCE_T0_DISBURSEMENT,
            TransactionType.MARGIN_LOAN_DISBURSEMENT,
            TransactionType.NET_PAYOUT,
            TransactionType.REFUND,
            TransactionType.DRIVER_ESCROW_REFUND,
            TransactionType.SHIPPING_FEE_PAYOUT,
            TransactionType.COD_COLLECTED
    );

    private static RabbitTemplate rabbitTemplate;

    public PaymentTransactionNotifyListener(RabbitTemplate rabbitTemplate) {
        PaymentTransactionNotifyListener.rabbitTemplate = rabbitTemplate;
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
        TransactionStatus status = tx.getStatus();
        // PENDING nghia la tien chua thuc su di/den dau ca (vd lenh rut vua tao,
        // escrow vua giu) — cho toi khi co trang thai cuoi cung moi bao cho nguoi dung.
        if (status == null || status == TransactionStatus.PENDING || rabbitTemplate == null) {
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

            String title = isTerminal ? "Giao dịch bị huỷ" : (isCredit ? "Ví được cộng tiền" : "Ví bị trừ tiền");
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

            rabbitTemplate.convertAndSend(RabbitMQConfig.VECTOR_EVENTS_EXCHANGE, ROUTING_KEY, event);
        } catch (Exception e) {
            log.warn("Không thể phát sự kiện {} cho giao dịch {}: {}", ROUTING_KEY, tx.getId(), e.getMessage());
        }
    }

    private String formatVnd(BigDecimal amount) {
        if (amount == null) {
            return "0 đ";
        }
        return VND_FORMAT.format(amount.longValue()) + " đ";
    }
}
