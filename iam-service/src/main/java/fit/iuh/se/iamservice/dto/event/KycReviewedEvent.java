package fit.iuh.se.iamservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

/**
 * Admin vừa duyệt/từ chối hồ sơ KYC. notification-service nghe routing key
 * user.kyc.reviewed để báo cho chủ hồ sơ (push + chuông thông báo).
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class KycReviewedEvent {
    private UUID userId;
    /** DRIVER | ENTERPRISE */
    private String subject;
    /** APPROVED | REJECTED */
    private String verifyStatus;
    private String rejectReason;
    /** Ghi chú thêm cho thông báo, vd năng lực lạnh bị từ chối dù hồ sơ được duyệt. */
    private String note;
}
