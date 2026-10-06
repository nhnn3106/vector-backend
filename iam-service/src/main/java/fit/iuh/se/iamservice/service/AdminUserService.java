package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.AdminAccountLockRequest;
import fit.iuh.se.iamservice.dto.response.AdminUserDetailResponse;
import fit.iuh.se.iamservice.dto.response.AdminUserSummaryResponse;
import fit.iuh.se.iamservice.enums.AdminAccountStatus;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.model.VerifyStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

import java.util.List;
import java.util.UUID;

/** Quản lý tài khoản (doanh nghiệp, tài xế, nhân sự nội bộ) cho trang /admin/users. */
public interface AdminUserService {

    /**
     * Danh sách tài khoản, mới tạo trước. Mọi bộ lọc đều tuỳ chọn; {@code query}
     * tìm theo tên hiển thị, email, SĐT, tên/MST doanh nghiệp, họ tên tài xế.
     */
    Page<AdminUserSummaryResponse> searchUsers(String query, List<RoleType> roles, AdminAccountStatus status,
                                               VerifyStatus kycStatus, Pageable pageable);

    AdminUserDetailResponse getUser(UUID userId);

    /** Khoá tài khoản: bắt buộc lý do; đăng xuất mọi thiết bị ngay lập tức. */
    AdminUserDetailResponse lockUser(UUID userId, AdminAccountLockRequest request, UUID adminId);

    /** Mở khoá (cả khoá của admin lẫn khoá tạm do sai mật khẩu); ghi chú tuỳ chọn. */
    AdminUserDetailResponse unlockUser(UUID userId, AdminAccountLockRequest request, UUID adminId);
}
