package fit.iuh.se.iamservice.dto.request;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * Body cho khoá / mở khoá tài khoản ở trang quản trị. Khoá bắt buộc có lý do
 * (hiện cho chủ tài khoản khi đăng nhập bị từ chối và lưu vào audit_logs);
 * mở khoá thì lý do là ghi chú tuỳ chọn.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AdminAccountLockRequest {
    private String reason;
    /** Khoá tạm N ngày (1–365); bỏ trống = khoá tới khi admin mở. */
    private Integer durationDays;
}
