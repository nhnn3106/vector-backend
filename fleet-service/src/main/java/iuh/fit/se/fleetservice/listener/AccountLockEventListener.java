package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.UserAccountLockChangedEvent;
import iuh.fit.se.fleetservice.service.DriverAccountLockService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

/**
 * iam-service phát user.account.lock_changed khi admin khoá / mở khoá tài khoản
 * (trang /admin/users). Xem DriverAccountLockService cho cách xử lý tài xế đang
 * rảnh / đang chạy chuyến.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AccountLockEventListener {

    private final DriverAccountLockService driverAccountLockService;

    @RabbitListener(queues = RabbitMQConfig.FLEET_USER_ACCOUNT_LOCK_CHANGED_QUEUE)
    public void handleAccountLockChanged(UserAccountLockChangedEvent event) {
        log.info("Received UserAccountLockChangedEvent (locked={}) for userId: {}",
                event != null && event.isLocked(), event != null ? event.getUserId() : null);
        try {
            DriverAccountLockService.Result result = driverAccountLockService.apply(event);
            log.info("Processed eventType=user.account.lock_changed userId={} result={}",
                    event.getUserId(), result);
        } catch (Exception e) {
            log.error("Failed to process UserAccountLockChangedEvent for userId {}: {}",
                    event != null ? event.getUserId() : null, e.getMessage());
            throw e;
        }
    }
}
