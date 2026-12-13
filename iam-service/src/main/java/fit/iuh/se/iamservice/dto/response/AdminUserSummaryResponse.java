package fit.iuh.se.iamservice.dto.response;

import fit.iuh.se.iamservice.model.VerifyStatus;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/** Một dòng trong danh sách tài khoản của trang quản trị /admin/users. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AdminUserSummaryResponse {
    private UUID id;
    private String displayName;
    private String email;
    private String phoneNumber;
    private String avatarUrl;
    private Set<String> roles;
    /** BUSINESS | DRIVER | ADMIN | UNASSIGNED (chưa chọn vai trò). */
    private String accountType;
    /** Doanh nghiệp: tên pháp lý + MST (null với tài khoản khác). */
    private String companyLegalName;
    private String taxCode;
    /** Tài xế: họ tên theo hồ sơ KYC (null với tài khoản khác). */
    private String driverFullName;
    /** Trạng thái KYC của hồ sơ tài xế / doanh nghiệp; null nếu không có hồ sơ. */
    private VerifyStatus kycStatus;
    /**
     * ACTIVE | LOCKED (admin khoá, chỉ admin mở được) | TEMP_LOCKED (tự khoá 15 phút
     * do sai mật khẩu 5 lần, tự mở khi hết hạn).
     */
    private String accountStatus;
    private Instant lockedAt;
    private String lockReason;
    /** Hạn của khoá do admin (khoá tạm N ngày); null = khoá tới khi admin mở / không bị khoá. */
    private Instant adminLockedUntil;
    /** Chỉ có khi đang TEMP_LOCKED. */
    private Instant temporarilyLockedUntil;
    private Instant createdAt;
    private Instant deletedAt;
}
