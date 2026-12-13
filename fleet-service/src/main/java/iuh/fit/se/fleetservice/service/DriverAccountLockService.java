package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.event.UserAccountLockChangedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.Optional;

/**
 * Áp lệnh khoá / mở khoá tài khoản từ iam-service (user.account.lock_changed) lên
 * hồ sơ tài xế của fleet.
 *
 * <ul>
 *   <li>Khoá khi đang rảnh (AVAILABLE): chuyển OFFLINE ngay - dispatcher chỉ mời
 *       tài xế AVAILABLE nên hết nhận chuyến mới.</li>
 *   <li>Khoá khi đang chạy chuyến (BUSY): KHÔNG huỷ chuyến dở; giữ BUSY, gắn cờ
 *       accountLockedAt (dispatcher bỏ qua khi tìm tài xế cho đơn ghép) và ghi log
 *       cảnh báo. Xong chuyến dispatcher trả AVAILABLE thì updateStatus đưa về
 *       OFFLINE. Tài xế đã bị đăng xuất nên điều phối viên phải tự liên hệ xử lý
 *       chuyến dở (sự cố mất kết nối sẽ được ghi nhận cho tài xế bị khoá).</li>
 *   <li>Mở khoá: chỉ gỡ cờ, không tự bật AVAILABLE - tài xế tự bật lại trên app.</li>
 * </ul>
 * Tài khoản không phải tài xế (doanh nghiệp, admin) không có hồ sơ ở đây và bị bỏ qua.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DriverAccountLockService {

    public enum Result {
        LOCKED,
        LOCKED_ON_ACTIVE_TRIP,
        UNLOCKED,
        IGNORED_NOT_A_DRIVER,
        IGNORED_DUPLICATE
    }

    private final DriversRepository driversRepository;

    @Transactional
    public Result apply(UserAccountLockChangedEvent event) {
        if (event == null || event.getUserId() == null) {
            throw new IllegalArgumentException("user.account.lock_changed requires userId.");
        }
        Optional<Drivers> found = driversRepository.findByUserId(event.getUserId());
        if (found.isEmpty()) {
            return Result.IGNORED_NOT_A_DRIVER;
        }
        Drivers driver = found.get();

        if (!event.isLocked()) {
            if (driver.getAccountLockedAt() == null) {
                return Result.IGNORED_DUPLICATE;
            }
            driver.setAccountLockedAt(null);
            driversRepository.save(driver);
            return Result.UNLOCKED;
        }

        if (driver.getAccountLockedAt() != null) {
            if (driver.getDispatchHoldAt() != null) {
                driver.setDispatchHoldAt(null);
                driversRepository.save(driver);
            }
            return Result.IGNORED_DUPLICATE;
        }
        driver.setAccountLockedAt(LocalDateTime.now());
        // Lệnh khoá thật đã tới: cờ chờ khoá hết vai trò.
        driver.setDispatchHoldAt(null);
        Result result = Result.LOCKED;
        if (driver.getStatus() == DriverStatus.AVAILABLE) {
            driver.setStatus(DriverStatus.OFFLINE);
        } else if (driver.getStatus() == DriverStatus.BUSY) {
            result = Result.LOCKED_ON_ACTIVE_TRIP;
            log.warn("Driver {} (user {}) was locked by an administrator while BUSY on an active trip — "
                            + "trip is NOT cancelled automatically; no new/add-on offers. Reason: {}",
                    driver.getId(), event.getUserId(), event.getReason());
        }
        driversRepository.save(driver);
        return result;
    }
}
