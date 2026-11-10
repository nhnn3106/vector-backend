package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent;
import fit.iuh.se.iamservice.dto.event.KycReviewedEvent;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Theo dõi hạn GPLX và giấy đăng kiểm của tài xế đã được duyệt KYC.
 *
 * <ul>
 *   <li>Còn ≤ 30 / 7 / 1 ngày: báo tài xế (chuông + push) một lần cho mỗi mốc.</li>
 *   <li>Đã quá hạn: thu hồi KYC như khi admin từ chối — fleet chuyển tài xế đang
 *   rảnh sang OFFLINE, tài xế đang chạy chuyến được chạy nốt, và không bật nhận
 *   chuyến lại được cho tới khi nộp giấy tờ mới và được duyệt lại.</li>
 * </ul>
 *
 * Chạy mỗi sáng; chạy lại trong ngày không gửi trùng vì broadcastId gắn với
 * giấy tờ + ngày hết hạn + mốc báo, còn tài xế đã bị thu hồi thì không còn
 * APPROVED để bị xét lần nữa.
 */
@Slf4j
@Service
public class DriverDocumentExpiryMonitor {

    static final List<Integer> WARNING_STAGES_DAYS = List.of(1, 7, 30);
    static final String NOTIFICATION_TYPE = "DRIVER_DOCUMENT_EXPIRY";

    public record CheckResult(int checked, int warned, int revoked) {
    }

    enum DocumentKind {
        LICENSE("Giấy phép lái xe", "GPLX"),
        INSPECTION("Giấy đăng kiểm", "giấy đăng kiểm");

        final String title;
        final String inSentence;

        DocumentKind(String title, String inSentence) {
            this.title = title;
            this.inSentence = inSentence;
        }
    }

    private record DocumentDeadline(DocumentKind kind, LocalDate expiryDate) {
    }

    private final DriverRepository driverRepository;
    private final DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    private final UserEventPublisherService userEventPublisher;
    private final TransactionTemplate transactionTemplate;

    public DriverDocumentExpiryMonitor(DriverRepository driverRepository,
                                       DriverVehicleDocumentRepository driverVehicleDocumentRepository,
                                       UserEventPublisherService userEventPublisher,
                                       PlatformTransactionManager transactionManager) {
        this.driverRepository = driverRepository;
        this.driverVehicleDocumentRepository = driverVehicleDocumentRepository;
        this.userEventPublisher = userEventPublisher;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
    }

    @Scheduled(cron = "${app.driver-document-expiry.cron:0 0 7 * * *}", zone = "Asia/Ho_Chi_Minh")
    public void scheduledCheck() {
        CheckResult result = checkAll(DocumentExpiry.today());
        log.info("Driver document expiry check: {}", result);
    }

    public CheckResult checkAll(LocalDate today) {
        List<UUID> driverIds = driverRepository.findIdsByVerifyStatus(VerifyStatus.APPROVED);
        int warned = 0;
        int revoked = 0;
        for (UUID driverId : driverIds) {
            try {
                // Mỗi tài xế một transaction: một hồ sơ lỗi không chặn cả lượt kiểm.
                Outcome outcome = transactionTemplate.execute(status -> checkDriver(driverId, today));
                if (outcome == Outcome.WARNED) warned++;
                if (outcome == Outcome.REVOKED) revoked++;
            } catch (Exception e) {
                log.error("Document expiry check failed for driver {}: {}", driverId, e.getMessage(), e);
            }
        }
        return new CheckResult(driverIds.size(), warned, revoked);
    }

    enum Outcome { NONE, WARNED, REVOKED }

