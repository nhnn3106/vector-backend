package fit.iuh.se.iamservice.enums;

/**
 * Trạng thái tài khoản như trang quản trị hiển thị/lọc - suy ra từ User, không
 * lưu thành cột riêng.
 */
public enum AdminAccountStatus {
    /** Đăng nhập bình thường. */
    ACTIVE,
    /** Admin khoá (User.adminLockedAt khác null) - chỉ admin mở được. */
    LOCKED,
    /** Tự khoá 15 phút do sai mật khẩu 5 lần (status LOCKED + lockedUntil còn hạn). */
    TEMP_LOCKED
}
