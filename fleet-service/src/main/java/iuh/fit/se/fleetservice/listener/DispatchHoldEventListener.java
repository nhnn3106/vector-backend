package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.Map;
import java.util.UUID;

/**
 * order-service phát driver.dispatch-hold khi admin chốt khoá tạm một tài xế đang
 * chạy chuyến (hồ sơ thiếu kiện, Q10): tài xế chạy nốt chuyến nhưng không nhận
 * chuyến mới / đơn ghép. Đang rảnh thì về OFFLINE ngay.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DispatchHoldEventListener {

    private final DriversRepository driversRepository;

    @RabbitListener(queues = RabbitMQConfig.FLEET_DRIVER_DISPATCH_HOLD_QUEUE)
    @Transactional
    public void handle(Map<String, Object> event) {
        UUID driverId;
        try {
            driverId = UUID.fromString(String.valueOf(event.get("driverId")));
        } catch (IllegalArgumentException e) {
            log.warn("driver.dispatch-hold thiếu driverId hợp lệ, bỏ qua: {}", event);
            return;
        }
        boolean hold = !Boolean.FALSE.equals(event.get("hold"));
        driversRepository.findById(driverId).ifPresentOrElse(driver -> apply(driver, hold, event.get("reason")),
                () -> log.warn("driver.dispatch-hold: không có tài xế {}", driverId));
    }

    private void apply(Drivers driver, boolean hold, Object reason) {
        if (hold) {
            if (driver.getDispatchHoldAt() == null && driver.getAccountLockedAt() == null) {
                driver.setDispatchHoldAt(LocalDateTime.now());
            }
            if (driver.getStatus() == DriverStatus.AVAILABLE) {
                driver.setStatus(DriverStatus.OFFLINE);
            }
        } else {
            driver.setDispatchHoldAt(null);
        }
        driversRepository.save(driver);
        log.info("Tài xế {}: chờ khoá = {} ({})", driver.getId(), hold, reason);
    }
}
