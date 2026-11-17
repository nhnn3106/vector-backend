package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class LoginRequest {
    @NotBlank(message = "Username (Phone/Email) is required")
    private String username;

    @NotBlank(message = "Password is required")
    private String password;

    /**
     * Vai trò ứng dụng đang đăng nhập yêu cầu (vd. app tài xế gửi "DRIVER"). Tài khoản
     * không có vai trò này bị từ chối TRƯỚC khi tạo phiên, để không đá văng phiên đang
     * mở ở ứng dụng đúng của họ (mỗi tài khoản chỉ một phiên). Bỏ trống = không kiểm.
     */
    private String requiredRole;
}
