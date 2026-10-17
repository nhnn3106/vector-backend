package fit.iuh.se.orderservice.service.promotion;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * Xét phát voucher theo mốc sau khi đơn đã chốt DELIVERED (sau commit): lỗi ở
 * đây không được làm hỏng việc cập nhật trạng thái đơn. Sót thì job quét mỗi
 * giờ ({@link PromotionIssuer#scheduledSweep}) phát bù.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class PromotionDeliveredListener {

    private final PromotionIssuer issuer;

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void onDelivered(EnterpriseOrderDeliveredEvent event) {
        try {
            int issued = issuer.onOrderDelivered(event.enterpriseId(), event.ownerUserId());
            if (issued > 0) {
                log.info("Order {} reached a promotion milestone: {} voucher(s) issued to enterprise {}.",
                        event.orderId(), issued, event.enterpriseId());
            }
        } catch (Exception e) {
            log.error("Promotion issuance after order {} failed (hourly sweep will retry): {}",
                    event.orderId(), e.getMessage(), e);
        }
    }
}
