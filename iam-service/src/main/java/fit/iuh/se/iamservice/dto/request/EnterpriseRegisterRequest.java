package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class EnterpriseRegisterRequest {
    @Email(message = "Invalid email format")
    private String email;

    @NotBlank(message = "Password is required")
    @Pattern(regexp = "^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[@$!%*?&])[A-Za-z\\d@$!%*?&]{8,}$", message = "Password must be at least 8 characters and contain at least one lowercase letter, one uppercase letter, one number, and one special character")
    private String password;

    @NotBlank(message = "Phone number is required")
    private String phoneNumber;

    /** Lay tu POST /v1/auth/register/phone-verify - chung minh SDT da xac minh qua SMS (nhu tai xe). */
    @NotBlank(message = "Vui lòng xác minh số điện thoại trước khi đăng ký")
    private String phoneVerificationToken;

    @NotBlank(message = "Company legal name is required")
    @Size(max = 255, message = "Company legal name must not exceed 255 characters")
    private String companyLegalName;

    @NotBlank(message = "Tax code is required")
    @Pattern(regexp = "^\\d{10}(-\\d{3})?$", message = "Tax code must be 10 digits, optionally followed by a hyphen and 3 digits for branches")
    private String taxCode;

    @NotBlank(message = "Vui lòng nộp giấy phép kinh doanh (PDF)")
    private String businessLicenseUrl;

    private Double longitude;

    private Double latitude;

    @NotBlank(message = "Street address is required")
    private String streetAddress;
}
