package fit.iuh.se.orderservice.service.feepolicy;

import fit.iuh.se.orderservice.service.PricingChangeNotificationService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Mỗi phút (và ngay sau khi admin hẹn / huỷ): ghi APPLIED cho lịch đã tới giờ,
 * rồi gửi thông báo các mốc còn nợ. Gửi xong mới đánh dấu, nên lỗi (iam / fleet
 * tạm chết) thì lần sau gửi lại; bên nhận chống trùng theo broadcastId.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class FeePolicyNoticeJob {

    private final FeePolicyService feePolicyService;
    private final PricingChangeNotificationService notificationService;
    private final ReentrantLock running = new ReentrantLock();

    @Scheduled(fixedDelayString = "${fee-policy.job-delay-ms:60000}", initialDelayString = "${fee-policy.job-initial-delay-ms:20000}")
    public void scheduledRun() {
        runOnce();
    }

    /** Chạy sớm (sau khi giao dịch hẹn / huỷ đã commit). */
    public void trigger() {
        CompletableFuture.runAsync(this::runOnce);
    }

    public int runOnce() {
        if (!running.tryLock()) {
            return 0;
        }
        try {
            feePolicyService.applyDue();
            int sent = 0;
            for (FeePolicyService.NoticeTask task : feePolicyService.pendingNotices()) {
                try {
                    notificationService.notifyFeePolicy(task.schedule(), task.stage());
                } catch (Exception error) {
                    log.warn("[FEE-POLICY] Gửi thông báo {} của lịch {} lỗi, sẽ thử lại: {}",
                            task.stage(), task.schedule().id(), error.getMessage());
                    break;
                }
                feePolicyService.markNotified(task.schedule().id(), task.stage());
                sent++;
            }
            return sent;
        } catch (Exception error) {
            log.error("[FEE-POLICY] Lượt job chính sách phí lỗi: {}", error.getMessage(), error);
            return 0;
        } finally {
            running.unlock();
        }
    }
}
