package fit.iuh.se.iamservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.UUID;

/** Một lần khoá / mở khoá tài khoản, đọc từ audit_logs. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AdminUserLockHistoryEntry {
    /** ACCOUNT_LOCKED | ACCOUNT_UNLOCKED */
    private String action;
    /** Lý do khoá / ghi chú mở khoá. */
    private String reason;
    private UUID actorUserId;
    private String actorName;
    private Instant createdAt;
}
