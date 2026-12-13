package fit.iuh.se.orderservice.service.claim;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Việc định kỳ của hồ sơ thiếu kiện:
 * <ul>
 *   <li>tự đóng hồ sơ quá hạn (người nhận báo mà DN không xác nhận trong 24 giờ →
 *       DISMISSED; cần bổ sung mà quá 72 giờ → REJECTED);</li>
 *   <li>áp lệnh khoá đang hoãn khi tài xế đã xong chuyến (Q10).</li>
 * </ul>
 * Hai việc chạy trong hai transaction riêng: việc này lỗi không chặn việc kia.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ClaimMaintenanceJob {

    private final ParcelClaimService claimService;
    private final ClaimSanctionService sanctionService;

    @Scheduled(fixedDelayString = "${claim.maintenance.delay-ms:60000}",
            initialDelayString = "${claim.maintenance.initial-delay-ms:30000}")
    public void run() {
        try {
            int closed = claimService.closeExpired();
            if (closed > 0) {
                log.info("[CLAIM] Tự đóng {} hồ sơ quá hạn.", closed);
            }
        } catch (Exception e) {
            log.warn("[CLAIM] Lỗi khi đóng hồ sơ quá hạn: {}", e.getMessage());
        }
        try {
            int applied = sanctionService.applyDue();
            if (applied > 0) {
                log.info("[CLAIM] Áp {} lệnh khoá đã hoãn.", applied);
            }
        } catch (Exception e) {
            log.warn("[CLAIM] Lỗi khi áp lệnh khoá đã hoãn: {}", e.getMessage());
        }
    }
}
