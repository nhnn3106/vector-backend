package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class ResetPasswordRequest {

    @NotBlank(message = "Username (Phone/Email) is required")
    private String username;

    /** Ma OTP gui qua email - dung khi username la email. */
    @Pattern(regexp = "^\\d{6}$", message = "OTP code must be 6 digits")
    private String otp;

    /** Firebase ID token (Phone Auth) - dung khi username la so dien thoai. */
    private String firebaseIdToken;

    @NotBlank(message = "New password is required")
    @Pattern(
            regexp = "^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[@$!%*?&])[A-Za-z\\d@$!%*?&]{8,}$",
            message = "Password must be at least 8 characters and contain at least one lowercase letter, one uppercase letter, one number, and one special character"
    )
    private String newPassword;
}
