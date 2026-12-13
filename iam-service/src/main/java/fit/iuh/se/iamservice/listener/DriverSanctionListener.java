package fit.iuh.se.iamservice.listener;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.request.AdminAccountLockRequest;
import fit.iuh.se.iamservice.service.AdminUserService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;
import java.util.UUID;

/**
 * Lệnh khoá tài xế từ hồ sơ thiếu kiện (order-service, driver.sanction.apply).
 * Khoá bằng đúng luồng khoá của admin, nhân danh admin đã chốt hồ sơ: đăng xuất
 * mọi thiết bị, ghi audit, phát user.account.lock_changed cho fleet.
 * order-service chỉ gửi khi tài xế đã xong chuyến (khoá tạm) hoặc ngay (khoá hẳn).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DriverSanctionListener {

    private final AdminUserService adminUserService;

    @RabbitListener(queues = RabbitMQConfig.IAM_DRIVER_SANCTION_QUEUE)
    public void handle(Map<String, Object> event) {
        UUID userId = uuid(event.get("userId"));
        UUID adminId = uuid(event.get("adminId"));
        if (userId == null || adminId == null) {
            log.warn("driver.sanction.apply thiếu userId/adminId, bỏ qua: {}", event);
            return;
        }
        Object daysValue = event.get("durationDays");
        Integer days = daysValue instanceof Number number ? number.intValue() : null;
        String reason = event.get("reason") != null ? event.get("reason").toString() : "Xử lý theo hồ sơ khiếu nại";
        try {
            adminUserService.lockUser(userId, AdminAccountLockRequest.builder()
                    .reason(reason.length() > 500 ? reason.substring(0, 500) : reason)
                    .durationDays(days)
                    .build(), adminId);
            log.info("Khoá tài xế {} theo hồ sơ {} ({} ngày).", userId, event.get("claimCode"), days == null ? "vĩnh viễn" : days);
        } catch (ResponseStatusException e) {
            if (e.getStatusCode() == HttpStatus.CONFLICT || e.getStatusCode() == HttpStatus.NOT_FOUND
                    || e.getStatusCode() == HttpStatus.FORBIDDEN || e.getStatusCode() == HttpStatus.BAD_REQUEST) {
                // Đã bị khoá sẵn / không còn tài khoản: không có gì để làm, không gửi lại.
                log.warn("Bỏ qua lệnh khoá tài xế {} theo hồ sơ {}: {}", userId, event.get("claimCode"), e.getReason());
                return;
            }
            throw e;
        }
    }

    private static UUID uuid(Object value) {
        try {
            return value == null ? null : UUID.fromString(value.toString());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
