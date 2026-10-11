package fit.iuh.se.iamservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Chi tiết một tài khoản cho trang quản trị: thông tin chung (giống dòng danh
 * sách) + hồ sơ doanh nghiệp/tài xế (cùng dạng với trang KYC) + phiên đăng nhập
 * + lịch sử khoá/mở khoá.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AdminUserDetailResponse {
    private AdminUserSummaryResponse account;
    private boolean phoneVerified;
    private boolean emailVerified;
    /** LOCAL | GLOBAL (Google). */
    private String loginType;
    private Instant updatedAt;
    private int failedLoginAttempts;
    private UUID lockedById;
    private String lockedByName;
    /**
     * Lúc tạo phiên đăng nhập hiện tại (mỗi tài khoản chỉ giữ 1 phiên, đăng xuất
     * thì phiên bị xoá) - null khi không có phiên nào đang mở.
     */
    private Instant lastLoginAt;
    private int activeSessions;
    private EnterpriseKycResponse enterprise;
    private DriverKycResponse driver;
    private List<AdminUserLockHistoryEntry> lockHistory;
}
