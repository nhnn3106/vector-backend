package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class OtpVerifyRequest {
    @NotBlank(message = "Target (Phone/Email) is required")
    private String target;

    @NotBlank(message = "OTP code is required")
    private String otp;
    
    private String registerToken; // Used when verifying phone after email verification
}