    private Outcome checkDriver(UUID driverId, LocalDate today) {
        Driver driver = driverRepository.findById(driverId).orElse(null);
        if (driver == null || driver.getVerifyStatus() != VerifyStatus.APPROVED) {
            return Outcome.NONE;
        }
        List<DocumentDeadline> deadlines = new ArrayList<>();
        DocumentExpiry.dateOf(driver.getLicenseExpiryDate())
                .ifPresent(date -> deadlines.add(new DocumentDeadline(DocumentKind.LICENSE, date)));
        driverVehicleDocumentRepository.findByDriverId(driver.getId())
                .map(DriverVehicleDocument::getVehicleInspectionExpiryDate)
                .flatMap(DocumentExpiry::dateOf)
                .ifPresent(date -> deadlines.add(new DocumentDeadline(DocumentKind.INSPECTION, date)));

        List<DocumentDeadline> expired = deadlines.stream()
                .filter(deadline -> DocumentExpiry.isExpired(deadline.expiryDate(), today))
                .toList();
        if (!expired.isEmpty()) {
            revoke(driver, expired);
            return Outcome.REVOKED;
        }

        boolean warned = false;
        for (DocumentDeadline deadline : deadlines) {
            long daysLeft = DocumentExpiry.daysLeft(deadline.expiryDate(), today);
            Integer stage = WARNING_STAGES_DAYS.stream().filter(days -> daysLeft <= days).findFirst().orElse(null);
            if (stage != null) {
                warn(driver, deadline, daysLeft, stage);
                warned = true;
            }
        }
        return warned ? Outcome.WARNED : Outcome.NONE;
    }

    private void warn(Driver driver, DocumentDeadline deadline, long daysLeft, int stage) {
        String expiry = DocumentExpiry.format(deadline.expiryDate());
        String when = daysLeft == 0
                ? "hết hạn hết ngày hôm nay (" + expiry + ")"
                : "hết hạn ngày " + expiry + " (còn " + daysLeft + " ngày)";
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("document", deadline.kind().name());
        data.put("expiryDate", expiry);
        data.put("daysLeft", daysLeft);

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("broadcastId", "driver-document-expiry:%s:%s:%s:%d".formatted(
                driver.getId(), deadline.kind().name(), deadline.expiryDate(), stage));
        payload.put("userIds", List.of(driver.getUser().getId().toString()));
        payload.put("title", deadline.kind().title + " sắp hết hạn");
        payload.put("body", "%s của bạn %s. Sau ngày này tài khoản sẽ tạm dừng nhận chuyến cho đến khi bạn nộp giấy tờ mới và được duyệt lại."
                .formatted(capitalize(deadline.kind().inSentence), when));
        payload.put("type", NOTIFICATION_TYPE);
        payload.put("data", data);
        userEventPublisher.publishNotificationBroadcast(payload);
    }

    private void revoke(Driver driver, List<DocumentDeadline> expired) {
        // Không kèm câu "vui lòng nộp lại": thông báo KYC bị từ chối đã tự thêm câu đó sau lý do.
        String reason = expired.stream()
                .map(deadline -> deadline.kind().title + " đã hết hạn (hạn đến ngày "
                        + DocumentExpiry.format(deadline.expiryDate()) + ")")
                .reduce((a, b) -> a + "; " + b)
                .orElseThrow();

        driver.setVerifyStatus(VerifyStatus.REJECTED);
        driver.setRejectReason(reason);
        // Hệ thống tự thu hồi, không có admin nào duyệt.
        driver.setVerifiedBy(null);
        driver.setVerifiedAt(Instant.now());
        driverRepository.save(driver);

        UUID userId = driver.getUser().getId();
        userEventPublisher.publishDriverVerified(DriverVerifiedEvent.builder()
                .userId(userId)
                .driverId(driver.getId())
                .role("DRIVER")
                .verifyStatus("REJECTED")
                .build());
        userEventPublisher.publishKycReviewed(KycReviewedEvent.builder()
                .userId(userId)
                .subject("DRIVER")
                .verifyStatus("REJECTED")
                .rejectReason(reason)
                .build());
        log.info("Revoked KYC of driver {} because of expired documents: {}", driver.getId(), reason);
    }

    private static String capitalize(String text) {
        return text.isEmpty() ? text : Character.toUpperCase(text.charAt(0)) + text.substring(1);
    }
}
